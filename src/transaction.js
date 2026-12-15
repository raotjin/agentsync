import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { setImmediate as tick } from 'node:timers/promises'
import lockfile from 'proper-lockfile'
import { allowed } from './core.js'
import { digest, equal, fold, guard, json, mkdir, order, parseJson, read, relative, replace, safe, slug, stat, stop, strictObject } from './files.js'

const limit=64*1024*1024
const opId=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(s)
const encode=b=>b?.toString('base64')??null
const unpack=s=>s===null?null:Buffer.from(s,'base64')
const canon=p=>process.platform==='win32'?fold(p):p
const capturePath=rel=>/^\.agentsync\/captured\/(?:codex|claude|opencode)-(?:settings\.json|instructions\.md)$/u.test(rel)||
  (rel.startsWith('.agentsync/skills/')&&relative(rel)&&slug(rel.split('/')[2])&&rel.split('/').length>=4)
function stateBase() {
  const local=fs.realpathSync.native(os.homedir())
  return path.resolve(process.env.AGENTSYNC_HOME||path.join(local,'.agentsync'))
}
export function localState(root) {
  const dir=path.join(stateBase(),'workspaces',digest(canon(root)))
  guard(dir)
  return {dir,owners:path.join(dir,'ownership.json'),pending:path.join(dir,'pending.json'),history:path.join(dir,'history')}
}
const target=(root,local,rel)=>rel==='@ownership'?local.owners:
  allowed(rel)||capturePath(rel)?safe(root,rel):stop('Unexpected path in operation: '+rel,3)
function parseJournal(b) {
  const j=parseJson(b,'transaction journal')
  if(!strictObject(j)||j.schema!==1||!opId(j.id)||typeof j.command!=='string'||typeof j.date!=='string'||
      !Array.isArray(j.steps)||j.steps.length>701) stop('Invalid operation journal',3)
  const paths=new Set()
  for(const s of j.steps) {
    if(!strictObject(s)||typeof s.rel!=='string'||paths.has(fold(s.rel))||!['before','after'].every(k=>
      s[k]===null||typeof s[k]==='string'&&Buffer.from(s[k],'base64').toString('base64')===s[k]))
      stop('Invalid snapshot in journal',3)
    paths.add(fold(s.rel))
  }
  return j
}
function checked(root,local,j,current) {
  for(const s of j.steps) {
    const p=target(root,local,s.rel)
    const actual=read(p)
    const before=unpack(s.before),after=unpack(s.after)
    if(current==='recover'&&!equal(actual,before)&&!equal(actual,after))
      stop('Recovery stopped because a file changed afterward: '+s.rel,3)
    if(current==='rollback'&&!equal(actual,after))
      stop('Rollback stopped because a file changed afterward: '+s.rel,3)
  }
}
const stagePath=(p,id,rel,back=false)=>path.join(path.dirname(p),'.agentsync-write-'+id+'-'+digest(rel).slice(0,12)+(back?'-restore':''))
function clearStage(p) {
  guard(p)
  if(stat(p)) fs.unlinkSync(p)
}
function restore(root,local,j) {
  checked(root,local,j,'recover')
  for(const s of [...j.steps].reverse()) {
    const p=target(root,local,s.rel), b=unpack(s.before)
    clearStage(stagePath(p,j.id,s.rel))
    const restoration=stagePath(p,j.id,s.rel,true)
    clearStage(restoration)
    if(!equal(read(p),b)) replace(p,b,restoration)
  }
  fs.unlinkSync(local.pending)
}
export function pending(local) {guard(local.pending);return !!stat(local.pending)}
export async function locked(root,local,fn) {
  const folder=safe(root,'.agentsync')
  if(!stat(folder)?.isDirectory()) stop('Not initialized; run agentsync init')
  const lock=path.join(folder,'.writer.lock')
  guard(lock)
  let release,compromised=false
  try { release=await lockfile.lock(folder,{lockfilePath:lock,realpath:true,stale:20000,update:6000,retries:0,
    onCompromised:()=>{compromised=true}}) }
  catch { stop('Another AgentSync writer is active, or its lock has not expired',3) }
  const check=()=>{if(compromised) stop('Writer lock was compromised; use recover',3)}
  try { return await fn(check) } finally { if(!compromised) await release() }
}
export async function commit(root,local,command,changes,check,inputs=()=>{}) {
  if(pending(local)) stop('An interrupted operation needs agentsync recover first',3)
  const dirty=changes.filter(c=>!equal(c.before,c.after))
  if(!dirty.length) return null
  const verify=()=>{ for(const c of changes) if(!equal(read(target(root,local,c.rel)),c.before)) stop('Stale plan: '+c.rel,3) }
  check()
  inputs()
  verify()
  const j={schema:1,id:randomUUID(),command,date:new Date().toISOString(),
    steps:dirty.map(c=>({rel:c.rel,before:encode(c.before),after:encode(c.after)}))}
  const snapshot=json(j)
  if(j.steps.length>701||snapshot.length>limit) stop('Operation is too large to journal')
  parseJournal(snapshot)
  mkdir(local.history)
  replace(local.pending,snapshot)
  let committed=false
  try {
    inputs()
    verify()
    for(const [i,c] of dirty.entries()) {
      await tick()
      check()
      const p=target(root,local,c.rel)
      if(!equal(read(p),c.before)) stop('Stale plan: '+c.rel,3)
      replace(p,c.after,stagePath(p,j.id,c.rel))
      if(process.env.AGENTSYNC_TEST_CRASH_AFTER===String(i+1)&&process.env.AGENTSYNC_TEST==='1') process.exit(91)
    }
    const hist=path.join(local.history,j.id+'.json')
    guard(hist)
    fs.renameSync(local.pending,hist)
    committed=true
    return j.id
  } catch(e) {
    if(committed) throw e
    try {check();restore(root,local,j)} catch {stop('Operation interrupted; retained journal. Run agentsync recover.',3)}
    throw e
  }
}
export function recover(root,local) {
  if(!pending(local)) return null
  const j=parseJournal(read(local.pending,limit))
  restore(root,local,j)
  return j.id
}
export function history(local) {
  guard(local.history)
  if(!stat(local.history)) return []
  return fs.readdirSync(local.history).filter(n=>n.endsWith('.json')&&opId(n.slice(0,-5))).map(n=>{
    const j=parseJournal(read(path.join(local.history,n),limit))
    return {id:j.id,command:j.command,date:j.date,paths:j.steps.map(s=>s.rel)}
  }).sort((a,b)=>order(b.date,a.date))
}
export function rollback(root,local,id) {
  if(!opId(id)) stop('Provide an operation ID from agentsync history')
  const b=read(path.join(local.history,id+'.json'),limit)
  if(!b) stop('Unknown operation; use agentsync history')
  const j=parseJournal(b)
  checked(root,local,j,'rollback')
  return j.steps.map(s=>({rel:s.rel,before:unpack(s.after),after:unpack(s.before)}))
}
