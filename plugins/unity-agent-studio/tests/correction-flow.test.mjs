import test from 'node:test'
import assert from 'node:assert/strict'
import {repairFixture,script,testPath,put} from './quality-fixture.mjs'
import {caseFixture,newPath,focus,design,patch} from './case-fixture.mjs'
import {renameSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

test('one scoped confirmation reproduces on the original, applies a read-only suggestion, then runs all obligations on a new edition',async t=>{
  const w=await repairFixture(t)
  const untouched=[script+'.meta',testPath,testPath+'.meta'].map(w.read)
  const plan=await w.preview()
  assert.equal(plan.action,'repair',JSON.stringify(plan))
  assert.equal(plan.repair?.ready,true,JSON.stringify(plan.repair))
  assert.deepEqual(plan.repair.tests,w.tests)
  assert.deepEqual(plan.scope.target,w.focused)
  assert.equal(w.read(),w.original)
  const before=await w.get(),calls=w.calls.length
  await assert.rejects(w.approve(plan,{path:w.b}))
  await assert.rejects(w.approve(plan,{files:[script]}))
  const started=await w.approve(plan)
  assert.equal(started.active,true)
  const done=await w.until(started.runId)
  assert.equal(done.phase,'awaiting_review',JSON.stringify(done))
  assert.equal(done.probe.status,'reproduced')
  assert.equal(done.probe.editorRunId,'unity-case-2')
  assert.notEqual(done.newTaskId,w.id)
  assert.deepEqual(await w.status(done.runId,done.newTaskId),done)
  assert.equal((await w.approve(plan)).runId,done.runId)
  assert.equal(w.calls.length-calls,1)
  const [request]=w.requests
  assert.equal(request.proposalOnly,true)
  assert.equal(request.writable,false)
  assert.equal(request.fullAccess,false)
  assert.notEqual(request.cwd,w.path)
  assert.equal(request.outputSchema.additionalProperties,false)
  assert.equal(request.readDelivery,undefined)
  assert.equal(request.askUser,undefined)
  assert.equal(request.pipeline,undefined)
  assert.doesNotMatch(request.prompt,/私有|private|using NUnit|已核对茶肆入口|guid: /)
  assert.match(request.prompt,/TeaGate.Count/)
  assert.match(request.prompt,/DoubleClick\(2\)/)
  assert.deepEqual(w.events,['run:Tea.Entry.DoubleClick','run:Tea.Entry.DoubleClick','proposal','refresh',
    'run:Tea.Entry.DoubleClick','run:Tea.Entry.Reopen'])
  assert.deepEqual([script+'.meta',testPath,testPath+'.meta'].map(w.read),untouched)
  assert.equal(w.read(),w.original.replace('=> clicks;', '=> clicks > 0 ? 1 : 0;'))
  assert.deepEqual((await w.get()).files,before.files)
  const review=await w.send('acceptance.get',{id:done.newTaskId})
  assert.equal(review.assessment.eligible,true,JSON.stringify(review.assessment.gaps))
  assert.equal(review.assessment.correction.status,'verified')
  assert.equal(review.verdict,'pending')
  assert.equal(review.history.length,0)
  assert.equal(review.files.length,2)
  assert.equal(review.files[0].editor.caseResult.status,'Passed')
  assert.notEqual(review.assessment.fingerprint,before.assessment.fingerprint)
  assert.deepEqual(review.files.map(f=>f.editor.fingerprint),[review.assessment.fingerprint,review.assessment.fingerprint])
  assert.equal(review.correction.runId,done.runId)
  assert.equal(done.change.path,script)
  assert.equal(done.change.afterHash,review.assessment.changes[0].after.hash)
  assert.equal(done.change.beforeHash,review.assessment.changes[0].before.hash)
  w.restart()
  assert.equal((await w.send('acceptance.get',{id:done.newTaskId})).assessment.eligible,true)
})

test('a passed original, unrelated exception, changed catalog or incomplete result never creates an edition or contacts a model',async t=>{
  for(const [options,phase] of [
    [{passed:true},'not_reproduced'],
    [{result:run=>{run.results[0].message='Unhandled exception'}},'unverified'],
    [{result:run=>{run.results=[]}},'unverified'],
    [{result:run=>{run.results[0].fullName='Tea.Entry.DoubleClick(9)'}},'unverified']
  ]){
    const w=await repairFixture(t,options)
    const done=await w.until((await w.approve()).runId)
    assert.equal(done.phase,phase,JSON.stringify(done))
    assert.ok(!done.newTaskId)
    assert.equal(w.requests.length,0)
    assert.equal(w.read(),w.original)
    assert.equal((await w.get()).files.length,1)
  }
})

test('a failure in the original case or a new regression retains the patch and stops with a distinct reason',async t=>{
  for(const failed of [3,4]){
    const w=await repairFixture(t,{failed})
    const done=await w.until((await w.approve()).runId)
    assert.equal(done.phase,'failed',JSON.stringify(done))
    assert.equal(done.reason.code,failed===3?'still_failing':'regression')
    assert.equal(w.requests.length,1)
    assert.equal(w.starts.length,failed)
    assert.notEqual(w.read(),w.original)
    const review=await w.send('acceptance.get',{id:done.newTaskId})
    assert.equal(review.assessment.eligible,false)
    assert.equal(review.assessment.tests.status,'failed')
    assert.equal(review.files.length,failed-2)
    assert.equal(review.files.at(-1).summary.failed,1)
  }
})

test('an ordinary editor failure offers an assertion candidate but needs a fresh focused run before writing',async t=>{
  const w=await repairFixture(t,{unfocused:true})
  const review=await w.get(),proof=review.files[0].editor
  assert.equal(proof.caseResult,undefined)
  assert.deepEqual(proof.candidate,w.focused)
  assert.equal(JSON.stringify(proof).includes('stackTrace'),false)
  const plan=await w.preview()
  assert.equal(plan.repair?.ready,true,JSON.stringify(plan))
  assert.ok(plan.findings.some(f=>f.code==='assertion_candidate'))
  assert.equal(w.requests.length,0)
  const done=await w.until((await w.approve(plan)).runId)
  assert.equal(done.phase,'awaiting_review',JSON.stringify(done))
  assert.equal(done.probe.status,'reproduced')
})

test('cancellation, restart and permission loss during the sole proposal ignore late output and never replay approval',async t=>{
  for(const action of ['cancel','restart','permissions']){
    const began=Promise.withResolvers(),late=Promise.withResolvers()
    const w=await repairFixture(t,{propose:async req=>{began.resolve(req);return late.promise}})
    const plan=await w.preview(),started=await w.approve(plan)
    const req=await began.promise
    const pending=await w.status(started.runId)
    assert.equal(pending.phase,'proposing')
    assert.equal((await w.approve(plan)).runId,started.runId)
    await assert.rejects(w.send('start',{role:'art',prompt:'请看美术'}),/纠错|执行/)
    await assert.rejects(w.send('tasks.manage',{operation:'delete',ids:[pending.newTaskId]}))
    if(action==='restart')w.restart()
    if(action==='cancel')await w.cancel(started.runId,pending.newTaskId)
    if(action==='permissions'){
      const config=(await w.send('agents',{scope:'project'})).profiles.code
      await w.send('agent.save',{scope:'project',role:'code',revision:config.revision,config:{...config,access:'read'}})
    }
    assert.ok(req.signal.aborted)
    late.resolve({result:'{"original":"clicks","replacement":"clicks > 0 ? 1 : 0"}'})
    const end=await w.until(started.runId)
    assert.equal(end.phase,action==='restart'?'interrupted':'cancelled')
    assert.equal((await w.approve(plan)).phase,end.phase)
    assert.equal((await w.done({id:end.newTaskId})).status,'stopped')
    assert.equal(w.requests.length,1)
    assert.equal(w.starts.length,2)
    assert.equal(w.read(),w.original)
  }
})

test('a dirty or unknown Git baseline and untracked source files never authorize a repair',async t=>{
  const w=await repairFixture(t)
  const snapshot={...w.git}
  for(const patch of [{dirty:true,files:['?? Assets/Other.cs']},{files:['M  '+script]},{head:''},{repo:false},{tracked:false},
    {branch:'develop'},{branch:'main'},{branch:'bad'},{root:''}]){
    for(const key of Object.keys(w.git))delete w.git[key]
    Object.assign(w.git,snapshot,patch)
    const plan=await w.preview()
    assert.ok(!plan.repair?.ready,JSON.stringify(patch))
    await assert.rejects(w.approve(plan))
  }
  assert.equal(w.starts.length,1)
  assert.equal(w.requests.length,0)
})

test('branch, untracked, role, catalog and file changes cannot slip through the proposal wait',async t=>{
  for(const change of ['branch','head','root','untracked','staged','meta','test','script','catalog']){
    const w=await repairFixture(t,{propose:async()=>{
      if(change==='branch')w.git.branch='feat/switched'
      if(change==='head')w.git.head='f'.repeat(40)
      if(change==='root')w.git.root=w.b
      if(change==='untracked')w.git.files=['?? Assets/Extra.cs']
      if(change==='staged')w.git.files=['M  '+script]
      if(change==='meta')put(w.path,script+'.meta','outside')
      if(change==='test')put(w.path,testPath,'changed test')
      if(change==='script')put(w.path,script,'// new script')
      if(change==='catalog')w.cases[0]={...w.cases[0],FullName:'Tea.Entry.DoubleClick(3)'}
      return {result:'{"original":"clicks","replacement":"clicks > 0 ? 1 : 0"}'}
    }})
    const done=await w.until((await w.approve()).runId)
    assert.equal(done.phase,'blocked',change)
    assert.equal(w.read(),change==='script'?'// new script':w.original,change)
    assert.equal(w.starts.length,2)
    assert.equal(done.change,undefined)
  }
})

test('failure to compile or reload and foreign changes after writing stop before any new test and retain the exact change',async t=>{
  for(const problem of ['compile','reload','tracked','untracked','test']){
    const w=await repairFixture(t,{compileError:problem==='compile',
      state:loaded=>loaded&&problem==='reload'?{codeLoadCount:1}:{},
      refresh:()=>{
        if(problem==='tracked')w.git.files=[' M '+script,' M Assets/Other.cs']
        if(problem==='untracked')w.git.files=[' M '+script,'?? Assets/New.cs']
        if(problem==='test')put(w.path,testPath,'// changed')
      }})
    const run=await w.until((await w.approve()).runId)
    assert.equal(run.phase,'blocked',problem)
    assert.equal(run.stoppedAt,'importing')
    assert.equal(run.change.path,script)
    assert.notEqual(w.read(),w.original)
    assert.equal(w.starts.length,2)
    assert.equal((await w.send('acceptance.get',{id:run.newTaskId})).assessment.eligible,false)
  }
})

test('bulk operations cannot split a live repair, deleting only the successor later removes its linked receipt without deleting the source',async t=>{
  const hold=Promise.withResolvers()
  const w=await repairFixture(t,{beforeResult:index=>index===4?hold.promise:undefined})
  const {runId}=await w.approve()
  const pending=await w.until(runId,r=>r.completed.length===1&&!!r.editorRunId)
  const manage=(operation,id,extra)=>w.send('tasks.manage',{operation,ids:[id],...extra})
  for(const id of [w.id,pending.newTaskId,pending.writerId,...w.task.dispatch.tasks.map(t=>t.id)])
    for(const operation of ['delete','skip','archive'])await assert.rejects(manage(operation,id))
  const stopped=await w.cancel(runId,pending.newTaskId)
  hold.resolve()
  assert.equal(stopped.phase,'cancelled')
  assert.equal(stopped.completed.length,1)
  await w.done({id:pending.newTaskId})
  const review=await w.send('acceptance.get',{id:pending.newTaskId})
  assert.equal(review.files.length,1)
  assert.equal(review.assessment.eligible,false)
  const {token,items}=await manage('delete',pending.newTaskId)
  assert.ok(!items.some(row=>row.id===w.id))
  await manage('delete',pending.newTaskId,{token,confirmed:true})
  await assert.rejects(w.status(runId,pending.newTaskId))
  assert.ok(!(await w.get()).correction)
  assert.equal((await w.get()).files.length,1)
  assert.notEqual(w.read(),w.original)
})

test('an unstable assertion or a prior non-reproduction of this exact source never authorizes a retry against the same evidence',async t=>{
  for(const passed of [false,true]){
    const w=await repairFixture(t,{passed,result:run=>{if(!passed)run.results[0].message='  Expected: 1\n  But was:  3\n'}})
    const done=await w.until((await w.approve()).runId)
    assert.equal(done.phase,passed?'not_reproduced':'unverified')
    assert.equal(w.read(),w.original)
    assert.equal(w.requests.length,0)
    assert.equal(done.newTaskId,undefined)
    const again=await w.preview()
    assert.ok(!again.repair?.ready)
    assert.match(again.repair.reason.message,/不稳定|未复现/)
    await assert.rejects(w.approve(again))
  }
})

test('the exported repair receipt reports both versions, approved path and exact failure without copying raw prompts or NUnit messages',async t=>{
  const w=await repairFixture(t)
  const done=await w.until((await w.approve()).runId)
  for(const id of [w.id,done.newTaskId]){
    const {markdown}=await w.send('acceptance.report',{id})
    for(const term of ['定向纠错','原版已复现',w.focused.fullName,w.id,done.newTaskId,done.writerId,
      'unity-case-2','unity-case-3','unity-case-4',done.change.beforeHash,done.change.afterHash,done.change.path])
      assert.ok(markdown.includes(term),term)
    assert.doesNotMatch(markdown,/But was|只返回 JSON|undefined|stackTrace/)
  }
})

test('repair refuses an ambiguous required case and a target catalog different from the failing report',async t=>{
  const w=await repairFixture(t)
  w.cases.push({...w.cases[1],Assembly:'Another.Tests'})
  const ambiguous=await w.preview()
  assert.equal(ambiguous.repair?.ready,false)
  assert.match(ambiguous.repair.reason.message,/用例|清单/)
  w.cases.pop()
  w.cases.push({...w.cases[0],FullName:'Tea.Entry.DoubleClick(3)'})
  const changed=await w.preview()
  assert.equal(changed.repair.ready,false)
  await assert.rejects(w.approve(changed))
  assert.equal(w.starts.length,1)
  assert.equal(w.requests.length,0)
})

test('a passing result under the original failed Unity ID cannot become evidence for a new edition',async t=>{
  const w=await repairFixture(t)
  const call=w.editor.call
  w.editor.call=async(hit,group,verb,args,signal)=>{
    const replay=group==='test'&&verb==='status'&&args.at(-1)==='unity-case-1'
    const data=await call(hit,group,verb,replay?[...args.slice(0,-1),'unity-case-3']:args,signal)
    if(group==='test'&&verb==='run'&&data.operation.id==='unity-case-3')data.operation.id='unity-case-1'
    if(replay)data.id='unity-case-1'
    return data
  }
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.reason.code,'run_mismatch')
  assert.equal(done.completed.length,0)
  const after=await w.send('acceptance.get',{id:done.newTaskId})
  assert.equal(after.files.length,0)
  assert.equal(after.assessment.eligible,false)
})

