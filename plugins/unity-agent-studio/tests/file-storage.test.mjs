import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempDisposableSync,mkdirSync,readFileSync,writeFileSync,existsSync,renameSync,symlinkSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/context.mjs'

function setup(t){
  const d=mkdtempDisposableSync(join(tmpdir(),'uas-files-'))
  const root=join(d.path,'demo'),p=join(root,'Unity')
  for(const item of [join(p,'Assets'),join(p,'ProjectSettings'),join(root,'docs')])mkdirSync(item,{recursive:true})
  writeFileSync(join(root,'.git'),'gitdir: ../git/w1')
  const db=new DatabaseSync(':memory:')
  t.after(()=>{db.close();d.remove()})
  const ctx=createContext(db)
  const file=join(root,'.unity-agent','knowledge.json')
  const md=join(root,'docs','手册.md')
  writeFileSync(md,'# 规范\n## 风格\n轻俯视\n## 其他\n不要引用')
  const entry={id:'item',title:'条目',body:'原文',enabled:true}
  return {ctx,db,root,p,file,md,entry}
}

test('reading an older local project does not migrate, first save preserves the SQLite backup and file travels without DB',t=>{
  const {ctx,db,root,p,file,entry}=setup(t)
  const body=JSON.stringify({entries:[entry],rules:'开发规范'})
  db.prepare('INSERT INTO project_context VALUES(?,7,?,1,1,1)').run(p,body)
  const old=ctx.get(p)
  assert.equal(old.storage,'legacy')
  assert.equal(old.file,file)
  assert.equal(existsSync(file),false)
  assert.equal(ctx.summary(p).revision,7)
  const saved=ctx.save(p,{...old,entries:[{...entry,sources:['docs/手册.md#风格']}]})
  assert.equal(saved.storage,'file')
  assert.equal(saved.revision,8)
  assert.equal(db.prepare('SELECT body FROM project_context').get().body,body)
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).entries,saved.entries)
  assert.equal(readFileSync(file,'utf8').includes(root),false)
  assert.equal(readFileSync(file,'utf8').includes('轻俯视'),false)
  const fresh=new DatabaseSync(':memory:')
  try {assert.deepEqual(createContext(fresh).get(p),saved)}finally{fresh.close()}
  renameSync(file,file+'.bak')
  assert.equal(ctx.get(p).storage,'empty')
  assert.throws(()=>ctx.save(p,saved),/变更/)
})

test('each expanded reference belongs to its saved entry even for shared sections and equal titles',t=>{
  const {ctx,p,file,entry}=setup(t)
  const shared='docs/手册.md#风格', other='docs/手册.md#其他'
  const a={...entry,id:'A',sources:[shared,other],refs:[{entryId:'B',source:other,text:'伪造'}]}
  const b={...entry,id:'B',body:'',sources:[shared]}
  const off={...entry,id:'hidden',enabled:false,sources:['docs/missing.md']}
  const plain={...entry,id:'C',body:'引用 docs/手册.md#风格'}
  const doc=ctx.save(p,{...ctx.get(p),entries:[a,off,b,plain]})
  const before=readFileSync(file,'utf8')
  const expected=[
    {id:'A',title:entry.title,body:entry.body,refs:[
      {entryId:'A',source:shared,text:'## 风格\n轻俯视'},
      {entryId:'A',source:other,text:'## 其他\n不要引用'}
    ]},
    {id:'B',title:entry.title,body:'',refs:[{entryId:'B',source:shared,text:'## 风格\n轻俯视'}]},
    {id:'C',title:entry.title,body:plain.body,refs:[]}
  ]
  assert.deepEqual(ctx.forTask(p).entries,expected)
  assert.equal(readFileSync(file,'utf8'),before)
  assert.doesNotMatch(before,/entryId|轻俯视|伪造/)
  ctx.save(p,{...doc,entries:[b,{...a,title:'已改名'}]})
  assert.deepEqual(ctx.forTask(p).entries,[expected[1],{...expected[0],title:'已改名'}])
})

test('structured references preserve the v1.4 content limit at the exact boundary',t=>{
  const {ctx,p,entry,md}=setup(t)
  const source='docs/手册.md'
  const n=32000-(entry.title+entry.body+'\n\n引用 '+source+'\n').length
  writeFileSync(md,'字'.repeat(n))
  ctx.save(p,{...ctx.get(p),entries:[{...entry,sources:[source]}]})
  assert.equal(ctx.forTask(p).entries[0].refs[0].text.length,n)
  writeFileSync(md,'字'.repeat(n+1))
  assert.throws(()=>ctx.forTask(p),/32000/)
})

test('external changes without a revision bump and broken sources never silently overwrite a draft',t=>{
  const {ctx,p,file,md,entry}=setup(t)
  const initial=ctx.save(p,{...ctx.get(p),entries:[{...entry,body:'',sources:['docs/手册.md#风格']}]})
  const changed=JSON.parse(readFileSync(file))
  changed.entries[0].title='外部变更'
  writeFileSync(file,JSON.stringify(changed))
  assert.throws(()=>ctx.save(p,initial),/变更/)
  const next=ctx.get(p)
  assert.equal(next.entries[0].title,'外部变更')
  writeFileSync(md,'# 删掉了风格章节')
  assert.ok(ctx.get(p).issues.length)
  assert.throws(()=>ctx.save(p,next),/变更/)
  assert.throws(()=>ctx.forTask(p),/风格/)
  const current=ctx.get(p)
  current.entries[0].enabled=false
  ctx.save(p,current)
  assert.equal(ctx.forTask(p).entries.length,0)
  writeFileSync(file,'{bad json')
  assert.ok(ctx.summary(p).error)
  assert.throws(()=>ctx.get(p))
  assert.throws(()=>ctx.save(p,current))
  assert.equal(readFileSync(file,'utf8'),'{bad json')
})

test('no knowledge file or link may redirect a write, and a failed save leaves no temp debris',t=>{
  const {ctx,root,p,file,entry}=setup(t)
  const old=ctx.get(p)
  assert.throws(()=>ctx.save(p,{...old,entries:[{...entry,sources:['../private.md']}]}))
  assert.equal(existsSync(file),false)
  symlinkSync(join(root,'docs'),join(root,'.unity-agent'),process.platform==='win32'?'junction':'dir')
  assert.throws(()=>ctx.save(p,{...old,entries:[entry]}))
  assert.equal(existsSync(join(root,'docs','knowledge.json')),false)
  assert.deepEqual(readdirSync(join(root,'docs')),['手册.md'])
})
test('separate Unity roots in the same repository have independent storage and document access',t=>{
  const {ctx,root,p,entry}=setup(t)
  const other=join(root,'OtherGame')
  for(const dir of ['Assets','ProjectSettings'])mkdirSync(join(other,dir),{recursive:true})
  ctx.save(p,{...ctx.get(p),entries:[entry]})
  const different=ctx.get(other)
  assert.equal(different.root,root)
  assert.equal(different.entries.length,0)
  assert.notEqual(different.file,ctx.get(p).file)
  ctx.save(other,{...different,rules:'另一项目'})
  assert.equal(ctx.get(p).rules,'')
  assert.equal(ctx.get(other).rules,'另一项目')
})
