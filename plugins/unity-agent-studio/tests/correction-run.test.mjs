import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {readFileSync,readdirSync,statSync} from 'node:fs'
import {setImmediate as tick} from 'node:timers/promises'
import {retestFixture,retestScopes,caseGoal,symptom,script,put,nunit,version} from './quality-fixture.mjs'

const files=path=>readdirSync(path,{recursive:true}).sort().map(name=>{
  const file=join(path,name),stat=statSync(file)
  return [name,stat.mtimeMs,stat.isFile()&&readFileSync(file,'utf8')]
})

test('one approval runs only the missing scopes in order, on the same task, without role calls or project writes',async t=>{
  const w=await retestFixture(t,{hold:[1,2]})
  const calls=w.calls.length,disk=files(w.path)
  const plan=await w.preview()
  assert.deepEqual(plan.retest.tests,retestScopes)
  assert.equal(plan.retest.available,15)
  assert.equal(plan.retest.ready,true)
  const {runId}=await w.approve(plan)
  assert.ok(runId)
  const first=await w.until(runId,s=>!!s.editorRunId)
  assert.equal(first.editorRunId,'unity-step-1')
  assert.equal(first.phase,'verifying')
  assert.deepEqual(first.current,retestScopes[0])
  assert.deepEqual(w.starts,[retestScopes[0]])
  assert.deepEqual(w.finished,[])
  assert.equal((await w.get()).correction.runId,runId)
  w.release(1)
  const second=await w.until(runId,s=>s.editorRunId==='unity-step-2')
  assert.equal(second.completed.length,1)
  assert.equal(second.completed[0].editorRunId,'unity-step-1')
  assert.equal((await w.get()).version,w.first.version+1)
  w.release(2)
  const done=await w.until(runId)
  assert.equal(done.phase,'awaiting_review')
  assert.equal(done.completed.length,3)
  assert.deepEqual(w.starts,retestScopes)
  assert.deepEqual(w.finished,[1,2,3])
  assert.deepEqual(files(w.path),disk)
  assert.equal(w.calls.length,calls)
  const r=await w.get()
  assert.equal(r.version,w.first.version+3)
  assert.equal(r.correction.runId,runId)
  assert.equal(r.verdict,'pending')
  assert.equal(r.assessment.eligible,true)
  assert.equal(r.assessment.accepted,false)
  assert.ok(r.files.every((f,i)=>f.editor.correctionId===runId&&f.editor.runId==='unity-step-'+(i+1)&&!f.shared&&
    f.editor.taskId===w.id&&f.id===done.completed[i].proofRef))
  assert.ok(!JSON.stringify(done).includes('private diagnostic'))
  const {markdown}=await w.send('acceptance.report',{id:w.id})
  assert.ok(markdown.includes(runId)&&markdown.includes('unity-step-3')&&!markdown.includes('已修复'))
  assert.equal((await w.send('dispatch.versions',{id:w.id})).items.length,1)
  const approved=await w.send('acceptance.review',{id:w.id,version:r.version,decision:'accept',
    items:r.criteria.map(()=>({status:'pass',evidence:'已核对'}))})
  assert.equal(approved.verdict,'accepted')
})