test('test-first creates one edition, preserves the original and all obligations, and writes only three approved paths',async t=>{
  const w=await caseFixture(t),untouched=[script+'.meta',testPath,testPath+'.meta'].map(w.read)
  const plan=await w.preview()
  assert.equal(plan.action,'add_test')
  assert.equal(plan.addTest?.ready,true,JSON.stringify(plan))
  assert.deepEqual(plan.addTest.design,design)
  assert.deepEqual(plan.addTest.tests,w.tests)
  assert.equal(plan.addTest.target.fullName,focus)
  assert.equal(w.exists(newPath),false)
  assert.equal(w.requests.length,0)
  await assert.rejects(w.approve(plan,{expected:'0'}))
  const before=await w.get()
  const started=await w.approve(plan),done=await w.until(started.runId)
  assert.equal(done.phase,'awaiting_review',JSON.stringify(done))
  assert.equal(done.probe.status,'reproduced')
  assert.equal(done.probe.editorRunId,'unity-new-1')
  assert.equal(done.actual,'False')
  assert.deepEqual(w.events,['design','refresh','run:'+focus,'patch','refresh','run:'+focus,'run:Tea.Entry'])
  assert.equal(w.read(),w.original.replace(patch.original,patch.replacement))
  assert.deepEqual([script+'.meta',testPath,testPath+'.meta'].map(w.read),untouched)
  assert.deepEqual(done.testFiles.map(f=>f.path),[newPath,newPath+'.meta'])
  assert.equal(done.testFiles[0].hash,done.probe.before.testHash)
  assert.deepEqual((await w.get()).files,before.files)
  assert.equal((await w.approve(plan)).runId,done.runId)
  const review=await w.send('acceptance.get',{id:done.newTaskId})
  assert.equal(review.assessment.eligible,true,JSON.stringify(review.assessment.gaps))
  assert.equal(review.assessment.correction.status,'verified')
  assert.equal(review.verdict,'pending')
  assert.deepEqual(review.assessment.changes.map(c=>c.path).sort(),[script,newPath,newPath+'.meta'])
  assert.ok(review.assessment.changes.every(c=>c.taskId===done.writerId))
  assert.deepEqual(review.files.map(f=>f.editor.runId),['unity-new-2','unity-new-3'])
  const old=await w.send('detail',{id:w.id}),next=await w.send('detail',{id:done.newTaskId})
  assert.equal(next.dispatch.previousBatchId,old.id)
  assert.deepEqual(old.goal,w.task.goal)
  assert.deepEqual(next.goal.criteria,old.goal.criteria)
  assert.deepEqual(next.goal.targets,[...old.goal.targets,{role:'code',action:'add',path:newPath}])
  assert.deepEqual(next.goal.tests,[...old.goal.tests,w.tests[0]])
  assert.deepEqual(next.dispatch.tasks.map(t=>t.role),['code','test'])
  assert.equal(next.dispatch.tasks[1].id,old.dispatch.tasks[1].id)
  assert.equal(next.dispatch.tasks[1].access,'read')
  const {markdown}=await w.send('acceptance.report',{id:next.id})
  for(const term of [newPath,newPath+'.meta',focus,script,'unity-new-1','unity-new-3','原版已复现'])assert.ok(markdown.includes(term),term)
  assert.doesNotMatch(markdown,/undefined|But was|stackTrace|只返回 JSON/)
  for(const request of w.requests){
    assert.equal(request.proposalOnly,true)
    assert.equal(request.writable,false)
    assert.equal(request.fullAccess,false)
    assert.notEqual(request.cwd,w.path)
    assert.deepEqual(request.mcp,[])
    assert.deepEqual(request.skills,[])
    assert.match(request.prompt,/TeaGate.Count/)
    assert.doesNotMatch(request.prompt,/私有|private|已核对茶肆入口|guid: /)
  }
})

