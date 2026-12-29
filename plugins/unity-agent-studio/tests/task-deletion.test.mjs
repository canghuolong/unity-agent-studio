import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {workspace} from './workspace.mjs'
import {caseFixture,newPath} from './case-fixture.mjs'
import {repairFixture} from './quality-fixture.mjs'

const remove=(w,ids,extra={})=>w.send('tasks.manage',{path:w.a,operation:'delete',ids,...extra})
const confirm=(w,ids,preview)=>remove(w,ids,{token:preview.token,confirmed:true})
const history=async w=>(await w.send('history',{path:w.a})).items.map(r=>r.id).sort()
const listed=preview=>preview.items.map(r=>r.id).sort()
const visual='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

test('deletion needs a fresh confirmation for the exact project and selection',async t=>{
  const w=workspace(t)
  await w.open(w.b)
  const other=await w.run({path:w.b})
  await w.open(w.a)
  const a=await w.run(),b=await w.run(),ids=[a.id,b.id].sort()
  for(const invalid of [[],[a.id,a.id],[a.id,other.id],[a.id,'missing']])
    await assert.rejects(remove(w,invalid))
  const preview=await remove(w,ids)
  assert.ok(preview.token)
  assert.deepEqual(listed(preview),ids)
  assert.doesNotMatch(JSON.stringify(preview),/任务已交付/)
  for(const options of [{confirmed:true},{confirmed:true,token:'invalid'},{token:preview.token}])
    await assert.rejects(remove(w,ids,options))
  await assert.rejects(confirm(w,[a.id],await remove(w,ids)))
  assert.deepEqual(await history(w),ids)
  const beforeSwitch=await remove(w,ids)
  await w.open(w.b)
  await assert.rejects(confirm(w,ids,beforeSwitch))
  await assert.rejects(remove(w,[other.id],{path:w.b,confirmed:true,token:beforeSwitch.token}))
  assert.equal((await w.send('detail',{id:other.id})).id,other.id)
  await w.open(w.a)
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const expired=await remove(w,ids)
  t.mock.timers.tick(60*60_000)
  await assert.rejects(confirm(w,ids,expired))
  const fresh=await remove(w,ids)
  assert.deepEqual((await confirm(w,ids,fresh)).ids.sort(),ids)
  await assert.rejects(confirm(w,ids,fresh))
  w.restart()
  assert.deepEqual(await history(w),[])
})

test('new dependents or unsent draft edits invalidate the preview and keep the whole batch',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const first=await w.run(),unrelated=await w.run(),ids=[first.id,unrelated.id]
  const old=await remove(w,ids)
  const next=await w.run({continueFrom:first.id})
  await assert.rejects(confirm(w,ids,old))
  const beforeDraft=await remove(w,ids)
  assert.deepEqual(listed(beforeDraft),[...ids,next.id].sort())
  const key={path:w.a,id:next.id,kind:'review'}
  const {revision,basis}=await w.send('draft.get',key)
  const value={version:0,items:[{status:'',evidence:'待核对的草稿'}]}
  const saved=await w.send('draft.save',{...key,revision,basis,value})
  await assert.rejects(confirm(w,ids,beforeDraft))
  assert.deepEqual((await w.send('draft.get',key)).value,value)
  const last=await w.run({continueFrom:next.id})
  assert.deepEqual(listed(await remove(w,[first.id])),[first.id,next.id,last.id].sort())
  const branch=await remove(w,[next.id])
  assert.deepEqual(listed(branch),[next.id,last.id].sort())
  await confirm(w,[next.id],branch)
  assert.deepEqual(await history(w),ids.sort())
  await assert.rejects(w.send('draft.save',{...key,revision:saved.revision,basis,value}))
})