test('two windows can only consume a server-issued retest once; unrelated actions, patches and paths are rejected',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const plan=await w.preview()
  for(const extra of [{confirmed:false},{planId:'unknown'},{revision:'forged'},{tests:[]},{share:true},
    {role:'code'},{target:script},{path:w.b},{id:w.task.dispatch.tasks[0].id}]){
    await assert.rejects(w.approve(plan,extra))
  }
  const add=await w.preview({symptom,caseGoal:{...caseGoal,fullName:'Tea.Entry.ReopenAgain'}})
  assert.ok(!add.retest?.ready)
  await assert.rejects(w.approve(add))
  assert.equal(w.starts.length,0)
  const attempts=await Promise.allSettled([w.approve(plan),w.approve(plan)])
  const ids=attempts.filter(a=>a.status==='fulfilled').map(a=>a.value.runId)
  assert.equal(ids.length,2)
  assert.equal(new Set(ids).size,1)
  const [runId]=ids
  await w.until(runId,r=>!!r.editorRunId)
  assert.equal(w.starts.length,1)
  assert.equal((await w.approve(plan)).runId,runId)
  await assert.rejects(w.send('correction.get',{id:w.task.dispatch.tasks[0].id,runId}))
  await assert.rejects(w.send('correction.cancel',{id:w.id,runId,path:w.b}))
  assert.equal((await w.preview()).action,'blocked')
  w.release(1)
  await w.until(runId)
  assert.equal((await w.approve(plan)).runId,runId)
  assert.equal(w.starts.length,3)
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
  for(const table of ['correction_runs','correction_plans'])assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,1)
  assert.ok(db.prepare('SELECT count(*) n FROM correction_events').get().n>=6)
})

async function attach(w,version,i=0){
  const xml='<test-run id="import-'+i+'" result="Passed" total="1" passed="1" failed="0" skipped="0" inconclusive="0"/>'
  return w.send('acceptance.attach',{id:w.id,version,kind:'nunit',base64:Buffer.from(xml).toString('base64')})
}
async function changeRole(w){
  const {profiles}=await w.send('agents',{scope:'project'})
  const config=profiles.code
  await w.send('agent.save',{scope:'project',role:'code',revision:config.revision,config:{...config,access:'read'}})
}

test('a stop preserves the last attachment, ignores late results and requires a fresh plan for the remainder',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const plan=await w.preview(),{runId}=await w.approve(plan)
  const before=await w.until(runId,r=>r.editorRunId==='unity-step-2')
  assert.equal(before.completed.length,1)
  await assert.rejects(w.send('editor.verify',{id:w.id,version:before.reviewVersion,confirmed:true,...retestScopes[0]}),/补测/)
  const stopped=await w.cancel(runId)
  assert.equal(stopped.phase,'cancelled')
  assert.equal(stopped.mayBeRunning,true)
  assert.equal(stopped.editorRunId,'unity-step-2')
  assert.deepEqual(stopped.completed,before.completed)
  assert.deepEqual((await w.cancel(runId)),stopped)
  w.release(2)
  await tick()
  assert.equal((await w.get()).files.length,1)
  assert.deepEqual(w.finished,[1])
  assert.equal((await w.approve(plan)).phase,'cancelled')
  assert.equal(w.starts.length,2)
  const call=w.editor.call
  w.editor.call=async(hit,g,v,...rest)=>g==='test'&&v==='status'?{status:'running',id:'unity-step-2'}:call(hit,g,v,...rest)
  const version=before.reviewVersion
  assert.equal((await w.preview({version})).action,'blocked')
  w.editor.call=call
  const fresh=await w.preview({version})
  assert.notEqual(fresh.planId,plan.planId)
  assert.deepEqual(fresh.retest.tests,retestScopes.slice(1))
  const next=await w.approve(fresh)
  assert.notEqual(next.runId,runId)
  assert.equal((await w.until(next.runId)).phase,'awaiting_review')
  assert.deepEqual(w.starts,[...retestScopes.slice(0,2),...retestScopes.slice(1)])
  assert.equal((await w.get()).files.length,3)
})

test('a failure or a skipped result stops immediately, including when other scopes still need evidence',async t=>{
  for(const [options,phase] of [[{failAt:2},'failed'],[{skipAt:2},'unverified']]){
    const w=await retestFixture(t,options),calls=w.calls.length,snapshot=files(w.path)
    const {runId}=await w.approve(await w.preview())
    const r=await w.until(runId)
    assert.equal(r.phase,phase)
    assert.equal(r.active,false)
    assert.equal(r.mayBeRunning,false)
    assert.equal(r.completed.length,2)
    assert.deepEqual(w.starts,retestScopes.slice(0,2))
    assert.equal(w.calls.length,calls)
    assert.deepEqual(files(w.path),snapshot)
    const review=await w.get()
    assert.equal(review.verdict,'pending')
    assert.equal(review.assessment.eligible,false)
    assert.equal(review.files.at(-1).editor.runId,r.completed[1].editorRunId)
    assert.ok(!JSON.stringify(r).includes('private diagnostic'))
    assert.equal((await w.send('dispatch.versions',{id:w.id})).items.length,1)
    if(phase==='failed')assert.ok(!(await w.preview({version:review.version})).retest?.ready)
  }
})