test('test-first stops before the program proposal on a passing original, wrong failure, no cases, missing mate or compile failure',async t=>{
  const failures=[
    ['passed',{passed:true},'not_reproduced'],
    ['line',{result:r=>r.results[0].stackTrace=r.results[0].stackTrace.replace(/:\d+$/,':1')},'unverified'],
    ['expected',{result:r=>r.results[0].message='  Expected: 2\n  But was:  0\n'},'unverified'],
    ['wrong value',{result:r=>r.results[0].message='  Expected: True\n  But was:  True\n'},'unverified'],
    ['wrong type',{result:r=>r.results[0].message='  Expected: True\n  But was:  0\n'},'unverified'],
    ['exception',{result:r=>r.results[0].message='  unexpected error'},'unverified'],
    ['zero',{zero:true},'blocked'],
    ['no meta',{noMeta:true},'blocked'],
    ['compile',{compile:2},'blocked']
  ]
  for(const [key,options,phase] of failures){
    const w=await caseFixture(t,options)
    const plan=await w.preview(),done=await w.until((await w.approve(plan)).runId)
    assert.equal(done.phase,phase,key+': '+JSON.stringify(done.reason))
    assert.equal(w.read(),w.original)
    assert.deepEqual(w.events.slice(0,2),['design','refresh'])
    assert.equal(w.requests.length,1)
    assert.equal(done.change,undefined)
    assert.ok(w.exists(newPath))
    assert.equal(done.testFiles[0].path,newPath)
    assert.equal((await w.get()).files.length,0)
    assert.deepEqual(done.completed,[])
    assert.equal((await w.send('detail',{id:done.newTaskId})).status,'failed')
    const {markdown}=await w.send('acceptance.report',{id:w.id})
    assert.match(markdown,/尚未修改玩法/)
    assert.ok(markdown.includes(newPath+'.meta'))
    assert.doesNotMatch(markdown,/undefined|But was|stackTrace/)
    if(key==='no meta')assert.match(done.reason.message,/meta/)
    if(key==='compile')assert.match(done.reason.message,/编译/)
    assert.equal((await w.approve(plan)).runId,done.runId)
    assert.equal(w.requests.length,1)
  }
})