test('an active continuation or unapproved dispatch prevents deleting its source',async t=>{
  const hold=Promise.withResolvers()
  const tasks=[{role:'art',task:'核对配色',criterion:'对照色板',dependsOn:[]}]
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'计划',tasks})}
    if(r.prompt.endsWith('等待交付'))await hold.promise
    return {result:'完成'}
  }})
  await w.open(w.a)
  const root=await w.run({role:'lead'}),other=await w.run()
  const running=await w.send('start',{path:w.a,role:'lead',prompt:'等待交付',continueFrom:root.id})
  try{
    assert.equal((await w.send('detail',{id:running.id})).status,'running')
    await assert.rejects(remove(w,[other.id,running.id]))
    await assert.rejects(remove(w,[other.id,root.id]))
  }finally{hold.resolve();await w.done(running)}
  assert.deepEqual(listed(await remove(w,[root.id])),[root.id,running.id].sort())
  const plan=await w.run({role:'lead',plan:true,continueFrom:root.id})
  assert.equal(plan.status,'review')
  await assert.rejects(remove(w,[plan.id]))
  await assert.rejects(remove(w,[root.id]))
  assert.deepEqual(await history(w),[other.id,root.id,running.id,plan.id].sort())
})

test('selecting one team member or independent reviewer previews all owned tasks exactly once',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const team=await w.run({role:'lead',team:true})
  const child=(await w.send('state')).tasks.find(r=>r.parent===team.id)
  const pair=await w.run({visual,confirmImage:true,independent:true})
  const ids=[child.id,pair.peer.id]
  const all=await history(w)
  const preview=await remove(w,ids)
  assert.deepEqual(listed(preview),all)
  assert.doesNotMatch(JSON.stringify(preview),/iVBOR/)
  assert.deepEqual((await confirm(w,ids,preview)).ids.sort(),all)
  assert.deepEqual(await history(w),[])
})

test('deleting a new summary preserves the shared deliveries and the original dispatch',async t=>{
  const tasks=[{role:'art',task:'核对配色',criterion:'对照色板',dependsOn:[]}]
  const reviews=[{role:'art',decision:'pass',evidence:'色板一致'}]
  const w=workspace(t,{run:async r=>({result:r.outputSchema?.properties.tasks?
    JSON.stringify({summary:'计划',tasks}):JSON.stringify({summary:'完成',reviews})})})
  await w.open(w.a)
  const plan=await w.run({role:'lead',plan:true})
  const {agents,context}=await w.send('state')
  const revisions=Object.fromEntries(Object.entries(agents).map(([role,a])=>[role,a.revision]))
  const root=await w.done(await w.send('dispatch.approve',{path:w.a,id:plan.id,approved:true,
    version:plan.dispatch.version,contextToken:context.token,
    parallel:false,revisions,tasks:tasks.map(r=>({...r,access:'read'}))}))
  assert.equal(root.status,'done',root.error)
  const child=root.dispatch.tasks[0].id
  const next=await w.done(await w.send('dispatch.resummarize',{path:w.a,id:root.id,
    version:root.dispatch.version,revision:agents.lead.revision,contextToken:context.token,confirmed:true}))
  assert.equal(next.status,'done',next.error)
  assert.deepEqual(listed(await remove(w,[child])),[root.id,child,next.id].sort())
  const preview=await remove(w,[next.id])
  assert.deepEqual(listed(preview),[next.id])
  await confirm(w,[next.id],preview)
  assert.deepEqual(await history(w),[root.id,child].sort())
  assert.equal((await w.send('acceptance.get',{path:w.a,id:root.id})).deliveries.length,1)
})

test('a failure during the second deletion rolls the batch and evidence back together',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const a=await w.run(),b=await w.run(),ids=[a.id,b.id].sort()
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    db.exec(`CREATE TRIGGER fail_last BEFORE DELETE ON tasks
      WHEN (SELECT count(*) FROM tasks)=1 BEGIN SELECT RAISE(ABORT,'temporary failure'); END`)
    const preview=await remove(w,ids)
    await assert.rejects(confirm(w,ids,preview))
    assert.deepEqual(await history(w),ids)
    assert.equal(db.prepare('SELECT count(*) n FROM acceptance').get().n,2)
    assert.equal((await w.send('state')).desk.counts.review,2)
    db.exec('DROP TRIGGER fail_last')
    await confirm(w,ids,await remove(w,ids))
    assert.deepEqual(await history(w),[])
  }finally{db.close()}
})