test('approval rechecks branch, HEAD, project, exact catalog, instance, role permissions and delivery',async t=>{
  const w=await retestFixture(t),plan=await w.preview()
  for(const [obj,key,value] of [[w.git,'branch','feat/other'],[w.git,'head','b'.repeat(40)],
    [w.cases[0],'Assembly','Other.Tests'],[w.editor,'identify',async()=>({pid:45,version})]]){
    const original=obj[key]
    obj[key]=value
    await assert.rejects(w.approve(plan))
    obj[key]=original
  }
  const original=readFileSync(join(w.path,script),'utf8')
  put(w.path,script,original+' // changed')
  await assert.rejects(w.approve(plan))
  put(w.path,script,original)
  await w.open(w.b)
  await w.open(w.a)
  await assert.rejects(w.approve(plan))
  const next=await w.preview()
  await changeRole(w)
  await assert.rejects(w.approve(next))
  assert.equal(w.starts.length,0)
  assert.equal((await w.get()).correction,undefined)
})

test('a changed original goal and a concurrent external attachment cannot consume an old approval',async t=>{
  const w=await retestFixture(t)
  const plan=await w.preview()
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const sql=db.prepare('UPDATE tasks SET body=? WHERE id=?')
  const saved=db.prepare('SELECT body FROM tasks WHERE id=?').get(w.id).body
  const task=JSON.parse(saved)
  task.goal.tests.pop()
  sql.run(JSON.stringify(task),w.id)
  await assert.rejects(w.approve(plan))
  sql.run(saved,w.id)
  const current=await w.preview(),call=w.editor.call
  let changed=false
  w.editor.call=async(hit,g,v,...rest)=>{
    if(g==='test'&&v==='list'&&!changed){
      changed=true
      await attach(w,w.first.version)
    }
    return call(hit,g,v,...rest)
  }
  await assert.rejects(w.approve(current),/变更|变化/)
  assert.ok(changed)
  assert.equal(w.starts.length,0)
  assert.equal(db.prepare('SELECT count(*) n FROM correction_runs').get().n,0)
})

test('an external edit, a role change, or a project switch revokes a running approval',async t=>{
  for(const action of ['external','role','project','branch']){
    const w=await retestFixture(t,{hold:[2]})
    const {runId}=await w.approve(await w.preview())
    const step=await w.until(runId,r=>r.editorRunId==='unity-step-2')
    if(action==='external')await attach(w,step.reviewVersion)
    if(action==='role')await changeRole(w)
    if(action==='project'){
      await w.open(w.b)
      await assert.rejects(w.status(runId))
      await w.open(w.a)
    }
    if(action==='branch')w.git.head='c'.repeat(40)
    w.release(2)
    const end=await w.until(runId)
    assert.equal(end.phase,action==='branch'?'blocked':'cancelled')
    assert.equal(end.completed.length,1)
    assert.equal((await w.get()).files.filter(f=>f.editor).length,1)
    assert.equal(w.starts.length,2)
  }
})

test('service restart keeps the partial record and run IDs but does not replay any work',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const plan=await w.preview(),{runId}=await w.approve(plan)
  const step=await w.until(runId,r=>r.editorRunId==='unity-step-2')
  w.restart()
  w.release(2)
  await tick()
  const {correction,files}=await w.get()
  assert.equal(correction.phase,'interrupted')
  assert.equal(correction.active,false)
  assert.deepEqual(correction.completed,step.completed)
  assert.equal(correction.editorRunId,step.editorRunId)
  assert.equal(correction.mayBeRunning,true)
  assert.equal(files.length,1)
  assert.equal((await w.approve(plan)).phase,'interrupted')
  assert.deepEqual(await w.status(runId),correction)
  assert.equal(w.starts.length,2)
  const fresh=await w.preview({version:correction.reviewVersion})
  assert.deepEqual(fresh.retest.tests,retestScopes.slice(1))
})

