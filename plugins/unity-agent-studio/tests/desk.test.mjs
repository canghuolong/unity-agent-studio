import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {execFileSync} from 'node:child_process'
import {mkdtempDisposableSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {createStudio} from '../lib/studio.mjs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'
import {repairFixture,retestFixture} from './quality-fixture.mjs'

const list=(w,args={})=>w.send('desk.list',{path:w.a,...args})
const pin=(w,role,pinned,path=w.a)=>w.send('desk.pin',{path,role,pinned})
const summary=async w=>(await w.send('state')).desk

test('desk opens exact questions first, then plans and then pending human reviews, without answering them',async t=>{
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'审核安排',tasks:[
      {role:'art',task:'检查效果',criterion:'观察颜色',dependsOn:[]}]})}
    if(r.prompt.endsWith('需要回复'))await r.askUser([{header:'颜色',question:'水晶用什么颜色？',options:[]}],r.signal)
    return {result:'完整交付不可出现在待办中'}
  }})
  await w.open(w.a)
  const first=await w.run({criteria:['无异常']})
  const plan=await w.run({role:'lead',plan:true,prompt:'整理派发'})
  const job=await w.send('start',{role:'code',path:w.a,prompt:'需要回复'})
  await tick()
  const state=await w.send('state')
  assert.ok(!JSON.stringify(state).includes('水晶用什么颜色'))
  assert.deepEqual(state.desk.counts,{reply:1,plan:1,review:1})
  const {items}=await list(w)
  assert.deepEqual(items.map(i=>[i.kind,i.id]),[['reply',job.id],['plan',plan.id],['review',first.id]])
  assert.equal(items[0].question,'水晶用什么颜色？')
  assert.ok(!JSON.stringify(items).includes('完整交付'))
  assert.equal(w.calls.length,3)
  const task=await w.send('detail',{id:job.id})
  await w.send('reply',{id:job.id,path:w.a,requestId:task.question.id,answers:['蓝色']})
  await w.done(job)
  assert.deepEqual((await summary(w)).counts,{reply:0,plan:1,review:2})
  const review=await w.send('acceptance.get',{id:first.id,path:w.a})
  await w.send('acceptance.review',{id:first.id,path:w.a,version:review.version,decision:'accept',
    items:[{status:'pass',evidence:'核对无异常'}]})
  assert.deepEqual((await list(w,{kind:'review'})).items.map(i=>i.id),[job.id])
  assert.equal((await list(w,{kind:'plan'})).items[0].id,plan.id)
  assert.equal((await w.send('detail',{id:plan.id})).status,'review')
})

test('desk spans old tasks and pages, keeps child questions but collapses completed editions and turns',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const insert=db.prepare('INSERT INTO tasks VALUES(?,?,?,?)')
  let clock=0
  function row(id,options={},path=w.a){
    const body={id,path,role:'lead',created:++clock,prompt:id,status:'done',verdict:'pending',...options}
    insert.run(id,path,body.created,JSON.stringify(body))
  }
  row('old')
  row('other-project',{},w.b)
  row('previous')
  row('continued',{previousId:'previous'})
  row('first',{dispatch:{approvedAt:1}})
  row('summary',{dispatch:{approvedAt:2,originId:'first'}})
  row('edition',{dispatch:{approvedAt:3,seriesId:'first',edition:2}})
  row('late-recheck',{dispatch:{approvedAt:4,seriesId:'first',edition:1}})
  row('failed',{status:'failed',dispatch:{seriesId:'first',edition:3}})
  row('retained',{role:'art',parent:'first',dispatched:true})
  row('team-member',{role:'design',parent:'first'})
  row('child',{role:'art',parent:'first',status:'running',question:{id:'q',items:[{question:'确认材质？'}]}})
  for(let i=0;i<8;i++)row('next'+i)
  for(let i=0;i<105;i++)row('archived'+i,{verdict:['accepted','changes','insufficient'][i%3]})
  db.close()
  assert.ok(!(await w.send('state')).tasks.some(i=>i.id==='old'))
  const first=await list(w)
  assert.equal(first.total,12)
  assert.equal(first.items.length,6)
  assert.equal(first.items[0].id,'child')
  const second=await list(w,{offset:6})
  assert.deepEqual(second.items.map(i=>i.id),['next2','next1','next0','edition','continued','old'])
  assert.equal(second.items[3].edition,2)
  for(const bad of [{kind:'any'},{offset:-1},{offset:0.1},{path:w.b}])await assert.rejects(list(w,bad))
  await w.open(w.b)
  assert.deepEqual((await list(w,{path:w.b})).items.map(i=>i.id),['other-project'])
  await assert.rejects(list(w),/项目/)
})