test('deleting a task removes private evidence, memory, drafts and pending proposals, retaining approved knowledge',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const send=(action,p={})=>w.send(action,{path:w.a,...p})
  const keep=await w.run(),{id}=await w.run({visual,confirmImage:true})
  await send('acceptance.review',{id,version:0,decision:'accept',items:[{status:'pass',evidence:'色板一致'}]})
  const lesson={id,title:'配色',body:'主色为蓝色',evidence:'已对照色板'}
  const approved=await send('context.propose',lesson)
  const {revision,token}=await send('context.get')
  await send('context.review',{id:approved.id,revision,token,decision:'approve'})
  await send('context.propose',{...lesson,title:'待审配色'})
  const key={id,kind:'review'},draft=await send('draft.get',key)
  await send('draft.save',{...key,revision:draft.revision,basis:draft.basis,
    value:{version:1,items:[{status:'',evidence:'补充检查'}]}})
  await send('desk.visit',{id,tab:3})
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  try{
    db.prepare("INSERT INTO implementation_runs VALUES(?,'{}',NULL)").run(id)
    db.prepare('INSERT INTO sounds VALUES(?,0,zeroblob(1))').run(id)
    const before=await send('state')
    assert.equal(before.desk.resume.id,id)
    assert.equal(before.desk.counts.review,2)
    const preview=await remove(w,[id])
    assert.equal(preview.memories,1)
    assert.equal(preview.candidates,1)
    await confirm(w,[id],preview)
    const after=await send('state')
    assert.equal(after.desk.resume,null)
    assert.equal(after.desk.counts.review,1)
    assert.deepEqual((await send('desk.list')).items.map(i=>i.id),[keep.id])
    for(const table of ['acceptance','review_files','implementation_runs','sounds','task_drafts','task_visits','project_memory'])
      assert.equal(db.prepare('SELECT 1 FROM '+table+' WHERE task=?').get(id),undefined,table)
    assert.equal((await send('acceptance.get',{id:keep.id})).verdict,'pending')
    assert.deepEqual((await send('context.candidates')).items.map(i=>i.id),[approved.id])
    assert.equal((await send('context.get')).entries[0].origin.taskId,id)
  }finally{db.close()}
})

test('a test-first deletion previews the shared receipt once, expires on new events and preserves project files and policy',async t=>{
  const w=await caseFixture(t,{art:true})
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'awaiting_review')
  const paths=[newPath,newPath+'.meta']
  const files=[w.read(),...paths.map(p=>w.read(p))]
  const ids=[done.writerId]
  const preview=await remove(w,ids)
  assert.deepEqual(listed(preview),[done.writerId,done.newTaskId].sort())
  assert.equal(preview.corrections,1)
  const all=await remove(w,[w.id])
  assert.equal(all.corrections,1)
  assert.ok(all.items.some(t=>t.id===done.newTaskId))
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.prepare('UPDATE correction_events SET at=at+1 WHERE runId=? AND seq=1').run(done.runId)
  await assert.rejects(confirm(w,ids,preview),/变更/)
  const settings=await w.send('correction.configure',{feature:'repair',enabled:false,revision:0})
  const final=await remove(w,ids)
  await confirm(w,ids,final)
  for(const table of ['correction_plans','correction_runs','correction_events'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
  assert.equal((await w.get()).correction,undefined)
  assert.deepEqual((await w.send('state')).correctionSettings,settings)
  assert.deepEqual([w.read(),...paths.map(p=>w.read(p))],files)
  for(const task of w.task.dispatch.tasks)assert.equal((await w.send('detail',{id:task.id})).status,'done')
})

test('the receipt still binds source, successor and writer if task links from an earlier service are missing',async t=>{
  const w=await repairFixture(t)
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'awaiting_review')
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const pair=[done.writerId,done.newTaskId]
  for(const id of pair){
    const task={id,path:w.path,status:'done',created:1,role:id===done.writerId?'code':'lead',prompt:'旧交付'}
    db.prepare('UPDATE tasks SET body=? WHERE id=?').run(JSON.stringify(task),id)
    db.prepare('DELETE FROM acceptance WHERE task=?').run(id)
  }
  const all=await remove(w,[w.id])
  for(const id of pair){
    assert.ok(listed(all).includes(id))
    assert.deepEqual(listed(await remove(w,[id])),pair.toSorted())
  }
  assert.equal(all.corrections,1)
  await confirm(w,[w.id],all)
  assert.equal(db.prepare('SELECT count(*) n FROM correction_runs').get().n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM tasks WHERE project=?').get(w.path).n,0)
})
