import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const root=process.cwd()
const temp=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'agentsync-pack-'))
const npm=process.env.npm_execpath
assert.ok(npm,'Run with npm run pack:smoke')
function run(cwd,args) {
  const r=spawnSync(process.execPath,[npm,...args],{cwd,encoding:'utf8',timeout:90000,env:{
    ...process.env,AGENTSYNC_HOME:path.join(temp,'state'),
  }})
  assert.equal(r.status,0,r.stderr+'\n'+r.stdout)
  return JSON.parse(r.stdout)
}
try {
  const [pack]=run(root,['pack','--json','--pack-destination',temp])
  assert.ok(pack.files.some(f=>f.path==='src/cli.js'))
  const pkg=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'))
  const spec='file:./'+pack.filename
  const consumer={name:'agentsync-smoke',version:'1.0.0',private:true,dependencies:{[pkg.name]:spec}}
  const lock=JSON.parse(fs.readFileSync(path.join(root,'package-lock.json'),'utf8'))
  const packages=Object.fromEntries(Object.entries(lock.packages).filter(([k,v])=>k&&!v.dev))
  packages['']={name:consumer.name,version:consumer.version,dependencies:consumer.dependencies}
  packages['node_modules/'+pkg.name]={version:pack.version,resolved:spec,integrity:pack.integrity,dependencies:pkg.dependencies,bin:pkg.bin,engines:pkg.engines}
  fs.writeFileSync(path.join(temp,'package.json'),JSON.stringify(consumer))
  fs.writeFileSync(path.join(temp,'package-lock.json'),JSON.stringify({name:consumer.name,version:consumer.version,lockfileVersion:3,requires:true,packages}))
  run(temp,['ci','--json','--offline','--ignore-scripts','--no-audit','--no-fund'])
  const cli=(...a)=>run(temp,['exec','--offline','--','agentsync',...a,'--json']).result
  assert.ok(cli('init').initialized)
  assert.ok(cli('apply','--expect',cli('plan').id).operation)
  assert.ok(cli('status').inSync)
  console.log('Packaged agentsync: init, plan, apply, status passed')
} finally {fs.rmSync(temp,{recursive:true,force:true})}
