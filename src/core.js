import path from 'node:path'
import { applyEdits, modify, parseTree } from 'jsonc-parser'
import { parse as toml } from 'smol-toml'
import { decode, digest, equal, json, order, parseJson, read, relative, safe, slug, stop, strictObject, tree, verifySkill } from './files.js'

export const adapters=Object.freeze({
  codex:{instructions:'AGENTS.md',skills:'.agents/skills',config:'.codex/config.toml',type:'toml',
    keys:{model:'id',model_reasoning_effort:'effort'}},
  claude:{instructions:'CLAUDE.md',skills:'.claude/skills',config:'.claude/settings.json',type:'json',
    keys:{model:'id'}},
  opencode:{instructions:'AGENTS.md',skills:'.opencode/skills',config:'opencode.jsonc',type:'json',
    keys:{model:'provider'}},
})
const ids=Object.keys(adapters)
const own=(o,k)=>Object.hasOwn(o,k)
const sorted=o=>Object.fromEntries(Object.entries(o).sort(([a],[b])=>order(a,b)))
const unique=v=>[...new Set(v)]
const stringHash=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)
function model(kind,v) {
  if(typeof v!=='string') return false
  if(kind==='effort') return ['minimal','low','medium','high','xhigh','max','ultra'].includes(v)
  if(kind==='provider') return /^[a-z0-9._-]{1,48}\/[A-Za-z0-9][A-Za-z0-9._:@-]{0,95}$/u.test(v)
  return /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,95}$/u.test(v)
}
function requireFields(v,allowed,name) {
  if(!strictObject(v)||Object.keys(v).some(k=>!allowed.includes(k))) stop('Unexpected fields in '+name)
}
function getSettings(v,a,where) {
  requireFields(v,Object.keys(adapters[a].keys),where)
  for(const [k,value] of Object.entries(v)) if(!model(adapters[a].keys[k],value)) stop('Unsupported '+k+' in '+where)
  return sorted(v)
}
export function loadProfile(root,name) {
  if(!slug(name)) stop('Profile name must be a lowercase slug')
  const p='.agentsync/profiles/'+name+'.json'
  const b=read(safe(root,p))
  if(!b) stop('Profile not found: '+p)
  const v=parseJson(b,p)
  requireFields(v,['schema','targets','instructions','skills','settings'],p)
  if(v.schema!==1) stop('Unsupported profile schema: use schema 1')
  if(!Array.isArray(v.targets)||!v.targets.length||v.targets.some(a=>!ids.includes(a))||unique(v.targets).length!==v.targets.length)
    stop('Profile targets must be distinct: codex, claude, opencode')
  if(!Array.isArray(v.skills)||v.skills.length>24||v.skills.some(s=>!slug(s))||unique(v.skills).length!==v.skills.length)
    stop('Profile skills must be distinct lowercase slugs (maximum 24)')
  if(v.instructions!==null&&(!relative(v.instructions).startsWith('instructions/')||!v.instructions.endsWith('.md')))
    stop('Instructions must be null or a path within instructions/ ending in .md')
  requireFields(v.settings,v.targets,'profile settings')
  for(const a of Object.keys(v.settings)) v.settings[a]=getSettings(v.settings[a],a,a+' settings')
  return {profile:v,path:p,bytes:b}
}
export function configPath(root,a) {
  const d=adapters[a]
  if(a!=='opencode') return d.config
  const j=read(safe(root,'opencode.json'))
  const c=read(safe(root,'opencode.jsonc'))
  if(j&&c) stop('Both opencode.json and opencode.jsonc exist; choose one before syncing OpenCode settings',3)
  return j?'opencode.json':d.config
}
export function allowed(rel) {
  if(['AGENTS.md','CLAUDE.md','.codex/config.toml','.claude/settings.json','opencode.json','opencode.jsonc'].includes(rel)) return true
  const parts=relative(rel).split('/')
  return parts.length>=4&&['.agents','.claude','.opencode'].includes(parts[0])&&parts[1]==='skills'&&slug(parts[2])
}
export function readState(b) {
  if(!b) return {schema:1,profile:null,entries:{}}
  const v=parseJson(b,'local ownership')
  requireFields(v,['schema','profile','entries'],'local ownership')
  if(v.schema!==1||(v.profile!==null&&!slug(v.profile))||!strictObject(v.entries)) stop('Unsupported local ownership state',3)
  for(const [rel,e] of Object.entries(v.entries)) {
    if(!strictObject(e)) stop('Malformed ownership entry',3)
    if(e.kind==='skill') {
      if(!allowed(rel+'/SKILL.md')||!/^(\.agents|\.claude|\.opencode)\/skills\/[^/]+$/u.test(rel)||!strictObject(e.files)||
          Object.entries(e.files).some(([p,h])=>!relative(p)||!stringHash(h))||!own(e.files,'SKILL.md')) stop('Invalid skill ownership entry',3)
    } else if(e.kind==='text') {
      if(!['AGENTS.md','CLAUDE.md','.codex/config.toml'].includes(rel)||!stringHash(e.hash)) stop('Invalid managed region state',3)
    } else if(e.kind==='json') {
      const a=rel==='.claude/settings.json'?'claude':'opencode'
      if(!['opencode.json','opencode.jsonc','.claude/settings.json'].includes(rel)) stop('Invalid JSONC ownership path',3)
      getSettings(e.values,a,rel+' ownership')
    } else stop('Invalid managed state kind',3)
  }
  return v
}
const marks={
  md:['<!-- >>> AgentSync -->','<!-- <<< AgentSync -->'],
  toml:['# >>> AgentSync','# <<< AgentSync'],
}
export function splitRegion(raw,type,rel) {
  const [start,end]=marks[type]
  if(!raw.includes(start)&&!raw.includes(end)) return {body:null,tail:raw}
  const prefix=start+'\n'
  const at=raw.indexOf('\n'+end+'\n\n')
  if(!raw.startsWith(prefix)||at<prefix.length||raw.slice(prefix.length,at).includes(start)||raw.indexOf(end,at+end.length+2)!==-1||
      raw.slice(at+end.length+3).includes(start)) stop('Malformed or duplicate AgentSync block in '+rel,3)
  return {body:raw.slice(prefix.length,at),tail:raw.slice(at+end.length+3)}
}
function region(before,old,text,type,rel) {
  const raw=before?decode(before,rel):''
  const {body,tail}=splitRegion(raw,type,rel)
  if(body!==null&&!old) stop('Unowned AgentSync block in '+rel,3)
  if(old&&(body===null||digest(body)!==old.hash)) stop('Managed block was edited or removed: '+rel,3)
  if(text===null) return {after:tail?Buffer.from(tail):null,state:null}
  const [start,end]=marks[type]
  if(text.includes(start)||text.includes(end)||text.includes('\u0000')) stop('Source contains a reserved marker or NUL: '+rel)
  return {after:Buffer.from(start+'\n'+text+'\n'+end+'\n\n'+tail),state:{kind:'text',hash:digest(text)}}
}
export function jsonConfig(raw,rel) {
  const errors=[]
  const t=parseTree(raw,errors,{allowTrailingComma:true,disallowComments:false})
  if(!t||t.type!=='object'||errors.length) stop('Invalid JSON/JSONC object: '+rel,3)
  function inspect(n) {
    if(n.type==='object') {
      const names=n.children?.map(p=>p.children[0].value)??[]
      if(unique(names).length!==names.length) stop('Duplicate configuration key in '+rel,3)
    }
    for(const c of n.children??[]) inspect(c)
  }
  inspect(t)
  const out=Object.create(null)
  for(const p of t.children??[]) out[p.children[0].value]=p.children[1].type==='string'?p.children[1].value:undefined
  return out
}
function tomlValues(s,rel) {try{return toml(s)}catch{stop('Invalid TOML configuration: '+rel,3)}}
function jsonPatch(before,prev,desired,rel) {
  let raw=before?decode(before,rel):'{}\n'
  const vals=jsonConfig(raw,rel)
  const old=prev?.values??{}
  for(const [k,v] of Object.entries(old)) if(vals[k]!==v) stop('Managed configuration key was edited: '+rel+' → '+k,3)
  const managed={}
  const options={formattingOptions:{insertSpaces:true,tabSize:2,eol:raw.includes('\r\n')?'\r\n':'\n'}}
  for(const k of Object.keys(old).sort(order)) if(!own(desired,k)) raw=applyEdits(raw,modify(raw,[k],undefined,options))
  for(const [k,v] of Object.entries(desired)) {
    if(own(vals,k)&&!own(old,k)) {
      if(vals[k]!==v) stop('Unmanaged configuration key would change: '+rel+' → '+k,3)
      continue
    }
    if(vals[k]!==v) raw=applyEdits(raw,modify(raw,[k],v,options))
    managed[k]=v
  }
  return {after:Buffer.from(raw),state:Object.keys(managed).length?{kind:'json',values:sorted(managed)}:null}
}
function patchToml(before,old,desired,rel) {
  const raw=before?decode(before,rel):''
  const {tail,body}=splitRegion(raw,'toml',rel)
  const vals=tomlValues(tail,rel)
  if(body!==null) tomlValues(raw,rel)
  const owned=[]
  for(const [k,v] of Object.entries(desired)) {
    if(own(vals,k)) {
      if(vals[k]!==v) stop('Unmanaged configuration key would change: '+rel+' → '+k,3)
    } else owned.push(k+' = '+JSON.stringify(v))
  }
  const next=region(before,old,owned.length?owned.join('\n'):null,'toml',rel)
  if(next.after) tomlValues(decode(next.after,rel),rel)
  return next
}
const hashes=m=>sorted(Object.fromEntries([...m].map(([p,b])=>[p,digest(b)])))
export function compile(root,name,stateBefore,prune) {
  const {profile,bytes,path:profilePath}=loadProfile(root,name)
  const old=readState(stateBefore)
  const previous=old.entries
  const desired=new Map(), skillRoots=new Map(), changes=[], inputs=[[profilePath,digest(bytes)]], removals=[]
  const next={}
  if(profile.instructions!==null) {
    const rel='.agentsync/'+profile.instructions
    const b=read(safe(root,rel),1024*1024)
    if(!b) stop('Instructions source not found: '+rel)
    inputs.push([rel,digest(b)])
    const source=decode(b,rel).replace(/^\uFEFF/,'').trimEnd()
    if(!source.trim()) stop('Instructions source is blank; use null to disable it')
    for(const a of profile.targets) desired.set(adapters[a].instructions,{kind:'md',value:source})
  }
  for(const name of profile.skills) {
    const rel='.agentsync/skills/'+name
    const content=tree(root,rel)
    verifySkill(content,name)
    inputs.push([rel,hashes(content)])
    for(const a of profile.targets) skillRoots.set(adapters[a].skills+'/'+name,content)
  }
  for(const a of profile.targets) {
    const vals=profile.settings[a]??{}
    if(!Object.keys(vals).length) continue
    const d=adapters[a]
    const p=configPath(root,a)
    desired.set(p,{kind:d.type,value:vals})
  }
  if(previous['opencode.json']&&desired.has('opencode.jsonc')||previous['opencode.jsonc']&&desired.has('opencode.json'))
    stop('Managed OpenCode config path changed; restore the original path before syncing',3)
  const add=(rel,before,after,group)=>{
    if(!equal(before,after)) changes.push({rel,before,after,group})
  }
  for(const rel of unique([...desired.keys(),...Object.keys(previous).filter(k=>previous[k].kind!=='skill')]).sort(order)) {
    const target=desired.get(rel)
    const prev=previous[rel]
    const before=read(safe(root,rel),1024*1024)
    const isToml=rel==='.codex/config.toml'
    const isJSON=target?.kind==='json'||prev?.kind==='json'
    if(!target&&prev) removals.push(rel)
    if(isJSON&&prev&&Object.keys(prev.values).some(k=>!own(target?.value??{},k))) removals.push(rel)
    if(isToml&&prev&&before&&target) {
      const text=splitRegion(decode(before,rel),'toml',rel).body
      if(text&&Object.keys(tomlValues(text,rel)).some(k=>!own(target.value,k))) removals.push(rel)
    }
    const result=isToml?patchToml(before,prev,target?.value??{},rel):isJSON?
      jsonPatch(before,prev,target?.value??{},rel):region(before,prev,target?.value??null,'md',rel)
    if(result.state) next[rel]=result.state
    add(rel,before,result.after,isJSON||isToml?'settings':'instructions')
  }
  for(const rel of unique([...skillRoots.keys(),...Object.keys(previous).filter(k=>previous[k].kind==='skill')]).sort(order)) {
    const target=skillRoots.get(rel)
    const prev=previous[rel]
    const oldFiles=tree(root,rel)
    if(!prev&&oldFiles?.size) {
      if(target&&JSON.stringify(hashes(oldFiles))===JSON.stringify(hashes(target))) continue
      stop('Unmanaged skill directory already contains different files: '+rel,3)
    }
    if(prev&&(!oldFiles||JSON.stringify(hashes(oldFiles))!==JSON.stringify(sorted(prev.files))))
      stop('Managed skill was edited, removed, or gained files: '+rel,3)
    if(prev&&!target) removals.push(rel)
    for(const item of unique([...(oldFiles?.keys()??[]),...(target?.keys()??[])]).sort(order)) {
      if(oldFiles?.has(item)&&target&&!target.has(item)) removals.push(rel+'/'+item)
      add(rel+'/'+item,oldFiles?.get(item)??null,target?.get(item)??null,'skill')
    }
    if(target) next[rel]={kind:'skill',files:hashes(target)}
  }
  const stateAfter=json({schema:1,profile:name,entries:sorted(next)})
  const rows=changes.map(c=>({path:c.rel,kind:c.group,action:c.before===null?'create':c.after===null?'remove':'update',
    before:digest(c.before),after:digest(c.after)}))
  const pruning=unique(removals).sort(order)
  const wc=changes.reduce((n,c)=>n+(c.before?.length??0)+(c.after?.length??0),0)
  if(changes.length>700||wc>40*1024*1024) stop('Plan exceeds the 700-file or 40 MiB transaction limit')
  return {
    changes, stateAfter, inputs,
    view:{id:digest(json({schema:1,name,rows,inputs,stateBefore:digest(stateBefore),stateAfter:digest(stateAfter),prune})),
      profile:name,targets:profile.targets,changes:rows,requiresPrune:pruning.length&&!prune?pruning:[],
      removals:pruning,ownershipChanged:!equal(stateBefore,stateAfter)},
  }
}
export function verifyInputs(root,inputs) {
  for(const [rel,h] of inputs) {
    const actual=typeof h==='string'?digest(read(safe(root,rel))):hashes(tree(root,rel)??new Map())
    if(JSON.stringify(actual)!==JSON.stringify(h)) stop('Input changed after preview: '+rel,3)
  }
}
export function capture(root,a,kind,name) {
  if(!ids.includes(a)) stop('Capture requires codex, claude, or opencode')
  const d=adapters[a]
  if(kind==='skill') {
    if(!slug(name)) stop('Capture skill requires its lowercase slug')
    const from=d.skills+'/'+name
    const files=tree(root,from)
    verifySkill(files,name)
    const dest='.agentsync/skills/'+name
    if(tree(root,dest)!==null) stop('Refusing to overwrite an existing canonical skill: '+dest,3)
    return {path:dest,changes:[...files].map(([p,b])=>({rel:dest+'/'+p,before:null,after:b,group:'capture'}))}
  }
  if(name!==undefined) stop('Only capture skill accepts a name')
  if(!['instructions','settings'].includes(kind)) stop('Capture category: instructions, settings, or skill')
  const from=kind==='instructions'?d.instructions:configPath(root,a)
  const before=read(safe(root,from),1024*1024)
  if(!before) stop('Nothing to capture at '+from)
  const raw=decode(before,from)
  let after
  if(kind==='instructions') {
    const text=splitRegion(raw,'md',from).tail
    if(!text.trim()) stop('No unmanaged instructions to capture at '+from)
    after=Buffer.from(text)
  } else {
    const opts=d.type==='toml'?tomlValues(raw,from):jsonConfig(raw,from)
    const settings=Object.fromEntries(Object.keys(d.keys).filter(k=>model(d.keys[k],opts[k])).map(k=>[k,opts[k]]))
    if(!Object.keys(settings).length) stop('No supported settings to capture at '+from)
    after=json({[a]:settings})
  }
  const dest='.agentsync/captured/'+a+'-'+kind+(kind==='instructions'?'.md':'.json')
  if(read(safe(root,dest))) stop('Capture already exists; move it before repeating: '+dest,3)
  return {path:dest,changes:[{rel:dest,before:null,after,group:'capture'}]}
}