test('test-first rejects a disabled test member, a drifting approval or a mismatched design before creating files',async t=>{
  for(const action of ['unavailable','occupied','ignored','draft','anchor','membership']){
    const w=await caseFixture(t,{proposal:()=>({...design,expected:'0'})})
    if(action==='unavailable'){
      const config=(await w.send('agents',{scope:'project'})).profiles.test
      await w.send('agent.save',{scope:'project',role:'test',revision:config.revision,config:{...config,access:'isolated'}})
    }
    if(action==='ignored')w.git.creatable=false
    const plan=await w.preview()
    if(action==='unavailable'||action==='ignored'){
      assert.equal(plan.addTest.ready,false)
      assert.match(plan.addTest.reason.message,action==='ignored'?/Git/:/测试成员/)
    }else assert.equal(plan.addTest.ready,true)
    if(action==='occupied')put(w.path,newPath+'.meta','user work')
    if(action==='anchor')put(w.path,'Assets/Tests/Tea.Tests.asmdef',w.read('Assets/Tests/Tea.Tests.asmdef')+' ')
    if(action==='membership')w.cases.push({FullName:focus,Mode:'PlayMode',Assembly:'Tea.Tests'})
    if(action==='draft'){
      const done=await w.until((await w.approve(plan)).runId)
      assert.equal(done.phase,'blocked')
      assert.match(done.reason.message,/不一致/)
    }else await assert.rejects(w.approve(plan))
    assert.equal(w.requests.length,action==='draft'?1:0)
    assert.equal(w.exists(newPath),false)
    assert.equal(w.read(),w.original)
    assert.equal(w.starts.length,0)
    if(action==='occupied')assert.equal(w.read(newPath+'.meta'),'user work')
  }
})

