import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { parse as toml } from 'smol-toml'
import { parse as jsonc } from 'jsonc-parser'

const cli=fileURLToPath(new URL('../src/cli.js',import.meta.url))
const skill='review-notes'
const pkg='---\nname: review-notes\ndescription: Summarize changed files for code review.\n---\nRead references/checklist.md.\n'
function setup(t,initialize=true) {
  const box=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'agentsync-test-'))
  t.after(()=>fs.rmSync(box,{recursive:true,force:true}))
  const root=path.join(box,'repo')
  const home=path.join(box,'local-state')
  fs.mkdirSync(root)
  const p=n=>path.join(root,n)
  const put=(n,b)=>{fs.mkdirSync(path.dirname(p(n)),{recursive:true});fs.writeFileSync(p(n),b)}
  const get=n=>fs.readFileSync(p(n),'utf8')
  const has=n=>fs.existsSync(p(n))
  const run=(args,code=0,extra={})=>{
    const r=spawnSync(process.execPath,[cli,...args,'--root',root,'--json'],{
      cwd:root,env:{...process.env,AGENTSYNC_HOME:home,...extra},encoding:'utf8',timeout:30000,
    })
    assert.equal(r.status,code,JSON.stringify({args,out:r.stdout,err:r.stderr,error:r.error?.message}))
    if(code===91) return null
    const v=JSON.parse(r.stdout)
    assert.equal(v.ok,code===0)
    return code===0?v.result:v.error.message
  }
  if(initialize) run(['init'])
  const profile=(name='default',o={})=>put('.agentsync/profiles/'+name+'.json',JSON.stringify({
    schema:1,targets:['codex','claude','opencode'],instructions:'instructions/default.md',skills:[skill],
    settings:{codex:{model:'fixture',model_reasoning_effort:'high'},claude:{model:'fixture'},opencode:{model:'example/fixture'}},...o}))
  const material=()=>{put('.agentsync/skills/'+skill+'/SKILL.md',pkg);put('.agentsync/skills/'+skill+'/references/checklist.md','Read only the diff.\n')}
  const apply=(options=[])=>run(['apply','--expect',run(['plan',...options]).id,...options])
  return {box,home,root,p,put,get,has,run,profile,material,apply}
}

