import test from 'node:test'
import assert from 'node:assert/strict'
import {workspace} from './workspace.mjs'

const manage=(w,operation,...tasks)=>w.send('tasks.manage',{path:w.a,operation,ids:tasks.map(t=>t.id)})
const history=async(w,filter={})=>(await w.send('history',{path:w.a,...filter})).items.map(t=>t.id)
const review=(w,t)=>w.send('acceptance.get',{path:w.a,id:t.id})

test('skip removes pending reviews without accepting them, including saved drafts, and is reversible',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await w.run({prompt:'美术咨询'}),b=await w.run({prompt:'临时测试'})
  const {version}=await review(w,a)
  const key={path:w.a,kind:'review',id:a.id}
  const {basis,revision}=await w.send('draft.get',key)
  const value={version,items:[{status:'',evidence:'稍后核对'}]}
  await w.send('draft.save',{...key,basis,revision,value})
  assert.equal((await w.send('state')).desk.counts.review,2)
  await manage(w,'skip',a,b)
  w.restart()
  assert.equal((await w.send('state')).desk.counts.review,0)
  assert.deepEqual(await history(w,{verdict:'skipped'}),[b.id,a.id])
  assert.deepEqual(await history(w,{verdict:'pending'}),[])
  assert.deepEqual(await history(w,{verdict:'accepted'}),[])
  assert.equal((await review(w,a)).verdict,'skipped')
  assert.deepEqual((await review(w,a)).history,[])
  assert.deepEqual((await w.send('draft.get',key)).value,value)
  assert.match((await w.send('acceptance.report',{path:w.a,id:a.id})).markdown,/结论 无需验收/)
  await assert.rejects(w.send('memory.extract',{path:w.a,id:a.id,version:(await review(w,a)).version}),/请先完成任务验收/)
  await manage(w,'unskip',a,b)
  assert.deepEqual(await history(w,{verdict:'pending'}),[b.id,a.id])
  assert.equal((await w.send('state')).desk.counts.review,2)
  const current=await review(w,b)
  await w.send('acceptance.review',{path:w.a,id:b.id,version:current.version,decision:'accept',items:[{status:'pass'}]})
  await assert.rejects(manage(w,'skip',a,b))
  assert.equal((await review(w,a)).verdict,'pending')
  assert.equal((await review(w,b)).verdict,'accepted')
})

test('archiving hides recent tasks and visits, keeps context, and does not revive earlier turns',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await w.run({prompt:'材质第一轮'})
  const b=await w.run({continueFrom:a.id,prompt:'材质第二轮'})
  const c=await w.run({role:'test',prompt:'独立检查'})
  await w.send('desk.visit',{path:w.a,id:b.id,tab:2})
  await manage(w,'skip',c)
  assert.equal((await w.send('state')).desk.resume.id,b.id)
  await manage(w,'archive',b,c)
  const state=await w.send('state')
  assert.deepEqual(state.tasks.map(t=>t.id),[a.id])
  assert.equal(state.desk.resume,null)
  assert.equal(state.desk.counts.review,0)
  assert.deepEqual(await history(w),[a.id])
  assert.deepEqual(await history(w,{archived:true,role:'art',query:'第二轮'}),[b.id])
  assert.deepEqual(await history(w,{archived:true,verdict:'skipped'}),[c.id])
  const record=await w.send('detail',{id:b.id})
  assert.equal(record.archived,true)
  assert.equal(record.previousTurns[0].id,a.id)
  w.restart()
  await manage(w,'restore',b,c)
  assert.deepEqual(await history(w),[c.id,b.id,a.id])
  assert.deepEqual(await history(w,{archived:true}),[])
  assert.equal((await w.send('state')).desk.counts.review,1)
  assert.equal((await review(w,c)).verdict,'skipped')
})

test('archived team details still link to archived members',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const team=await w.run({role:'lead',team:true})
  const rows=(await w.send('state')).tasks
  await manage(w,'archive',...rows)
  assert.deepEqual((await w.send('state')).tasks,[])
  const archived=await w.send('detail',{id:team.id})
  assert.deepEqual(archived.members.map(r=>r.id),rows.filter(r=>r.parent===team.id).map(r=>r.id))
  assert.ok(archived.members.length)
})

test('a running Unity verification protects the entire selection',async t=>{
  const gate=Promise.withResolvers()
  const w=workspace(t,{verifyEditor:()=>gate.promise})
  await w.open(w.a)
  const a=await w.run(),b=await w.run()
  const key={path:w.a,id:b.id}
  const job=await w.send('editor.verify',{...key,version:0,mode:'capture',confirmed:true})
  try{
    for(const operation of ['skip','archive','delete'])await assert.rejects(manage(w,operation,a,b),/Unity 验证/)
    assert.deepEqual(await history(w),[b.id,a.id])
    assert.equal((await review(w,a)).verdict,'pending')
  }finally{
    await w.send('editor.cancel',{...key,jobId:job.jobId})
    gate.resolve()
  }
})

test('management validates the full selection and project before changing any row',async t=>{
  const w=workspace(t)
  await w.open(w.b)
  const other=await w.run({path:w.b})
  await w.open(w.a)
  const a=await w.run()
  for(const ids of [[],[a.id,a.id],[a.id,other.id],[a.id,null],['']]){
    await assert.rejects(w.send('tasks.manage',{path:w.a,ids,operation:'archive'}))
  }
  await assert.rejects(w.send('tasks.manage',{path:w.b,ids:[a.id],operation:'archive'}))
  await assert.rejects(manage(w,'accept',a))
  await assert.rejects(manage(w,'unskip',a))
  await assert.rejects(manage(w,'restore',a))
  await assert.rejects(w.send('history',{path:w.a,archived:'false'}))
  assert.deepEqual(await history(w),[a.id])
  assert.equal((await w.send('state')).desk.counts.review,1)
})