function tamper(w,action){
  const target=join(w.path,newPath),code=w.read(newPath)
  if(action==='delete')unlinkSync(target)
  if(action==='replace'){
    renameSync(target,target+'.bak')
    put(w.path,newPath,code)
  }
  if(action==='weaken')put(w.path,newPath,code.replace('AreEqual(true','AreEqual(false'))
  if(action==='skip')put(w.path,newPath,code.replace('Framework.Test','Framework.Ignore'))
  if(action==='meta')put(w.path,newPath+'.meta','guid: '+'8'.repeat(32))
  if(action==='assembly')put(w.path,'Assets/Tests/Tea.Tests.asmdef',w.read('Assets/Tests/Tea.Tests.asmdef')+' ')
}

test('test-first rejects replacement, weaker assertion, ignore, deletion, assembly or mate change before patch or between runs',async t=>{
  for(const stage of ['before','after'])for(const action of ['delete','replace','weaken','skip','meta','assembly']){
    const w=await caseFixture(t,{
      proposal:draft=>{if(!draft&&stage==='before')tamper(w,action)},
      refresh:n=>{if(n===3&&stage==='after')tamper(w,action)}
    })
    const done=await w.until((await w.approve()).runId)
    assert.equal(done.phase,'blocked',stage+' '+action+' '+JSON.stringify(done.reason))
    assert.equal(done.probe.status,'reproduced')
    assert.deepEqual(w.starts,[focus])
    assert.equal(w.read()===w.original,stage==='before')
    if(stage==='after')assert.equal((await w.send('acceptance.get',{id:done.newTaskId})).assessment.eligible,false)
  }
})