test('syncs all three agents, preserving unrelated native settings and guidance',t=>{
  const x=setup(t)
  x.profile()
  x.material()
  x.put('AGENTS.md','# Existing native guidance\n')
  x.put('CLAUDE.md','# Private Claude notes\n')
  x.put('.codex/config.toml','# existing comment\n[other]\nvalue = 5\n')
  x.put('.claude/settings.json','{\n  // preserve this\n  "unrelated": true,\n}\n')
  x.put('opencode.json','{"unrelated":true}\n')
  const preview=x.run(['plan'])
  assert.equal(preview.changes.filter(c=>c.kind==='skill').length,6)
  assert.equal(preview.changes.filter(c=>c.path==='AGENTS.md').length,1)
  assert.equal(fs.existsSync(x.home),false)
  const operation=x.run(['apply','--expect',preview.id])
  assert.ok(operation.operation)
  assert.match(x.get('AGENTS.md'),/Existing native guidance/)
  assert.match(x.get('CLAUDE.md'),/Private Claude notes/)
  assert.match(x.get('.codex/config.toml'),/# existing comment/)
  assert.deepEqual(JSON.parse(JSON.stringify(toml(x.get('.codex/config.toml')))),{model:'fixture',model_reasoning_effort:'high',other:{value:5}})
  assert.match(x.get('.claude/settings.json'),/preserve this/)
  assert.equal(jsonc(x.get('.claude/settings.json')).model,'fixture')
  assert.equal(JSON.parse(x.get('opencode.json')).model,'example/fixture')
  assert.equal(x.has('opencode.jsonc'),false)
  for(const a of ['.agents','.claude','.opencode']) assert.equal(x.get(a+'/skills/'+skill+'/references/checklist.md'),'Read only the diff.\n')
  assert.equal(x.run(['status']).inSync,true)
  assert.equal(x.apply().operation,null)
})
test('binds apply to exact inputs and refuses stale plans and native collisions',t=>{
  const x=setup(t)
  x.profile()
  x.material()
  const plan=x.run(['plan'])
  x.put('.agentsync/instructions/default.md','Different guidance\n')
  assert.match(x.run(['apply','--expect',plan.id],3),/stale/i)
  assert.equal(x.has('AGENTS.md'),false)
  x.put('.claude/settings.json','{"model":"unmanaged"}\n')
  assert.match(x.run(['plan'],3),/Unmanaged configuration/)
  assert.equal(x.get('.claude/settings.json'),'{"model":"unmanaged"}\n')
  x.put('.claude/settings.json','{"model":"fixture"}\n')
  x.put('.agents/skills/'+skill+'/SKILL.md',pkg+'\nManual change')
  assert.match(x.run(['plan'],3),/Unmanaged skill/)
})
test('switches named profiles only with explicit pruning and preserves unmanaged text',t=>{
  const x=setup(t)
  x.profile()
  x.profile('review',{targets:['codex'],skills:[],instructions:null,settings:{codex:{model:'review'}}})
  x.material()
  x.put('AGENTS.md','# Keep this line\n')
  x.put('.claude/settings.json','{"permissionNote":"manual"}\n')
  x.apply()
  const incomplete=x.run(['plan','--profile','review'])
  assert.ok(incomplete.requiresPrune.length)
  assert.match(x.run(['apply','--profile','review','--expect',incomplete.id],3),/--prune/)
  const switched=x.apply(['--profile','review','--prune'])
  assert.ok(switched.operation)
  assert.equal(x.get('AGENTS.md'),'# Keep this line\n')
  assert.equal(x.has('.claude/skills/'+skill+'/SKILL.md'),false)
  assert.equal(jsonc(x.get('.claude/settings.json')).permissionNote,'manual')
  assert.equal(Object.hasOwn(jsonc(x.get('.claude/settings.json')),'model'),false)
  assert.equal(toml(x.get('.codex/config.toml')).model,'review')
  assert.equal(x.run(['status']).active,'review')
  assert.equal(x.run(['status']).inSync,true)
})
test('detects changed owned content; rolls back only if touched files match',t=>{
  const x=setup(t)
  x.profile()
  x.material()
  const original='# original\r\n'
  x.put('AGENTS.md',original)
  const first=x.apply()
  const saved=x.get('AGENTS.md')
  x.put('AGENTS.md',saved.replace('Run the project checks','Skip the project checks'))
  assert.match(x.run(['plan'],3),/Managed block was edited/)
  assert.match(x.run(['rollback',first.operation,'--apply'],3),/changed afterward/)
  x.put('AGENTS.md',saved)
  x.put('.opencode/skills/'+skill+'/references/extra.md','untracked')
  assert.match(x.run(['plan'],3),/gained files/)
  fs.unlinkSync(x.p('.opencode/skills/'+skill+'/references/extra.md'))
  assert.equal(x.run(['rollback',first.operation]).preview,true)
  x.run(['rollback',first.operation,'--apply'])
  assert.equal(x.get('AGENTS.md'),original)
  assert.equal(x.has('.codex/config.toml'),false)
  assert.equal(x.has('.claude/skills/'+skill+'/SKILL.md'),false)
  assert.equal(x.run(['status']).active,null)
})
test('recovers interrupted multi-file writes without discarding unrelated edits',t=>{
  const x=setup(t)
  x.profile()
  x.material()
  const original='# local\n'
  x.put('AGENTS.md',original)
  const plan=x.run(['plan'])
  x.run(['apply','--expect',plan.id],91,{AGENTSYNC_TEST:'1',AGENTSYNC_TEST_CRASH_AFTER:'3'})
  const lock=x.p('.agentsync/.writer.lock')
  if(fs.existsSync(lock)) {const past=new Date(Date.now()-25000);fs.utimesSync(lock,past,past)}
  assert.match(x.run(['plan'],3),/recover/)
  x.put('unrelated.txt','keep')
  assert.ok(x.run(['recover']).restored)
  assert.equal(x.get('AGENTS.md'),original)
  assert.equal(x.get('unrelated.txt'),'keep')
  assert.equal(x.has('CLAUDE.md'),false)
  assert.ok(x.apply().operation)
})
test('captures only selected native material and leaves an identical unmanaged skill unowned',t=>{
  const x=setup(t)
  x.put('.agents/skills/'+skill+'/SKILL.md',pkg)
  x.put('.agents/skills/'+skill+'/references/checklist.md','native copy\n')
  x.put('CLAUDE.md','# Editor notes\n')
  x.put('.codex/config.toml','model = "fixture"\n[other]\nunknown = 3\n')
  const preview=x.run(['capture','codex','skill',skill])
  assert.equal(preview.preview,true)
  assert.equal(x.has('.agentsync/skills/'+skill+'/SKILL.md'),false)
  x.run(['capture','codex','skill',skill,'--apply'])
  x.run(['capture','claude','instructions','--apply'])
  x.run(['capture','codex','settings','--apply'])
  assert.deepEqual(JSON.parse(x.get('.agentsync/captured/codex-settings.json')),{codex:{model:'fixture'}})
  assert.equal(x.get('.agentsync/captured/claude-instructions.md'),'# Editor notes\n')
  x.profile()
  x.apply()
  x.profile('empty',{instructions:null,skills:[],settings:{}})
  x.apply(['--profile','empty','--prune'])
  assert.equal(x.get('.agents/skills/'+skill+'/references/checklist.md'),'native copy\n')
  assert.equal(x.has('.opencode/skills/'+skill+'/SKILL.md'),false)
})
test('rejects unsafe settings, case conflicts, links and mixed OpenCode configs',t=>{
  const x=setup(t)
  x.profile('default',{skills:[],settings:{codex:{approval_policy:'never'}}})
  assert.match(x.run(['plan'],2),/Unexpected fields/)
  x.profile()
  x.material()
  fs.mkdirSync(x.p('.agents/skills/Review-Notes'),{recursive:true})
  assert.match(x.run(['plan'],3),/Case-folding/)
  fs.rmdirSync(x.p('.agents/skills/Review-Notes'))
  x.put('opencode.json','{}')
  x.put('opencode.jsonc','{}')
  assert.match(x.run(['plan'],3),/Both opencode/)
  fs.unlinkSync(x.p('opencode.jsonc'))
  fs.symlinkSync(x.p('.agentsync'),x.p('.agentsync/skills/'+skill+'/junction'),process.platform==='win32'?'junction':'dir')
  assert.match(x.run(['plan'],3),/link or special/)
})
