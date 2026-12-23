import test from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const empty={revision:0,prompts:[],favorites:[]}
const prompt={title:'复核打击感',category:'战斗',body:'核对命中反馈。\n请列出验证依据。'}

test('prompt edits, favorites and order survive restart, stay local and never launch a task',async t=>{
  const w=workspace(t)
  const path=w.a
  await w.open(path)
  const list=()=>w.send('library.list',{path})
  assert.deepEqual(await list(),empty)
  let data=await w.send('library.save',{path,revision:0,...prompt})
  const edit=(action,extra)=>w.send('library.'+action,{path,revision:data.revision,...extra})
  const first=data.prompts[0]
  assert.ok(first.id&&Number.isSafeInteger(first.updated))
  assert.deepEqual(data,{revision:1,prompts:[{...prompt,id:first.id,updated:first.updated}],favorites:[]})
  data=await edit('save',{title:'另一条',category:'',body:'新提示'})
  const second=data.prompts[0]
  assert.notEqual(second.id,first.id)
  data=await edit('save',{...prompt,id:first.id,title:'修改后'})
  assert.deepEqual(data.prompts.map(x=>x.id),[first.id,second.id])
  assert.ok(data.prompts[0].updated>second.updated)
  assert.equal(data.prompts[0].title,'修改后')
  const saved={kind:'prompt',id:first.id}, role={kind:'role',id:'code'}, workflow={kind:'workflow',id:'combat'}
  for(const item of [saved,role,workflow])data=await edit('favorite',{...item,enabled:true})
  assert.deepEqual(data.favorites,[workflow,role,saved])
  data=await edit('favorite',{...workflow,enabled:true})
  assert.deepEqual(data.favorites,[workflow,role,saved])
  data=await edit('move',{...role,delta:-1})
  assert.deepEqual(data.favorites,[role,workflow,saved])
  data=await edit('move',{...workflow,delta:1})
  assert.deepEqual(data.favorites,[role,saved,workflow])
  w.restart()
  assert.deepEqual(await list(),data)
  data=await edit('delete',{id:first.id})
  assert.deepEqual(data.prompts,[second])
  assert.deepEqual(data.favorites,[role,workflow])
  data=await edit('favorite',{...role,enabled:false})
  assert.deepEqual(data.favorites,[workflow])
  assert.deepEqual(await list(),data)
  assert.equal(w.calls.length,0)
  assert.equal((await w.send('state')).tasks.length,0)
})

test('an old tab cannot overwrite a changed library, cross projects or reuse an id from independent space',async t=>{
  const w=workspace(t)
  const personal=await w.send('library.save',{path:'',revision:0,...prompt})
  const id=personal.prompts[0].id
  await w.open(w.a)
  const path=w.a, revision=0
  assert.deepEqual(await w.send('library.list',{path}),empty)
  await assert.rejects(w.send('library.list',{path:''}),/项目已变更/)
  await assert.rejects(w.send('library.save',{path:w.b,revision,...prompt}),/项目已变更/)
  await assert.rejects(w.send('library.save',{path,revision,id,...prompt}))
  await assert.rejects(w.send('library.favorite',{path,revision,kind:'prompt',id,enabled:true}))
  const current=await w.send('library.save',{path,revision,...prompt})
  const ref=current.prompts[0].id
  for(const [action,values] of [
    ['save',{...prompt,id:ref}],['delete',{id:ref}],['favorite',{kind:'role',id:'code',enabled:true}],
    ['move',{kind:'role',id:'code',delta:1}]
  ])await assert.rejects(w.send('library.'+action,{path,revision,...values}),/已更新.*刷新/)
  assert.deepEqual(await w.send('library.list',{path}),current)
  await w.open(w.b)
  assert.deepEqual(await w.send('library.list',{path:w.b}),empty)
  await w.open('')
  assert.deepEqual(await w.send('library.list',{path:''}),personal)
})

test('only bounded text, safe favorite ids and explicit library operations are accepted',async t=>{
  const w=workspace(t)
  const path='',revision=0
  for(const extra of [
    {title:''},{title:'a'.repeat(61)},{title:'a\nb'},{category:'a'.repeat(25)},{category:2},
    {body:'   \n\t'},{body:'a'.repeat(4601)},{body:'a\0b'},{body:[]},{writable:true},
    {revision:'0'},{revision:null},{revision:undefined},{id:null}
  ])await assert.rejects(w.send('library.save',{path,revision,...prompt,...extra}))
  const item={kind:'skill',id:'skill-12',enabled:true}
  for(const extra of [{kind:'mcp'},{id:'/tmp/file'},{id:'../other'},{id:'__proto__'},{id:'constructor'},
    {id:'a\nb'},{id:''},{enabled:1},{body:'forged'}])
    await assert.rejects(w.send('library.favorite',{path,revision,...item,...extra}))
  await assert.rejects(w.send('library.list',{path,refresh:true}))
  assert.deepEqual(await w.send('library.list',{path}),empty)
  const max={title:'题'.repeat(60),category:'类'.repeat(24),body:'内'.repeat(4600)}
  let data=await w.send('library.save',{path,revision,...max})
  assert.equal(data.prompts[0].body,max.body)
  for(const [kind,id] of [['role','custom_0123456789abcdef_关卡策划'],['specialty','combat'],
    ['workflow','b721f700-f6d8-4896-a98d-1f8b91ae1d92'],['skill','project-0123456789abcdef1234']])
    data=await w.send('library.favorite',{path,revision:data.revision,kind,id,enabled:true})
  for(const delta of [-1,0,2,'1'])await assert.rejects(w.send('library.move',{path,revision:data.revision,...data.favorites[0],delta}))
  assert.deepEqual(await w.send('library.list',{path}),data)
})