test('capacity is calculated before approval, preserving all existing evidence even if just one slot is missing',async t=>{
  const w=await retestFixture(t)
  let r=w.first
  for(let i=0;i<13;i++)r=await attach(w,r.version,i)
  const plan=await w.preview({version:r.version})
  assert.equal(plan.retest.available,2)
  assert.equal(plan.retest.reason.code,'capacity')
  assert.equal(plan.retest.ready,false)
  await assert.rejects(w.approve(plan))
  assert.deepEqual((await w.get()).files,r.files)
  assert.equal(w.starts.length,0)
  r=await w.send('acceptance.detach',{id:w.id,version:r.version,fileId:r.files[0].id})
  const fresh=await w.preview({version:r.version})
  assert.equal(fresh.retest.available,3)
  assert.equal(fresh.retest.ready,true)
  const {runId}=await w.approve(fresh)
  assert.equal((await w.until(runId)).phase,'awaiting_review')
  assert.equal((await w.get()).files.length,15)
})

test('desk snapshots, history selection, atomic bulk changes and confirmed deletion protect the entire delivery',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const other=await w.run({role:'art',prompt:'独立美术建议'})
  const revision=async()=>(await w.send('state')).desk.revision
  const select=async source=>w.send('tasks.selection',{source,revision:await revision()})
  const manage=(operation,ids,extra)=>w.send('tasks.manage',{operation,ids,...extra})
  const before=await select('history')
  const original=await revision()
  const ids=[w.id,...w.task.dispatch.tasks.map(r=>r.id)]
  const old=await manage('delete',[w.id])
  const {runId}=await w.approve(await w.preview())
  await w.until(runId,r=>!!r.editorRunId)
  const running=await revision()
  assert.notEqual(running,original)
  for(const source of ['history','review']){
    const {items}=await select(source)
    assert.ok(!items.some(t=>ids.includes(t.id)))
  }
  const {items}=await w.send('desk.list',{kind:'review'})
  assert.ok(items.find(t=>t.id===w.id)?.verifying)
  await assert.rejects(w.send('tasks.manage',{selection:before.selection,operation:'archive'}),/变化/)
  for(const id of ids){
    for(const op of ['archive','skip','delete'])await assert.rejects(manage(op,[other.id,id]),/验证|执行/)
    assert.ok(!(await w.send('detail',{id:other.id})).archived)
    assert.notEqual((await w.send('acceptance.get',{id:other.id})).verdict,'skipped')
  }
  await w.cancel(runId)
  await tick()
  assert.notEqual(await revision(),running)
  await assert.rejects(manage('delete',[w.id],{confirmed:true,token:old.token}),/变更/)
  const disk=files(w.path)
  const {token}=await manage('delete',[w.id])
  await manage('delete',[w.id],{confirmed:true,token})
  await assert.rejects(w.status(runId))
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
  for(const table of ['correction_runs','correction_plans','correction_events'])
    assert.equal(db.prepare('SELECT count(*) n FROM '+table).get().n,0)
  assert.deepEqual(files(w.path),disk)
})

test('a repository change during asynchronous confirmation must reject before allocating any run',async t=>{
  const w=await retestFixture(t)
  const plan=await w.preview(),call=w.editor.call
  w.editor.call=async(hit,g,v,...rest)=>{
    if(v==='list')w.git.branch='feat/different'
    return call(hit,g,v,...rest)
  }
  await assert.rejects(w.approve(plan),/变化|变更/)
  assert.equal((await w.get()).correction,undefined)
  assert.deepEqual(w.starts,[])
})