test('an approved plan leaves the queue while workers are still running',async t=>{
  const rows=[{role:'art',task:'核对材质',criterion:'无缺失',dependsOn:[]}]
  const halt=Promise.withResolvers()
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'核对材质',tasks:rows})}
    if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'验收',reviews:[]})}
    await halt.promise
    return {result:'已交付'}
  }})
  await w.open(w.a)
  const root=await w.run({role:'lead',plan:true,prompt:'流程'})
  const s=await w.send('state')
  assert.equal(s.desk.counts.plan,1)
  try{
    await w.send('dispatch.approve',{id:root.id,path:w.a,approved:true,version:root.dispatch.version,
      parallel:false,contextToken:s.context.token,revisions:Object.fromEntries(Object.entries(s.agents).map(([k,v])=>[k,v.revision])),
      tasks:rows.map(r=>({...r,access:'read'}))})
    assert.equal((await list(w)).total,0)
  }finally{halt.resolve();await w.done(root)}
  assert.deepEqual((await summary(w)).counts,{reply:0,plan:0,review:1})
})

test('role pins are project-local, persistent, validated and independent of agent permissions',async t=>{
  const w=workspace(t)
  await w.open(w.a)
  const s=await w.send('state')
  assert.deepEqual(s.desk.pins,['code','art','audio'])
  assert.deepEqual((await pin(w,'audio',false)).pins,['code','art'])
  await pin(w,'test',true)
  await pin(w,'test',true)
  for(const bad of [['art',0],['__proto__',true],['gone',true],['audio',true,w.b]])await assert.rejects(pin(w,...bad))
  assert.deepEqual((await w.send('state')).agents,s.agents)
  await w.open(w.b)
  assert.deepEqual((await summary(w)).pins,s.desk.pins)
  await w.open(w.a)
  w.restart()
  assert.deepEqual((await summary(w)).pins,['code','art','test'])
  for(const k of ['code','art','test'])await pin(w,k,false)
  assert.deepEqual((await summary(w)).pins,[])
  assert.equal(w.calls.length,0)
})

test('the desk expires snapshots on both sides of a stopped retest, even when no task changed',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const other=await w.run({role:'art',prompt:'桌面独立待办'})
  const select=async()=>w.send('tasks.selection',{source:'review',revision:(await summary(w)).revision})
  const before=await select()
  const run=await w.approve(await w.preview())
  await w.until(run.runId,r=>!!r.editorRunId)
  const during=await select()
  assert.deepEqual(during.items.map(t=>t.id),[other.id])
  assert.equal((await list(w,{kind:'review'})).selectable,1)
  await w.send('stop',{id:w.id})
  await tick()
  assert.equal((await w.status(run.runId)).phase,'cancelled')
  for(const {selection} of [before,during])
    await assert.rejects(w.send('tasks.manage',{selection,operation:'skip'}),/变化/)
  const after=await list(w,{kind:'review'})
  assert.equal(after.selectable,2)
  assert.ok(after.items.every(item=>!item.verifying))
  assert.equal((await w.get()).files.length,0)
})

test('a restart during the new edition retest keeps the writer and both editions, ignores late evidence and expires the desk',async t=>{
  const pending=Promise.withResolvers(),late=Promise.withResolvers()
  const w=await repairFixture(t,{art:true,beforeResult:async i=>{
    if(i===4){pending.resolve();await late.promise}
  }})
  const plan=await w.preview()
  const {runId}=await w.approve(plan)
  await pending.promise
  const active=await w.status(runId)
  assert.equal(active.completed.length,1)
  const item=(await list(w,{kind:'review'})).items.find(t=>t.id===active.newTaskId)
  assert.ok(item?.verifying)
  const prior=await w.send('acceptance.get',{id:active.newTaskId})
  const writer=await w.send('detail',{id:active.writerId})
  assert.equal(writer.status,'done')
  const content=w.read()
  assert.notEqual(content,w.original)
  w.restart()
  late.resolve()
  await tick()
  const now=await list(w,{kind:'review'})
  assert.ok(now.items.some(t=>t.id===active.newTaskId&&!t.verifying))
  assert.ok(!now.items.some(t=>t.id===w.id))
  const stopped=await w.status(runId)
  assert.equal(stopped.phase,'interrupted')
  assert.equal(stopped.editorRunId,'unity-case-4')
  assert.equal(stopped.stoppedAt,'verifying')
  assert.equal((await w.send('detail',{id:active.writerId})).diff,writer.diff)
  assert.deepEqual((await w.send('acceptance.get',{id:active.newTaskId})).files,prior.files)
  assert.equal((await w.get()).files.length,1)
  assert.equal(w.read(),content)
  assert.equal((await w.approve(plan)).runId,runId)
  assert.equal(w.requests.length,1)
  assert.equal(w.starts.length,4)
  w.restart()
  await assert.rejects(w.send('tasks.manage',{ids:[active.newTaskId],revision:now.revision,operation:'archive'}),/变化/)
})

