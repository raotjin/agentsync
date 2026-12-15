#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { adapters, capture, compile, readState, verifyInputs } from './core.js'
import { digest, Failure, guard, json, mkdir, read, replace, safe, stat, stop } from './files.js'
import { commit, history, localState, locked, pending, recover, rollback } from './transaction.js'

const help = {
  init:'init',
  plan:'plan [--profile NAME] [--prune]',
  apply:'apply --expect PLAN_ID [--profile NAME] [--prune]',
  status:'status [--profile NAME] [--prune]',
  capture:'capture AGENT instructions|settings|skill [SKILL_NAME] [--apply]',
  history:'history',
  rollback:'rollback OPERATION_ID [--apply]',
  recover:'recover',
}
const flags = {init:[],plan:['profile','prune'],apply:['profile','expect','prune'],status:['profile','prune'],
  capture:['apply'],history:[],rollback:['apply'],recover:[]}
const str={type:'string'}, bool={type:'boolean'}
function workspace(start,explicit) {
  if(explicit) {
    const p=path.resolve(explicit);guard(p)
    if(!stat(p)?.isDirectory()) stop('Project directory does not exist')
    return p
  }
  for(let p=start;;p=path.dirname(p)) {
    if(stat(path.join(p,'.agentsync'))) return p
    if(stat(path.join(p,'.git'))) return p
    if(path.dirname(p)===p) return start
  }
}
function init(root) {
  const dir=safe(root,'.agentsync')
  if(stat(dir)) stop('Project already has an .agentsync directory',3)
  fs.mkdirSync(dir)
  mkdir(safe(root,'.agentsync/profiles'))
  mkdir(safe(root,'.agentsync/instructions'))
  replace(safe(root,'.agentsync/.gitignore'),Buffer.from('/.writer.lock/\n/.agentsync-write-*\n'))
  replace(safe(root,'.agentsync/instructions/default.md'),Buffer.from('# Project guidance\n\nRun the project checks before shipping changes. Preserve unrelated work.\n'))
  replace(safe(root,'.agentsync/profiles/default.json'),json({schema:1,targets:Object.keys(adapters),instructions:'instructions/default.md',skills:[],settings:{}}))
  return {initialized:true,profile:'.agentsync/profiles/default.json',next:'Edit the profile, then run agentsync plan'}
}
const rows=changes=>changes.map(c=>({path:c.rel,action:c.before===null?'create':c.after===null?'remove':'update',before:digest(c.before),after:digest(c.after)}))
async function run(args) {
  let parsed
  try { parsed=parseArgs({args,allowPositionals:true,strict:true,options:{help:bool,json:bool,root:str,profile:str,expect:str,prune:bool,apply:bool}}) }
  catch {stop('Invalid argument; see agentsync --help')}
  const [cmd,...pos]=parsed.positionals
  const o=parsed.values
  if(cmd&&!Object.hasOwn(help,cmd)) stop('Unknown command; see agentsync --help')
  if(o.help||!cmd) return {usage:(cmd?[help[cmd]]:Object.values(help)).map(l=>'agentsync '+l),options:'--root DIR --json'}
  for(const k of Object.keys(o)) if(!['root','json','help'].includes(k)&&!flags[cmd].includes(k)) stop('Unsupported option --'+k+' for '+cmd)
  if(!(cmd==='capture'&&pos.length>=2&&pos.length<=3)&&!(cmd==='rollback'&&pos.length===1)&&
      !(cmd!=='capture'&&cmd!=='rollback'&&pos.length===0)) stop('Usage: agentsync '+help[cmd])
  const root=workspace(fs.realpathSync.native(process.cwd()),o.root)
  if(cmd==='init') return init(root)
  const local=localState(root)
  if(cmd==='history') return {operations:history(local),interrupted:pending(local)}
  if(cmd==='recover') return locked(root,local,async check=>{check();return {restored:recover(root,local)}})
  if(pending(local)) stop('An interrupted operation is pending; run agentsync recover',3)
  if(cmd==='rollback') {
    if(!o.apply) return {preview:true,changes:rows(rollback(root,local,pos[0]))}
    return locked(root,local,async check=>{
      if(pending(local)) stop('An interrupted operation is pending; run agentsync recover',3)
      const changes=rollback(root,local,pos[0])
      return {restored:pos[0],operation:await commit(root,local,'rollback',changes,check)}
    })
  }
  if(cmd==='capture') {
    if(!o.apply) {const c=capture(root,...pos);return {preview:true,path:c.path,changes:rows(c.changes)}}
    return locked(root,local,async check=>{
      if(pending(local)) stop('An interrupted operation is pending; run agentsync recover',3)
      const c=capture(root,...pos)
      return {path:c.path,operation:await commit(root,local,'capture',c.changes,check)}
    })
  }
  const select=()=>{
    const b=read(local.owners)
    const state=readState(b)
    const name=o.profile??state.profile??'default'
    return {b,state,plan:compile(root,name,b,Boolean(o.prune))}
  }
  if(cmd==='plan'||cmd==='status') {
    const {state,plan}=select()
    return {...plan.view,active:state.profile,inSync:plan.changes.length===0&&!plan.view.ownershipChanged}
  }
  if(typeof o.expect!=='string'||!/^[a-f0-9]{64}$/u.test(o.expect)) stop('Run agentsync plan and then pass its id as apply --expect PLAN_ID')
  return locked(root,local,async check=>{
    if(pending(local)) stop('An interrupted operation is pending; run agentsync recover',3)
    const {b,plan}=select()
    if(plan.view.id!==o.expect) stop('Preview is stale; run agentsync plan again',3)
    if(plan.view.requiresPrune.length) stop('This plan removes managed content. Review plan --prune, then apply --prune with its exact id.',3)
    const changes=[...plan.changes,{rel:'@ownership',before:b,after:plan.stateAfter}]
    const operation=await commit(root,local,'apply '+plan.view.profile,changes,check,()=>verifyInputs(root,plan.inputs))
    return {...plan.view,operation}
  })
}
const args=process.argv.slice(2)
run(args).then(result=>{
  if(args.includes('--json')) process.stdout.write(json({ok:true,result}))
  else if(result.usage) console.log(result.usage.join('\n')+'\n\n'+result.options)
  else process.stdout.write(json(result))
}).catch(error=>{
  const code=error instanceof Failure?error.code:4
  const message=(error instanceof Error?error.message:'Unknown failure').replace(/\u001b/g,'')
  if(args.includes('--json')) process.stdout.write(json({ok:false,error:{code,message}}))
  else console.error('agentsync: '+message)
  process.exitCode=code
})