test('a second identical preview during approval does not replace or duplicate the first authorization',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const plan=await w.preview(),call=w.editor.call
  let again
  w.editor.call=async(...args)=>{
    if(args[2]==='list'&&!again){
      w.editor.call=call
      again=await w.preview()
    }
    return call(...args)
  }
  const approved=await w.approve(plan)
  assert.equal(again.planId,plan.planId)
  assert.equal((await w.approve(again)).runId,approved.runId)
  await w.until(approved.runId,r=>!!r.editorRunId)
  w.release(1)
  await w.until(approved.runId)
  assert.deepEqual(w.starts,retestScopes)
})

test('an idle failure, a different main editor or a changed catalog prevents the next launch',async t=>{
  for(const issue of ['pid','catalog','status']){
    const w=await retestFixture(t,{hold:[1]})
    const {runId}=await w.approve(await w.preview())
    await w.until(runId,s=>!!s.editorRunId)
    if(issue==='pid')w.editor.identify=async()=>({pid:43,version})
    if(issue==='catalog')w.cases.push({...w.cases[1],FullName:'Tea.Entry.DoubleClick(3)'})
    if(issue==='status'){
      const call=w.editor.call
      w.editor.call=async(...args)=>args[1]==='test'&&args[2]==='status'?{status:'unknown'}:call(...args)
    }
    w.release(1)
    const final=await w.until(runId)
    assert.equal(final.phase,issue==='status'?'unverified':'blocked')
    assert.equal(final.completed.length,1)
    assert.equal(final.mayBeRunning,false)
    assert.equal(final.editorRunId,null)
    assert.equal((await w.get()).files.length,1)
    assert.deepEqual(w.starts,[retestScopes[0]])
  }
})

test('all ten scopes are independent, even with the same filter in different modes and earlier manual evidence',async t=>{
  const scopes=['editmode','playmode'].flatMap(mode=>['','Tea','Tea.','Entry','ry.'].map(filter=>({mode,filter})))
  const w=await retestFixture(t,{tests:scopes})
  const {jobId}=await w.send('editor.verify',{id:w.id,version:w.first.version,confirmed:true,...scopes[1]})
  let job
  do{
    await tick()
    job=await w.send('editor.result',{id:w.id,jobId})
  }while(job.status==='running')
  assert.equal(job.status,'done',job.error)
  const r=await w.get(),plan=await w.preview({version:r.version})
  assert.deepEqual(plan.retest.tests,scopes.filter((_,i)=>i!==1))
  const {runId}=await w.approve(plan)
  const end=await w.until(runId)
  assert.equal(end.phase,'awaiting_review')
  assert.equal(new Set(end.completed.map(item=>item.editorRunId)).size,9)
  assert.deepEqual(w.starts,[scopes[1],...plan.retest.tests])
  const all=await w.get()
  assert.equal(all.files.length,10)
  assert.deepEqual(all.files[0],r.files[0])
  assert.equal(all.assessment.eligible,true)
})

test('simulated process loss after an attachment restores only a stopped snapshot on cold startup',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const {runId}=await w.approve(await w.preview())
  const active=await w.until(runId,r=>r.editorRunId==='unity-step-2')
  await w.cancel(runId)
  await tick()
  // Restore the on-disk instant just before the orderly cancellation to
  // exercise opening an active SQLite row without invoking close() on it.
  {
    using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
    db.prepare('UPDATE correction_runs SET active=1,phase=?,body=? WHERE runId=?').run(active.phase,JSON.stringify(active),runId)
    db.prepare('DELETE FROM correction_events WHERE runId=? AND seq>?').run(runId,active.seq)
  }
  w.restart()
  const run=await w.status(runId)
  assert.equal(run.phase,'interrupted')
  assert.equal(run.active,false)
  assert.equal(run.seq,active.seq+1)
  assert.deepEqual(run.completed,active.completed)
  assert.equal(run.editorRunId,active.editorRunId)
  w.restart()
  assert.deepEqual(await w.status(runId),run)
  assert.equal(w.starts.length,2)
})

