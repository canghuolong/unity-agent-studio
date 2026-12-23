import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {fixture,row,interrupt} from './delivery-fixture.mjs'

function draft(w,kind='rework',id=w.next.id){
  const call=(action,data)=>w.send('draft.'+action,{id,kind,...data})
  return {
    get:()=>call('get'),
    save:({basis,revision},value,options={})=>call('save',{basis,revision,value,...options}),
    discard:({revision})=>call('discard',{revision})
  }
}
function plan(root){
  return {mode:'linked',useMemory:false,rows:root.dispatch.tasks.map(({role,id})=>({
    role,sourceId:id,access:'read',feedback:role==='code'?'核对精修 WAV 的引用':role==='test'?'修改后复验':'',
    action:role==='code'?'revise':role==='test'?'retest':'keep',
    ...(role==='audio'&&{renderAudio:true,clipIndex:'0',refineOnly:false})
  }))}
}
function inputs(value){
  return value.rows.map(({role,action,sourceId,feedback,access})=>({
    role,action,sourceId,...(action!=='keep'&&{feedback,access})
  }))
}
const list=w=>w.send('desk.list')
const state=async w=>(await w.send('state')).desk

test('linked rework and exact resume tab survive a restart, stay private, and replace only their own pending verdict',async t=>{
  const w=await fixture(t),id=w.next.id,store=draft(w),value=plan(w.next)
  const before=await w.read()
  await w.select({keys:before.delivery.suggested.map(p=>p.key)})
  const original=await w.read(),blank=await store.get()
  assert.equal(blank.value,null)
  assert.equal((await list(w)).items[0].kind,'review')
  await w.send('desk.visit',{id,tab:3})
  const saved=await store.save(blank,value)
  assert.ok(saved.revision&&saved.revision!==blank.revision)
  assert.deepEqual((await state(w)).counts,{reply:0,plan:1,review:0})
  w.restart()
  const resume=(await state(w)).resume
  assert.equal(resume.id,id)
  assert.equal(resume.tab,3)
  assert.equal(resume.role,'lead')
  const restored=await store.get()
  assert.deepEqual(restored.value,value)
  assert.equal(restored.stale,false)
  assert.deepEqual((await list(w)).items.map(i=>[i.kind,i.rework,i.id]),[['plan',true,id]])
  assert.equal((await w.send('desk.list',{kind:'review'})).total,0)
  for(const data of [await list(w),await w.send('state'),await w.read(),await w.send('detail',{id}),await w.send('acceptance.report',{id})])
    assert.doesNotMatch(JSON.stringify(data),/核对精修 WAV 的引用/)
  assert.equal((await w.read()).version,original.version)
  assert.equal(w.calls.length,0)
  await w.open(w.b)
  assert.equal((await w.send('state')).desk.resume,null)
  for(const action of ['draft.get','draft.discard','desk.visit']){
    await assert.rejects(w.send(action,{path:w.b,id,kind:'rework',revision:saved.revision,tab:3}))
    await assert.rejects(w.send(action,{id,kind:'rework',revision:saved.revision,tab:3}),/项目已变更/)
  }
  await w.open(w.a)
  await store.discard(restored)
  assert.equal((await store.get()).value,null)
  assert.deepEqual((await state(w)).counts,{reply:0,plan:0,review:1})
  assert.equal(w.calls.length,0)
})

test('autosave accepts partial fields but rejects grants, unowned sources, malformed WAVs and stale writers including ABA',async t=>{
  const w=await fixture(t),store=draft(w),blank=await store.get(),value=plan(w.next)
  value.rows[2].feedback=''
  const first=await store.save(blank,value)
  for(const patch of [{approved:true},{contextToken:'x'},{rows:[]},{mode:'auto'},{useMemory:'0'}])
    await assert.rejects(store.save(first,{...value,...patch}))
  for(const [i,patch] of [[1,{sourceId:row(w.next,'art').id}],[2,{sourceId:'unknown'}],[1,{clipIndex:'5'}],
    [1,{clipIndex:'00'}],[1,{renderAudio:'false'}],[1,{refineOnly:true}],[2,{role:'test'}],[2,{access:'full'}],
    [2,{feedback:'x'.repeat(1601)}],[2,{feedback:'x\0'}],[2,{path:'../foo'}],[2,{approved:true}]]){
    const bad=structuredClone(value)
    Object.assign(bad.rows[i],patch)
    await assert.rejects(store.save(first,bad),JSON.stringify(patch))
  }
  await assert.rejects(store.save(first,value,{approved:true}))
  await assert.rejects(draft(w,'rework',w.first.id).save(blank,value))
  await assert.rejects(w.send('desk.visit',{id:w.next.id,tab:4}))
  await assert.rejects(w.send('desk.visit',{id:w.next.id,tab:3,approved:true}))
  const second=await store.save(first,plan(w.next))
  await assert.rejects(store.save(first,value),/草稿已/)
  await assert.rejects(store.discard(first),/草稿已/)
  assert.deepEqual((await store.get()).value,plan(w.next))
  await store.discard(second)
  await assert.rejects(store.save(blank,value),/草稿已/)
  assert.equal((await store.get()).value,null)
  assert.equal(w.calls.length,0)
})

