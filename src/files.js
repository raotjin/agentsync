import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { isMap, parseDocument } from 'yaml'

export class Failure extends Error {
  constructor(message, code = 2) { super(message); this.code = code }
}
export function stop(message, code) { throw new Failure(message, code) }
export const order = (a,b) => a < b ? -1 : a > b ? 1 : 0
export const fold = s => s.normalize('NFC').toUpperCase().toLowerCase()
export const digest = b => b === null ? null : createHash('sha256').update(b).digest('hex')
export const json = x => Buffer.from(JSON.stringify(x,null,2)+'\n')
export const equal = (a,b) => digest(a) === digest(b)
export const slug = s => typeof s === 'string' && s.length <= 64 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)
export const stat = p => fs.lstatSync(p,{throwIfNoEntry:false}) ?? null
export const strictObject = x => x !== null && typeof x === 'object' && !Array.isArray(x)
export const cap = 4 * 1024 * 1024
export function decode(b,label) {
  try { return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(b) }
  catch { stop('Invalid UTF-8: '+label) }
}
export function parseJson(b,label) {
  try { return JSON.parse(decode(b,label)) }
  catch { stop('Invalid JSON: '+label) }
}
function component(n) {
  return n.length > 0 && n.length <= 120 && n === n.normalize('NFC') && n !== '.' && n !== '..' &&
    !/[\\/:*?"<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(n) && !/[ .]$/u.test(n) &&
    !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(?:[ .]|$)/iu.test(n) &&
    !/^(?:\.git|\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|pfx|p12|key))$/iu.test(n)
}
export function relative(s) {
  if(typeof s !== 'string'||s.length>400||!s.split('/').every(component)) stop('Invalid or nonportable relative path')
  return s
}
export function guard(p) {
  const parent=path.dirname(p)
  if(parent!==p) guard(parent)
  const s=stat(p)
  if(!s) return
  if(s.isSymbolicLink()||(!s.isDirectory()&&!s.isFile())||(s.isFile()&&s.nlink!==1))
    stop('Refusing a link or special file: '+p,3)
  const r=fs.realpathSync.native(p)
  if((process.platform==='win32'?fold(r):r)!==(process.platform==='win32'?fold(p):p))
    stop('Refusing a redirected or aliased path: '+p,3)
}
export function safe(root,rel) {
  guard(root)
  let p=root
  for(const n of relative(rel).split('/')) {
    if(stat(p)) {
      if(!stat(p).isDirectory()) stop('Not a directory: '+p,3)
      if(fs.readdirSync(p).some(x=>x!==n&&fold(x)===fold(n))) stop('Case-folding path collision: '+path.join(p,n),3)
    }
    p=path.join(p,n)
    guard(p)
  }
  return p
}
export function mkdir(p) {
  guard(p)
  fs.mkdirSync(p,{recursive:true,mode:0o700})
  guard(p)
}
export function read(p,limit=cap) {
  guard(p)
  if(!stat(p)) return null
  const fd=fs.openSync(p,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW??0))
  try {
    const s=fs.fstatSync(fd)
    if(!s.isFile()||s.nlink!==1||s.size>limit) stop('Unsafe or oversized file: '+p,3)
    const b=Buffer.alloc(s.size+1)
    let off=0,n
    while(off<b.length&&(n=fs.readSync(fd,b,off,b.length-off,null))) off+=n
    if(off!==s.size) stop('File changed while reading: '+p,3)
    return b.subarray(0,off)
  } finally { fs.closeSync(fd) }
}
export function replace(p,b,staged) {
  guard(p)
  if(b===null) { if(stat(p)) fs.unlinkSync(p); return }
  mkdir(path.dirname(p))
  const temp=staged??path.join(path.dirname(p),'.agentsync-write-'+randomUUID())
  guard(temp)
  const fd=fs.openSync(temp,'wx',0o600)
  try {
    try { fs.writeFileSync(fd,b); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    guard(p)
    fs.renameSync(temp,p)
  } finally { if(stat(temp)) fs.unlinkSync(temp) }
}
export function tree(root,rel) {
  const dir=safe(root,rel)
  if(!stat(dir)) return null
  if(!stat(dir).isDirectory()) stop('Expected skill directory: '+rel,3)
  const out=new Map()
  let total=0,count=0
  function visit(base,sub,depth) {
    if(depth>20) stop('Skill tree is too deeply nested: '+rel)
    const seen=new Set()
    for(const n of fs.readdirSync(base).sort(order)) {
      const item=sub?sub+'/'+n:n
      relative(item)
      if(seen.has(fold(n))) stop('Skill contains a case collision: '+rel+'/'+item,3)
      seen.add(fold(n))
      if(++count>512) stop('Skill exceeds 512 entries: '+rel)
      const p=path.join(base,n)
      guard(p)
      if(stat(p)?.isDirectory()) visit(p,item,depth+1)
      else {
        const b=read(p,Math.min(cap,16*1024*1024-total))
        if(b===null) stop('Skill changed during scan: '+rel,3)
        total+=b.length
        out.set(item,b)
      }
    }
  }
  visit(dir,'',0)
  return out
}
export function verifySkill(files,name) {
  const b=files?.get('SKILL.md')
  if(!b||b.length>256*1024) stop('Missing or oversized SKILL.md for '+name)
  const src=decode(b,name+'/SKILL.md')
  const m=/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u.exec(src)
  if(!m||m[1].length>32768) stop('SKILL.md needs bounded YAML frontmatter: '+name)
  const d=parseDocument(m[1],{schema:'core',uniqueKeys:true,strict:true})
  if(d.errors.length||d.warnings.length||!isMap(d.contents)) stop('Invalid SKILL.md YAML: '+name)
  let v
  try {v=d.toJS({maxAliasCount:0})} catch {stop('YAML aliases are not allowed: '+name)}
  if(v.name!==name||typeof v.description!=='string'||!v.description.trim()||v.description.length>1024)
    stop('SKILL.md name must match its folder; description must have 1–1024 characters: '+name)
}