test('a new selected delivery invalidates the old plan, and the chosen version stays pinned throughout retesting',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const old=await w.preview()
  const keys=w.first.delivery.suggested.map(p=>p.key)
  assert.ok(keys.length)
  const picked=await w.send('acceptance.select',{id:w.id,version:w.first.version,keys,confirmed:true})
  await assert.rejects(w.approve(old))
  const plan=await w.preview({version:picked.version})
  assert.equal(plan.retest?.ready,true,JSON.stringify(plan.blockers))
  const {runId}=await w.approve(plan)
  await w.until(runId,r=>!!r.editorRunId)
  await assert.rejects(w.send('dispatch.resummarize',{id:w.id,version:w.task.dispatch.version,confirmed:true,
    revision:w.opts.revisions.lead,contextToken:w.opts.contextToken}),/补测/)
  w.release(1)
  assert.equal((await w.until(runId)).phase,'awaiting_review')
  const latest=await w.get()
  assert.deepEqual(latest.selection,picked.selection)
  assert.ok(latest.files.every(f=>f.selectionHash===picked.selection.hash))
  assert.equal(latest.verdict,'pending')
})

test('a context or parallel permission change invalidates the offer before an editor command is dispatched',async t=>{
  const w=await retestFixture(t)
  const old=await w.preview()
  await w.send('parallel.set',{enabled:true})
  await assert.rejects(w.approve(old))
  const plan=await w.preview()
  const initial=await w.send('context.get')
  await w.send('context.save',{...initial,rules:'核对新的验收规则'})
  await assert.rejects(w.approve(plan))
  assert.equal(w.starts.length,0)
})

test('a manual editor operation after cancellation also requires a known idle test status',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const {runId}=await w.approve(await w.preview())
  await w.until(runId,r=>!!r.editorRunId)
  await w.cancel(runId)
  await tick()
  const call=w.editor.call
  w.editor.call=async(...args)=>args[1]==='test'&&args[2]==='status'?{status:'unknown'}:call(...args)
  const {jobId}=await w.send('editor.verify',{id:w.id,confirmed:true,version:w.first.version,...retestScopes[0]})
  let result
  do{
    await tick()
    result=await w.send('editor.result',{id:w.id,jobId})
  }while(result.status==='running')
  assert.equal(result.status,'failed')
  assert.match(result.error,/上一轮测试/)
  assert.equal(w.starts.length,1)
  assert.equal((await w.get()).files.length,0)
})

test('a failed event write rolls back the corresponding attachment and review version together',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const {runId}=await w.approve(await w.preview())
  await w.until(runId,r=>r.editorRunId==='unity-step-2')
  const before=await w.get()
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  db.exec("CREATE TRIGGER fail_event BEFORE INSERT ON correction_events WHEN NEW.state='attached' AND NEW.editorRunId='unity-step-2' "+
    "BEGIN SELECT RAISE(ABORT,'simulated local event failure'); END;")
  w.release(2)
  const result=await w.until(runId)
  assert.equal(result.phase,'blocked')
  assert.equal(result.completed.length,1)
  assert.equal(result.editorRunId,'unity-step-2')
  assert.equal(result.mayBeRunning,false)
  assert.equal(result.reason.code,'storage_error')
  assert.ok(!result.reason.message.includes('simulated'))
  const review=await w.get()
  assert.equal(review.version,before.version)
  assert.deepEqual(review.files,before.files)
  assert.equal(db.prepare('SELECT count(*) n FROM review_files WHERE task=?').get(w.id).n,1)
  const events=db.prepare('SELECT * FROM correction_events WHERE runId=? ORDER BY seq').all(runId)
  assert.equal(events.filter(e=>e.proofRef).length,1)
  assert.deepEqual(events.map(e=>e.seq),events.map((_,i)=>i+1))
  assert.equal(w.starts.length,2)
})

