import {DatabaseSync} from 'node:sqlite'
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, isAbsolute } from 'node:path'
import { workspace } from './workspace.mjs'

test('dev overlay reads the live v1.5 baseline until first save and keeps subsequent edits private', async t=>{
  const w=workspace(t,{development:true})
  const source=join(w.a,'.unity-agent','knowledge.json')
  const old=JSON.stringify({schemaVersion:1,project:'.',revision:5,rules:'保留',entries:[
    {id:'art',enabled:true,title:'色彩',body:'旧版',sources:['docs/guide.md#约定']}
  ]})
  mkdirSync(join(w.a,'.unity-agent'))
  writeFileSync(source,old)
  writeFileSync(join(w.a,'docs','guide.md'),'# 约定\n原文 A')
  await w.open(w.a)
  const draft=await w.send('context.get',{path:w.a})
  assert.equal(draft.revision,5)
  const target=relative(w.profile,draft.file)
  assert.ok(!isAbsolute(target)&&!target.startsWith('..'),'development must not save to the project')
  assert.equal(draft.sourceFile,source)
  assert.equal(existsSync(draft.file),false)
  const saved=await w.send('context.save',{...draft,path:w.a,rules:'开发版'})
  assert.equal(saved.revision,6)
  assert.equal(readFileSync(source,'utf8'),old)
  w.restart()
  writeFileSync(join(w.a,'docs','guide.md'),'# 约定\n原文 B')
  await w.run()
  assert.match(w.calls[0].prompt,/原文 B/)
  assert.match(w.calls[0].prompt,/开发版/)
  await w.open(w.b)
  const other=await w.send('context.get',{path:w.b})
  assert.notEqual(other.file,saved.file)
  assert.equal(other.entries.length,0)
  await w.send('context.save',{...other,path:w.b,rules:'新项目'})
  assert.equal(existsSync(join(w.b,'.unity-agent')),false)
  assert.equal(readFileSync(source,'utf8'),old)
})

test('dev overlay detects source changes while the first draft is unsaved', async t=>{
  const w=workspace(t,{development:true})
  await w.open(w.a)
  const draft=await w.send('context.get',{path:w.a})
  mkdirSync(join(w.a,'.unity-agent'))
  writeFileSync(join(w.a,'.unity-agent','knowledge.json'),JSON.stringify({schemaVersion:1,project:'.',revision:1,rules:'另一窗口',entries:[]}))
  await assert.rejects(w.send('context.save',{...draft,path:w.a,rules:'未保存草稿'}),/变更/)
  assert.equal(existsSync(draft.file),false)
})

test('upgrading six existing profiles adds separate read-only audio and architect defaults without changing project choices',async t=>{
  const w=workspace(t,{development:true})
  await w.open(w.a)
  const {profiles}=await w.send('agents',{path:w.a,scope:'project'})
  await w.send('agent.save',{path:w.a,scope:'project',role:'art',revision:0,config:{...profiles.art,prompt:'旧版项目美术偏好'}})
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try {
    db.prepare("DELETE FROM project_role_profiles WHERE project=? AND role IN ('audio','architect')").run(w.a)
    assert.equal(db.prepare('SELECT count(*) n FROM project_role_profiles WHERE project=?').get(w.a).n,6)
  }finally{db.close()}
  w.restart()
  const next=await w.send('agents',{path:w.a,scope:'project'})
  assert.equal(next.profiles.art.prompt,'旧版项目美术偏好')
  assert.equal(next.profiles.art.revision,1)
  assert.equal(next.profiles.audio.access,'read')
  assert.equal(next.profiles.audio.revision,0)
  assert.deepEqual(next.profiles.audio.mcp,[])
  assert.equal(next.profiles.architect.access,'read')
  assert.equal(next.profiles.architect.revision,0)
  assert.deepEqual(next.profiles.architect.mcp,[])
  assert.equal(existsSync(join(w.a,'.unity-agent')),false)
})