test('setting an existing state leaves the revision unchanged, including on a fresh library',async t=>{
  const {send}=workspace(t)
  const favorite=(revision,kind,enabled)=>send('library.favorite',{path:'',revision,kind,id:'combat',enabled})
  assert.deepEqual(await favorite(0,'specialty',false),empty)
  const one=await favorite(0,'specialty',true)
  const two=await favorite(one.revision,'workflow',true)
  assert.deepEqual(await favorite(two.revision,'specialty',true),two)
  const remaining=await favorite(two.revision,'workflow',false)
  assert.deepEqual(remaining.favorites,[{kind:'specialty',id:'combat'}])
})

test('100 prompts and 100 favorites are independently bounded and can still be edited or removed',async t=>{
  const w=workspace(t)
  const path=''
  let data=empty
  const edit=(action,p)=>w.send('library.'+action,{path,revision:data.revision,...p})
  for(let i=0;i<100;i++){
    data=await edit('save',{...prompt,title:'提示词'+i})
    data=await edit('favorite',{kind:'prompt',id:data.prompts[0].id,enabled:true})
  }
  await assert.rejects(edit('save',prompt),/100/)
  await assert.rejects(edit('favorite',{kind:'specialty',id:'combat',enabled:true}),/100/)
  data=await edit('save',{...prompt,id:data.prompts[90].id})
  assert.equal(data.prompts.length,100)
  assert.equal(data.favorites.length,100)
  data=await edit('delete',{id:data.prompts[0].id})
  assert.equal(data.prompts.length,99)
  assert.equal(data.favorites.length,99)
})

test('the read-only skill library returns only public metadata and current role assignments',async t=>{
  const local={id:'skill-123',name:'feel',path:join('private','SKILL.md'),label:'手感',description:'核对反馈'}
  const project={...local,id:'project-123',source:'project',mode:'native',relativePath:'.agents/skills/feel/SKILL.md'}
  let reads=0
  const w=workspace(t,{
    catalog:async()=>{reads++;return {skills:[local],warnings:['本机提示'],models:[],mcp:[]}},
    projectSkills:async()=>({skills:[project],warnings:['项目提示']})
  })
  const path=w.a
  const global=await w.send('library.skills',{path:''})
  assert.deepEqual(global.skills.map(s=>s.id),[local.id])
  assert.deepEqual(global.assignments.code,[])
  await w.open(path)
  const config={prompt:'角色私有提示词',access:'read',skills:[project.id,local.id],model:'',effort:'',pipeline:false,mcp:[]}
  await w.send('agent.save',{path,scope:'project',role:'code',revision:0,config})
  const current=await w.send('library.skills',{path,refresh:true})
  assert.equal(reads,2)
  assert.deepEqual(Object.keys(current).sort(),['assignments','skills','warnings'])
  assert.deepEqual(current.assignments.code,[project.id,local.id])
  assert.deepEqual(current.assignments.art,[])
  assert.deepEqual(current.skills.map(s=>s.id),[project.id,local.id])
  assert.equal(current.skills[0].relativePath,project.relativePath)
  assert.deepEqual(current.warnings,['本机提示','项目提示'])
  assert.doesNotMatch(JSON.stringify(current),/角色私有提示词|private/)
  await assert.rejects(w.send('library.skills',{path,refresh:1}))
  await assert.rejects(w.send('library.skills',{path,scope:'global'}))
  await w.open(w.b)
  assert.deepEqual((await w.send('library.skills',{path:w.b})).assignments.code,[])
  assert.equal(w.calls.length,0)
})

test('a slow skill scan cannot return assignments after switching projects',async t=>{
  const pending=Promise.withResolvers(), started=Promise.withResolvers()
  const w=workspace(t,{projectSkills:()=>{started.resolve();return pending.promise}})
  await w.open(w.a)
  const scan=w.send('library.skills',{path:w.a})
  await Promise.race([started.promise,scan])
  await w.open(w.b)
  pending.resolve({skills:[],warnings:[]})
  await assert.rejects(scan,/项目已变更/)
})
