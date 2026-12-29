import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'

const manage=(w,operation,...tasks)=>w.send('tasks.manage',{path:w.a,operation,ids:tasks.map(t=>t.id)})
const history=async(w,filter={})=>(await w.send('history',{path:w.a,...filter})).items.map(t=>t.id)
const review=(w,t)=>w.send('acceptance.get',{path:w.a,id:t.id})
const selectAll=async(w,source,filter={})=>w.send('tasks.selection',{path:w.a,source,revision:(await w.send('state')).desk.revision,...filter})

test('cross-page selection follows inbox grouping and history filters beyond the recent task window',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const insert=db.prepare('INSERT INTO tasks VALUES(?,?,?,?)')
  let created=0
  function row(id,extra={}){
    const body={id,path:w.a,created:++created,role:'art',prompt:'材质 '+id,status:'done',verdict:'pending',...extra}
    insert.run(id,w.a,created,JSON.stringify(body))
  }
  const matches=Array.from({length:102},(_,i)=>'task-'+i)
  try{
    db.exec('BEGIN')
    for(const id of matches)row(id)
    row('continued',{previousId:matches[0],role:'test'})
    row('member',{parent:'continued',prompt:'子任务'})
    row('archived',{archived:true})
    row('skipped',{verdict:'skipped'})
    row('running',{status:'running'})
    db.exec('COMMIT')
  }finally{db.close()}
  const inbox=await selectAll(w,'review')
  assert.deepEqual(inbox.items.map(t=>t.id),['continued',...matches.slice(1).reverse()])
  const filters={role:'art',query:'材质',verdict:'pending'}
  const {items,selection}=await selectAll(w,'history',filters)
  assert.deepEqual(items.map(t=>t.id),matches.toReversed())
  assert.ok(items.every(t=>t.status==='done'&&!('prompt' in t)))
  assert.ok(!(await selectAll(w,'history')).items.some(t=>t.id==='running'))
  const except=[matches[0],matches.at(-1)]
  const result=await w.send('tasks.manage',{path:w.a,operation:'archive',selection,except})
  assert.deepEqual(result.ids,matches.slice(1,-1).reverse())
  assert.deepEqual(await history(w,filters),except.toReversed())
  const archived=await selectAll(w,'history',{...filters,archived:true})
  assert.deepEqual(archived.items.map(t=>t.id),['archived',...result.ids])
  await w.send('tasks.manage',{path:w.a,operation:'restore',ids:result.ids})
  assert.deepEqual(await history(w,{archived:true}),['archived'])
  const selected=await selectAll(w,'history',filters)
  const request={path:w.a,operation:'delete',selection:selected.selection,except:[matches[0]]}
  const preview=await w.send('tasks.manage',request)
  assert.deepEqual(preview.items.map(t=>t.id),matches.slice(1).reverse())
  assert.equal((await selectAll(w,'history',filters)).items.length,102)
  await w.send('tasks.manage',{...request,token:preview.token,confirmed:true})
  assert.deepEqual(await history(w,filters),[matches[0]])
  assert.deepEqual(await history(w,{role:'test'}),['continued'])
})

test('selections reject invalid exclusions, changed deletion scope, stale snapshots and project switches',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await w.run(),b=await w.run()
  const {revision}=(await w.send('state')).desk
  const {selection}=await selectAll(w,'review')
  const act=options=>w.send('tasks.manage',{path:w.a,operation:'archive',selection,...options})
  for(const options of [{selection:'invalid'},{ids:[a.id]},{except:['missing']},{except:[a.id,a.id]},{except:[a.id,b.id]}])
    await assert.rejects(act(options))
  const preview=await act({operation:'delete',except:[b.id]})
  assert.deepEqual(preview.items.map(t=>t.id),[a.id])
  await assert.rejects(act({operation:'delete',token:preview.token,confirmed:true}))
  assert.deepEqual(await history(w),[b.id,a.id])
  const c=await w.run()
  await assert.rejects(selectAll(w,'review',{revision}))
  await assert.rejects(act())
  assert.deepEqual(await history(w),[c.id,b.id,a.id])
  const fresh=await selectAll(w,'history')
  await w.open(w.b)
  await assert.rejects(act({path:w.b,selection:fresh.selection}))
  await assert.rejects(selectAll(w,'review'))
})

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
  const before=await selectAll(w,'review')
  const job=await w.send('editor.verify',{...key,version:0,mode:'capture',confirmed:true})
  try{
    await assert.rejects(w.send('tasks.manage',{path:w.a,operation:'archive',selection:before.selection}),/列表已变化/)
    const page=await w.send('desk.list',{path:w.a,kind:'review'})
    assert.equal(page.selectable,1)
    assert.equal(page.items.find(t=>t.id===b.id).verifying,true)
    for(const source of ['review','history'])assert.deepEqual((await selectAll(w,source)).items.map(t=>t.id),[a.id])
    for(const operation of ['skip','archive','delete'])await assert.rejects(manage(w,operation,a,b),/Unity 验证/)
    assert.deepEqual(await history(w),[b.id,a.id])
    assert.equal((await review(w,a)).verdict,'pending')
  }finally{
    await w.send('editor.cancel',{...key,jobId:job.jobId})
    gate.resolve()
  }
  assert.equal((await w.send('desk.list',{path:w.a,kind:'review'})).selectable,2)
  assert.equal((await selectAll(w,'review')).items.length,2)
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
