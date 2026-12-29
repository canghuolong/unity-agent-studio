import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {recorded,repairFixture,retestFixture,retestScopes,target} from './quality-fixture.mjs'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {caseFixture,newPath} from './case-fixture.mjs'

const policy=async w=>(await w.send('state')).correctionSettings
const change=async(w,feature,enabled,extra)=>w.send('correction.configure',{
  revision:(await policy(w)).revision,feature,enabled,...extra})

test('project controls are independent, revision checked and persistent without changing ordinary workflows',async t=>{
  const w=await retestFixture(t),defaults={revision:0,retest:true,repair:true}
  assert.deepEqual(await policy(w),defaults)
  const first=await w.preview()
  const off=await change(w,'retest',false)
  assert.deepEqual(off,{revision:1,retest:false,repair:true})
  for(const extra of [{revision:0},{revision:'1'},{feature:'run'},{enabled:1},{path:w.b},{command:'auto'}])
    await assert.rejects(change(w,'repair',false,extra))
  assert.deepEqual(await policy(w),off)
  await assert.rejects(w.approve(first))
  const disabled=await w.preview()
  assert.equal(disabled.action,'retest')
  assert.equal(disabled.retest.ready,false)
  assert.equal(disabled.retest.reason.code,'retest_disabled')
  await assert.rejects(w.approve(disabled))
  assert.equal(w.starts.length,0)
  await w.open(w.b)
  assert.deepEqual(await policy(w),defaults)
  await w.open(w.path)
  w.restart()
  assert.deepEqual(await policy(w),off)
  await change(w,'retest',true)
  await assert.rejects(w.approve(first))
  await assert.rejects(w.approve(disabled))
  const done=await w.until((await w.approve(await w.preview())).runId)
  assert.equal(done.phase,'awaiting_review')
  await change(w,'retest',false)
  assert.equal((await w.get()).correction.runId,done.runId)
  assert.equal((await w.approve(first).catch(()=>null)),null)
  assert.deepEqual(w.starts,retestScopes)
})

test('disabling repair blocks existing and missing-case writes while preserving diagnosis, manual verification and reports',async t=>{
  for(const fixture of [caseFixture,repairFixture]){
    const w=await fixture(t),before=await w.preview()
    const key=fixture===caseFixture?'addTest':'repair'
    const files=(await w.get()).files
    await change(w,'repair',false)
    const off=await w.preview()
    assert.equal(off[key].ready,false)
    assert.equal(off[key].reason.code,'repair_disabled')
    assert.equal(off.action,before.action)
    assert.deepEqual(off.scope.files,before.scope.files)
    await assert.rejects(w.approve(before))
    await assert.rejects(w.approve(off))
    assert.equal(w.read(),w.original)
    assert.equal(w.requests.length,0)
    assert.deepEqual((await w.get()).files,files)
    assert.ok((await w.send('acceptance.report',{id:w.id})).markdown)
    await change(w,'repair',true)
    await change(w,'retest',false)
    const run=await w.until((await w.approve()).runId)
    assert.equal(run.phase,'awaiting_review')
    await change(w,'repair',false)
    assert.equal((await w.send('acceptance.get',{id:run.newTaskId})).assessment.eligible,true)
    assert.equal((await w.get()).correction.phase,'awaiting_review')
    assert.ok((await w.send('acceptance.report',{id:w.id})).markdown.includes(run.runId))
  }
})

test('an off switch revokes only its own active authorization and ignores a late response after re-enabling',async t=>{
  const start=Promise.withResolvers(),late=Promise.withResolvers()
  const w=await caseFixture(t,{proposal:async(draft,req)=>{
    if(!draft){start.resolve(req);return late.promise}
  }})
  const plan=await w.preview(),{runId}=await w.approve(plan)
  const req=await start.promise
  await change(w,'retest',false)
  assert.equal((await w.status(runId)).active,true)
  await change(w,'repair',false)
  assert.equal(req.signal.aborted,true)
  assert.equal((await w.status(runId)).reason.code,'repair_disabled')
  await change(w,'repair',true)
  late.resolve()
  await tick()
  assert.equal(w.read(),w.original)
  assert.ok(w.exists(newPath)&&w.exists(newPath+'.meta'))
  assert.equal((await w.approve(plan)).runId,runId)
  assert.equal((await w.status(runId)).phase,'cancelled')
  assert.equal(w.starts.length,1)
})

test('turning off retests keeps completed evidence and an ordinary editor run can still be used',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const plan=await w.preview(),{runId}=await w.approve(plan)
  await w.until(runId,r=>r.editorRunId==='unity-step-2')
  await change(w,'repair',false)
  assert.equal((await w.status(runId)).active,true)
  await change(w,'retest',false)
  await tick()
  const stopped=await w.until(runId)
  assert.equal(stopped.reason.code,'retest_disabled')
  assert.equal((await w.get()).files.length,1)
  const {jobId}=await w.send('editor.verify',{id:w.id,version:stopped.reviewVersion,...retestScopes[1],confirmed:true})
  await tick()
  const result=await w.send('editor.result',{id:w.id,jobId})
  assert.equal(result.status,'done',result.error)
  assert.equal((await w.get()).files.length,2)
  assert.equal((await w.approve(plan)).runId,runId)
  assert.equal(w.starts.length,3)
})

test('legacy summaries remain usable for ordinary review, never as individual failure or correction evidence',async t=>{
  for(const failed of [false,true]){
    const w=await recorded(t,{focus:false,failed})
    const previous=await w.get()
    assert.equal(previous.files[0].editor.caseResult,undefined)
    await change(w,'retest',false)
    await change(w,'repair',false)
    w.restart()
    const current=await w.get()
    assert.deepEqual(current.files,previous.files)
    assert.equal(current.correction,undefined)
    assert.equal(current.assessment.eligible,!failed)
    const proof=await w.send('editor.correction',{id:w.id,target})
    assert.equal(proof.status,'unverified')
    const plan=await w.preview()
    assert.ok(!plan.repair?.ready)
    if(failed){
      await change(w,'repair',true)
      assert.equal((await w.preview()).action,'manual')
      assert.equal(w.runCount(),1)
    }else{
      const review=await w.send('acceptance.review',{id:w.id,version:current.version,decision:'accept',
        items:current.criteria.map(()=>({status:'pass',evidence:'人工核对原验收要求和本版报告'}))})
      assert.equal(review.verdict,'accepted')
      assert.equal((await w.get()).correction,undefined)
    }
  }
})

test('an upgrade imports outstanding editor IDs once, even if interrupted receipts survive a later successful manual run',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const {runId}=await w.approve(await w.preview())
  const old=await w.until(runId,r=>!!r.editorRunId)
  await w.cancel(runId)
  await tick()
  {
    using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
    db.exec('DROP TABLE editor_pending')
  }
  w.restart()
  const read=()=>{
    using db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
    return db.prepare('SELECT pid,runId FROM editor_pending WHERE project=?').get(w.path)
  }
  assert.deepEqual({...read()},{pid:42,runId:old.editorRunId})
  const {jobId}=await w.send('editor.verify',{id:w.id,version:w.first.version,...retestScopes[0],confirmed:true})
  await tick()
  assert.equal((await w.send('editor.result',{id:w.id,jobId})).status,'done')
  assert.equal(read(),undefined)
  w.restart()
  assert.equal(read(),undefined)
  assert.equal((await w.status(runId)).editorRunId,old.editorRunId)
})