test('when the event log becomes unavailable even during stop, the service fails closed and recovery never replays',async t=>{
  const w=await retestFixture(t,{hold:[2]})
  const original=await w.preview()
  const {runId}=await w.approve(original)
  await w.until(runId,r=>r.editorRunId==='unity-step-2')
  {
    using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
    db.exec("CREATE TRIGGER unavailable BEFORE INSERT ON correction_events BEGIN SELECT RAISE(ABORT,'event log unavailable'); END;")
    const stopped=await w.cancel(runId)
    await tick()
    assert.equal(stopped.phase,'interrupted')
    assert.equal(stopped.active,false)
    assert.equal(stopped.reason.code,'storage_error')
    assert.deepEqual((await w.get()).correction,stopped)
    assert.deepEqual(await w.status(runId),stopped)
    assert.deepEqual(await w.approve(original),stopped)
    await assert.rejects(w.preview({version:stopped.reviewVersion}),/存储异常/)
    assert.equal(w.starts.length,2)
    db.exec('DROP TRIGGER unavailable')
  }
  w.restart()
  const recovered=await w.status(runId)
  assert.equal(recovered.phase,'interrupted')
  assert.equal(recovered.completed.length,1)
  assert.equal(recovered.active,false)
  assert.equal(w.starts.length,2)
  assert.ok((await w.preview({version:recovered.reviewVersion})).retest.ready)
})

test('deleting a cancelled receipt and restarting cannot hide a still-running Unity test from another manual job',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const other=await w.run({role:'art',prompt:'验证另一份交付'})
  const {runId}=await w.approve(await w.preview())
  const pending=await w.until(runId,r=>!!r.editorRunId)
  await w.cancel(runId)
  await tick()
  const deletion={operation:'delete',ids:[w.id]}
  const {token}=await w.send('tasks.manage',deletion)
  await w.send('tasks.manage',{...deletion,token,confirmed:true})
  w.restart()
  await assert.rejects(w.status(runId))
  const call=w.editor.call,lookups=[]
  let oldStatus='running'
  w.editor.call=async(hit,g,v,args,signal)=>{
    if(g==='test'&&v==='status'){
      if(!args.length)return {status:'completed',id:'unrelated-step'}
      lookups.push(args)
      return {status:oldStatus,id:pending.editorRunId}
    }
    return call(hit,g,v,args,signal)
  }
  const manual=async()=>{
    const {jobId}=await w.send('editor.verify',{id:other.id,version:0,confirmed:true,...retestScopes[0]})
    await tick()
    return w.send('editor.result',{id:other.id,jobId})
  }
  const blocked=await manual()
  assert.equal(blocked.status,'failed',blocked.error)
  assert.match(blocked.error,/正在执行/)
  assert.deepEqual(lookups,[['--id',pending.editorRunId]])
  assert.equal(w.starts.length,1)
  oldStatus='completed'
  const result=await manual()
  assert.equal(result.status,'done',result.error)
  assert.equal(w.starts.length,2)
  assert.equal((await w.send('acceptance.get',{id:other.id})).files.length,1)
})

test('a cancelled manual test is also checked by diagnosis after restart and cannot give a new task its result',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const {jobId}=await w.send('editor.verify',{id:w.id,version:w.first.version,confirmed:true,...retestScopes[0]})
  await tick()
  assert.equal(w.starts.length,1)
  await w.send('editor.cancel',{id:w.id,jobId})
  await tick()
  w.restart()
  const call=w.editor.call
  let oldStatus='queued'
  w.editor.call=async(hit,g,v,args,signal)=>{
    if(g==='test'&&v==='status')return args.length?{status:oldStatus,id:'unity-step-1'}:{status:'no_tests'}
    return call(hit,g,v,args,signal)
  }
  const plan=await w.preview()
  assert.equal(plan.action,'blocked')
  assert.equal((await w.get()).files.length,0)
  assert.equal(w.starts.length,1)
  oldStatus='cancelled'
  const ready=await w.preview()
  assert.ok(ready.retest.ready)
  assert.equal((await w.until((await w.approve(ready)).runId)).phase,'awaiting_review')
  assert.equal(w.starts.length,4)
  assert.ok((await w.get()).files.every(file=>file.editor.runId!=='unity-step-1'))
})