test('test-first retains a partial diff and never grants manual verification for the running edition or replays a late patch',async t=>{
  for(const action of ['cancel','restart','permission']){
    const began=Promise.withResolvers(),late=Promise.withResolvers()
    const w=await caseFixture(t,{proposal:async(draft,req)=>{
      if(!draft){began.resolve(req);return late.promise}
    }})
    const plan=await w.preview(),started=await w.approve(plan),req=await began.promise
    const run=await w.status(started.runId)
    assert.equal(run.phase,'proposing')
    assert.equal(run.probe.status,'reproduced')
    assert.equal(run.testFiles.length,2)
    const text=w.read(newPath)
    assert.equal(w.read(),w.original)
    await assert.rejects(w.send('editor.verify',{id:run.newTaskId,version:0,...w.tests[0],confirmed:true,probe:true}),/纠错|已完成/)
    if(action==='restart')w.restart()
    else if(action==='permission'){
      const config=(await w.send('agents',{scope:'project'})).profiles.test
      await w.send('agent.save',{scope:'project',role:'test',revision:config.revision,config:{...config,access:'isolated'}})
    }else await w.cancel(started.runId)
    assert.ok(req.signal.aborted)
    late.resolve(patch)
    const done=await w.until(started.runId)
    assert.equal(done.phase,action==='restart'?'interrupted':'cancelled')
    assert.equal((await w.approve(plan)).runId,done.runId)
    assert.equal(w.read(),w.original)
    assert.equal(w.read(newPath),text)
    assert.deepEqual(w.starts,[focus])
    assert.equal((await w.get()).files.length,0)
  }
})