test('permission or final-version changes require an explicit recheck, rejection keeps draft, approval consumes exactly the reviewed edit',async t=>{
  const w=await fixture(t),store=draft(w),value=plan(w.next)
  const first=await store.save(await store.get(),value)
  await w.send('parallel.set',{enabled:true})
  const live=await store.get()
  assert.equal(live.stale,true)
  await assert.rejects(store.save(first,value),/重新核对/)
  await assert.rejects(store.save(live,value),/重新核对/)
  const p={...await w.grant(w.next,inputs(value)),useMemory:false,draftRevision:first.revision}
  await assert.rejects(w.send('dispatch.rework',p),/重新核对/)
  const current=await store.save(live,value,{recheck:true})
  assert.equal(current.stale,false)
  const selected=await w.select({keys:(await w.read()).delivery.suggested.map(p=>p.key)})
  assert.equal((await store.get()).stale,true)
  const updated=await store.save(await store.get(),value,{recheck:true})
  Object.assign(p,{deliveryVersion:selected.version,draftRevision:updated.revision})
  for(const patch of [{approved:false},{draftRevision:first.revision},{draftRevision:undefined},{useMemory:true},
    {tasks:p.tasks.map(r=>r.role==='code'?{...r,feedback:'不同内容'}:r)}])
    await assert.rejects(w.send('dispatch.rework',{...p,...patch}))
  assert.equal((await store.get()).revision,updated.revision)
  assert.equal(w.calls.length,0)
  const next=await w.send('dispatch.rework',p)
  assert.equal((await state(w)).counts.plan,0)
  const result=await w.done(next)
  assert.equal(result.status,'done',result.error)
  assert.deepEqual(w.calls.map(r=>r.role),['code','test','lead'])
  assert.equal((await store.get()).value,null)
  assert.deepEqual((await list(w)).items.map(r=>r.id),[result.id])
  await assert.rejects(w.send('dispatch.rework',p))
  await assert.rejects(store.save(updated,value))
})

test('review progress is separate from a verdict and is cleared only on explicit submission or discard',async t=>{
  const w=await fixture(t),store=draft(w,'review'),other=draft(w),id=w.next.id,r=await w.read()
  const value={version:r.version,items:r.criteria.map(()=>({status:'',evidence:''}))}
  value.items[0]={status:'pass',evidence:'未提交的美术验收草稿'}
  const blank=await store.get()
  for(const bad of [{...value,decision:'accept'},{...value,items:[]},{...value,version:9}]){
    await assert.rejects(store.save(blank,bad))
  }
  const saved=await store.save(blank,value)
  w.restart()
  assert.deepEqual((await store.get()).value,value)
  assert.equal((await other.get()).value,null)
  assert.equal((await w.read()).verdict,'pending')
  assert.equal((await w.read()).history.length,0)
  assert.doesNotMatch(JSON.stringify(await w.send('state')),/未提交的美术/)
  assert.equal((await list(w)).items[0].reviewDraft,true)
  const p={id,version:0,items:value.items,decision:'accept',draftRevision:saved.revision}
  await assert.rejects(w.send('acceptance.review',p))
  assert.equal((await store.get()).revision,saved.revision)
  value.items=value.items.map(()=>({status:'fail',evidence:'请再核对'}))
  const ready=await store.save(saved,value)
  const submit={...p,items:value.items,decision:'return'}
  await assert.rejects(w.send('acceptance.review',submit),/草稿已/)
  const reviewed=await w.send('acceptance.review',{...submit,draftRevision:ready.revision})
  assert.equal(reviewed.verdict,'changes')
  assert.equal((await store.get()).value,null)
  assert.equal((await list(w)).total,0)
  assert.equal(w.calls.length,0)
})