test('a lost write receipt preserves a readable writer diff and the interrupted edition links back without fabricating proof',async t=>{
  const w=await repairFixture(t)
  const plan=await w.preview()
  let run
  {
    using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
    db.exec("CREATE TRIGGER lose_receipt BEFORE INSERT ON correction_events WHEN NEW.state='written' "+
      "BEGIN SELECT RAISE(ABORT,'lost write receipt'); END;")
    run=await w.until((await w.approve(plan)).runId)
    db.exec('DROP TRIGGER lose_receipt')
  }
  assert.equal(run.phase,'blocked')
  assert.notEqual(w.read(),w.original)
  w.restart()
  const failed=await w.send('detail',{id:run.newTaskId})
  assert.equal(failed.status,'failed')
  assert.deepEqual(failed.correctionSource,{id:w.id,runId:run.runId})
  const writer=await w.send('detail',{id:run.writerId})
  assert.match(writer.diff,/\+ clicks > 0 \? 1 : 0/)
  const record=await w.get()
  assert.equal(record.correction.observation.script,'after')
  assert.equal(record.correction.change,undefined)
  assert.deepEqual(record.correction.completed,[])
  assert.match((await w.send('acceptance.report',{id:w.id})).markdown,/磁盘/)
  assert.equal((await w.approve(plan)).runId,run.runId)
  assert.equal(w.requests.length,1)
})

test('cold startup after process loss between writes or during a retest preserves only committed evidence',async()=>{
  for(const stage of ['proposing','verifying']){
    using temp=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'studio-loss-'))
    // Exit the isolated owner without invoking close(). Its test directory
    // belongs to the parent so a crash cannot leave fixtures behind.
    execFileSync(process.execPath,['--disable-warning=ExperimentalWarning','--input-type=module'],{
      cwd:import.meta.dirname,windowsHide:true,timeout:30000,
      env:{...process.env,TEMP:temp.path,TMP:temp.path,TMPDIR:temp.path,STAGE:stage},
      input:`
        import {caseFixture} from './case-fixture.mjs'
        import {writeFileSync} from 'node:fs'
        import {join} from 'node:path'
        import {tmpdir} from 'node:os'
        const crash=async()=>{
          const {id,path,profile}=w,run=await w.status(runId)
          writeFileSync(join(tmpdir(),'checkpoint.json'),JSON.stringify({id,path,profile,run,plan}))
          process.exit(0)
        }
        const w=await caseFixture({after(){}},{
          proposal:draft=>{if(!draft&&process.env.STAGE==='proposing')return crash()},
          result:(_,index)=>{if(index===3)return crash()}
        })
        const plan=await w.preview(),{runId}=await w.approve(plan)
        await w.until(runId)
        throw Error('expected abrupt exit')
      `})
    const {id,path,profile,run,plan}=JSON.parse(readFileSync(join(temp.path,'checkpoint.json')))
    assert.equal(run.phase,stage)
    assert.ok(run.active)
    const contents=()=>[run.script,...run.testFiles.map(f=>f.path)].map(f=>readFileSync(join(path,f),'utf8'))
    const files=contents(),calls=[]
    const app=createStudio(profile,{
      check:async()=>({available:true}),probe:async()=>({matched:false}),
      inspect:async path=>({path,version:'6000.3.27f1',forceText:true,git:{branch:'feat/tea',writable:false}}),
      run:async()=>calls.push('model'),verifyEditor:async()=>calls.push('editor')})
    const send=(action,p={})=>app.dispatch(action,{path,id,...p})
    try{
      const recovered=await send('correction.get',{runId:run.runId})
      assert.equal(recovered.phase,'interrupted')
      assert.equal(recovered.stoppedAt,stage)
      assert.deepEqual(recovered.completed,run.completed)
      assert.equal(recovered.probe.editorRunId,'unity-new-1')
      const writer=await send('detail',{id:run.writerId})
      assert.match(writer.diff,/EntryReopenTests/)
      if(stage==='proposing'){
        assert.equal(writer.status,'stopped')
        assert.equal((await send('detail',{id:run.newTaskId})).correctionSource.id,id)
        assert.equal(recovered.change,undefined)
        assert.equal((await send('acceptance.get')).files.length,0)
      }else{
        assert.equal(writer.status,'done')
        assert.match(writer.diff,/\+ clicks > 0 \? 1 : 0/)
        assert.equal(recovered.editorRunId,'unity-new-3')
        const after=await send('acceptance.get',{id:run.newTaskId})
        assert.deepEqual(after.files.map(f=>f.editor.runId),['unity-new-2'])
        assert.equal(after.assessment.eligible,false)
      }
      const replay=await send('correction.approve',{planId:plan.planId,revision:plan.revision,confirmed:true})
      assert.equal(replay.phase,'interrupted')
      assert.equal(replay.runId,run.runId)
      assert.equal(app.isBusy(),false)
      assert.deepEqual(calls,[])
      assert.deepEqual(contents(),files)
    }finally{app.close()}
  }
})