test('test-first reconciles an interrupted write for display without promoting files on disk to proof or retrying',async t=>{
  for(const state of ['test_written','written']){
    const w=await caseFixture(t)
    const plan=await w.preview()
    let stopped
    {
      using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
      db.exec("CREATE TRIGGER fail_receipt BEFORE INSERT ON correction_events WHEN new.state='"+state+
        "' BEGIN SELECT RAISE(ABORT,'test receipt interrupted'); END;")
      stopped=await w.until((await w.approve(plan)).runId)
      db.exec('DROP TRIGGER fail_receipt')
    }
    assert.equal(stopped.phase,'blocked')
    assert.equal(stopped.change,undefined)
    assert.ok(w.exists(newPath))
    if(state==='test_written'){
      assert.equal(stopped.testFiles,undefined)
      assert.equal(stopped.observation.test,'matches')
      assert.equal(w.read(),w.original)
      assert.deepEqual(w.events,['design'])
    }else{
      assert.equal(stopped.observation.script,'after')
      assert.equal(w.read(),w.original.replace(patch.original,patch.replacement))
      assert.deepEqual(w.starts,[focus])
    }
    const count=w.requests.length
    w.restart()
    const again=await w.approve(plan)
    assert.equal(again.runId,stopped.runId)
    assert.equal(again.active,false)
    assert.deepEqual(again.completed,[])
    assert.equal(w.requests.length,count)
    const {markdown}=await w.send('acceptance.report',{id:w.id})
    assert.match(markdown,/磁盘/)
    assert.doesNotMatch(markdown,/test receipt interrupted|undefined/)
  }
})

test('test-first does not treat a new check alone as acceptance or accept a substituted file after successful retests',async t=>{
  for(const check of ['unrelated failure','missing receipt','test replacement','meta replacement','assembly']){
    const w=await caseFixture(t,check==='unrelated failure'?{failed:3}:{})
    const run=await w.until((await w.approve()).runId)
    const id=run.newTaskId,review=async()=>w.send('acceptance.get',{id})
    if(check==='unrelated failure'){
      assert.equal(run.phase,'failed')
      assert.equal(run.reason.code,'regression')
    }else{
      assert.equal(run.phase,'awaiting_review')
      assert.equal((await review()).assessment.eligible,true)
      if(check==='missing receipt'){
        using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
        db.prepare("UPDATE correction_runs SET body=json_remove(body,'$.testFiles') WHERE runId=?").run(run.runId)
      }else if(check==='meta replacement'){
        const file=join(w.path,newPath+'.meta'),text=w.read(newPath+'.meta')
        renameSync(file,file+'.old')
        put(w.path,newPath+'.meta',text)
      }else tamper(w,check==='assembly'?'assembly':'replace')
    }
    const after=await review()
    assert.equal(after.assessment.eligible,false,check)
    assert.notEqual(after.assessment.correction?.status,'verified',check)
  }
})

test('an unchanged suggestion calls for manual review and preserves the failed probe and generated test',async t=>{
  const w=await caseFixture(t,{proposal:draft=>draft?design:{original:patch.original,replacement:patch.original}})
  const done=await w.until((await w.approve()).runId)
  assert.equal(done.phase,'blocked')
  assert.equal(done.probe.status,'reproduced')
  assert.equal(done.change,undefined)
  assert.equal(done.completed.length,0)
  assert.equal(w.starts.length,1)
  assert.equal(w.read(),w.original)
  assert.ok(w.exists(newPath)&&w.exists(newPath+'.meta'))
  assert.match(done.reason.message,/未提出.*请人工/)
  assert.doesNotMatch(done.reason.message,/超出/)
})