for(const missing of ['audio',null])test('recovery of interrupted '+(missing||'summary')+' retains completed IDs and never resumes by itself',async t=>{
  const w=await fixture(t)
  interrupt(w,missing)
  const root=await w.send('detail',{id:w.next.id})
  assert.equal(root.status,'stopped')
  const history=await w.send('dispatch.versions',{id:root.id})
  assert.equal(history.latestId,root.id)
  const rows=root.dispatch.tasks.map(({role,id:sourceId})=>role===missing?
    {role,sourceId,action:'revise',feedback:'完成此前未交付的音效',access:'read',renderAudio:true}:{role,sourceId,action:'keep'})
  assert.equal(w.calls.length,0)
  const p=await w.grant(root,rows)
  await assert.rejects(w.send('dispatch.rework',{...p,approved:false}))
  assert.equal(w.calls.length,0)
  const recovered=await w.done(await w.send('dispatch.rework',p))
  assert.equal(recovered.status,'done',recovered.error)
  for(const r of root.dispatch.tasks)if(r.role!==missing)assert.equal(row(recovered,r.role).id,r.id)
  assert.deepEqual(w.calls.map(c=>c.role),missing?[missing,'lead']:['lead'])
  assert.equal((await w.send('detail',{id:root.id})).status,'stopped')
})

test('an interruption between child completion and parent progress preserves the durable child',async t=>{
  const w=await fixture(t)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const root=structuredClone(w.next)
  const audio=row(root,'audio')
  root.status='running'
  root.dispatch.phase='executing'
  delete root.audio
  delete root.audioSource
  audio.status='running'
  db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(root),root.id)
  db.close()
  w.restart()
  const prior=await w.send('detail',{id:root.id})
  assert.equal(row(prior,'audio').status,'done')
  assert.equal(prior.audioSource,audio.id)
  assert.equal(prior.audio[0].sha256,w.next.audio[0].sha256)
  const keep=prior.dispatch.tasks.map(r=>({role:r.role,action:'keep'}))
  const summary=await w.done(await w.send('dispatch.rework',await w.grant(prior,keep)))
  assert.equal(summary.status,'done')
  assert.deepEqual(w.calls.map(c=>c.role),['lead'])
})

test('a second editor saving during approval invalidates that approval before any new task exists',async t=>{
  const started=Promise.withResolvers(),resume=Promise.withResolvers()
  let pause=false
  const w=await fixture(t,{inspect:async path=>{
    if(pause){started.resolve();await resume.promise}
    return {path,version:'6000.3.24f1',forceText:true,git:{branch:'feat/example',writable:true,files:[]}}
  }})
  const store=draft(w),value=plan(w.next),first=await store.save(await store.get(),value)
  const p={...await w.grant(w.next,inputs(value)),useMemory:false,draftRevision:first.revision}
  const before=(await w.send('state')).tasks.length
  pause=true
  const executing=w.send('dispatch.rework',p)
  await started.promise
  value.rows[2].feedback='另一窗口的新要求'
  const newer=await store.save(first,value)
  resume.resolve()
  await assert.rejects(executing,/草稿已/)
  assert.equal((await store.get()).revision,newer.revision)
  assert.equal((await w.send('state')).tasks.length,before)
  assert.equal(w.calls.length,0)
})

test('first writes, discard and approval share the same transaction as their draft revision',async t=>{
  const w=await fixture(t),store=draft(w),value=plan(w.next)
  const first=await store.save(await store.get(),value)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    db.exec("CREATE TRIGGER block_batch BEFORE INSERT ON tasks BEGIN SELECT RAISE(ABORT,'storage fault'); END")
    const p={...await w.grant(w.next,inputs(value)),useMemory:false,draftRevision:first.revision}
    await assert.rejects(w.send('dispatch.rework',p),/storage fault/)
  }finally{db.close()}
  assert.equal((await store.get()).revision,first.revision)
  assert.deepEqual((await list(w)).items.map(i=>i.kind),['plan'])
  assert.equal(w.calls.length,0)
})
