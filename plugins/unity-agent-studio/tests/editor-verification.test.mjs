import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {parseAttachment} from '../lib/evidence.mjs'
import {workspace} from './workspace.mjs'
import {retestFixture} from './quality-fixture.mjs'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2kAAAAASUVORK5CYII='
const path=process.cwd()
const check=(mode,call,overrides={})=>verifyEditor({path,mode,...overrides},{
  identify:async target=>{assert.equal(target,path);return {pid:48,version:'6000.3.27f1'}},
  call:async (target,group,verb,args,signal)=>{
    assert.equal(target.pid,48)
    assert.equal(target.path,path)
    return call(group+' '+verb,args,signal)
  },wait:async()=>{}
})
const ready={projectPath:path,unityVersion:'6000.3.27f1',role:'main',status:'ready',playMode:'stopped',sceneDirty:false,compiling:false,domainReloadInProgress:false}
const running={...ready,status:'playing',playMode:'playing'}
const image={source:'screen',encoding:'png',width:1,height:1,base64:png}
test('editor refuses ambiguous, foreign, dirty, compiling or paused sessions and never executes user flags',async()=>{
  await assert.rejects(verifyEditor({path,mode:'capture'},{identify:async()=>null}),/匹配|就绪/)
  for(const patch of [{role:'clone'},{projectPath:path+'X'},{sceneDirty:true},{compiling:true},{playMode:'paused'},{domainReloadInProgress:true}]){
    const calls=[]
    await assert.rejects(check('playCapture',async name=>{calls.push(name);return {...ready,...patch}}))
    assert.deepEqual(calls,['editor status'])
  }
  for(const overrides of [{mode:'quit'},{mode:'editmode',filter:'--save'},{mode:'playmode',filter:'A\nB'}])
    await assert.rejects(check('editmode',()=>assert.fail(),overrides),/参数|筛选|操作/)
})

test('capture proves advancing frames and restores only sessions started by this action, even on an error',async()=>{
  const make=async (owns,fail)=>{
    let n=0
    const calls=[]
    const proof=check(owns?'playCapture':'capture',async name=>{
      calls.push(name)
      if(name==='editor status'){
        if(owns&&n++===0)return ready
        if(calls.includes('editor.playmode stop'))return ready
        return {...running,frameCount:++n}
      }
      if(name==='capture game_view')return fail?{...image,base64:'bad png'}:image
      return null
    })
    if(fail)await assert.rejects(proof,/截图|图片|PNG/)
    else{
      const result=await proof
      assert.equal(result.attachment.base64,png)
      assert.equal(result.proof.version,ready.unityVersion)
      assert.ok(result.proof.frame>0)
    }
    for(const action of ['editor.playmode start','editor.playmode stop'])assert.equal(calls.includes(action),owns)
  }
  await make(true,false)
  await make(false,false)
  await make(true,true)
  await assert.rejects(check('capture',async name=>name==='editor status'?{...running,frameCount:4}:image),/推进|冻结|画面/)
  await assert.rejects(check('capture',async name=>name==='editor status'?{...running,frameCount:1.5}:image),/帧|画面/)
})

test('capture retries smaller resolutions, rejects oversized files and interruption before attaching',async()=>{
  for(const condition of ['recover','oversize','interrupted']){
    let frame=0
    const sizes=[]
    const result=check('capture',async (key,args)=>{
      if(key==='editor status')return {...running,frameCount:condition==='interrupted'&&sizes.length?undefined:++frame}
      sizes.push(args.at(-1))
      return sizes.length===1||condition==='oversize'?{...image,base64:'a'.repeat(236000)}:image
    })
    if(condition==='oversize')await assert.rejects(result,/170 KiB/)
    else if(condition==='interrupted')await assert.rejects(result,/播放|运行帧/)
    else assert.equal((await result).proof.width,1)
    assert.deepEqual(sizes,condition==='oversize'?['768','512','320','224']:['768','512'])
  }
})

const stats={total:2,passed:1,failed:1,skipped:0,inconclusive:0,selected:2}
const testId='89b188cd1234'
function tests(response,catalog){
  let started=false
  return async (name,args)=>{
    if(name==='editor status')return ready
    if(name==='test list'&&catalog)return catalog
    if(name==='test run'){started=true;assert.ok(args.includes('--async-tests'));return {operation:{id:testId}}}
    if(name==='test status'){
      if(!started)return {status:'no_tests'}
      assert.ok(args.includes(testId))
      return {status:'completed',summary:stats,id:testId,results:[{fullName:'Case <1>',status:'Failed',message:'bad & test'}],...response}
    }
    assert.fail(name)
  }
}
const focus={mode:'playmode',filter:'Tea.Entry',assembly:'Tea.Tests',fullName:'Tea.Entry.DoubleClick(2)',testPath:'Assets/Tests/Entry.cs',line:7,expected:'1'}
const inventory=[{FullName:focus.fullName,Mode:'PlayMode',Assembly:'Tea.Tests'}]
const failure={fullName:focus.fullName,status:'Failed',message:'  one-action-per-frame\r\n  Expected: 1\r\n  But was:  2\r\n',
  stackTrace:'at Tea.Entry.DoubleClick (System.Int32 touches) [0x00001] in '+path+'/Assets/Tests/Entry.cs:7\r\n'}
const focused=(response,catalog=inventory)=>check('playmode',tests(response,catalog),{filter:'Tea.Entry',target:focus})
test('a correction target cannot change the requested scope or supply its own proof',async()=>{
  for(const patch of [{assembly:''},{fullName:' '},{line:0},{expected:'1\n2'},{status:'Passed'},{testHash:'x'},
    {filter:'Other'},{fullName:'NotInScope.Test(2)'},{mode:'editmode'},
    {testPath:'Assets/../Entry.cs'},{testPath:'Packages/Test.cs'},{testPath:'Assets/X.txt'}]){
    await assert.rejects(check('playmode',()=>assert.fail('should not run'),{filter:focus.filter,target:{...focus,...patch}}),/目标|路径|用例/)
  }
})

test('a target beyond the six XML failures retains its assertion evidence but never its raw stack',async()=>{
  const others=Array.from({length:6},(_,i)=>({fullName:'Tea.Entry.Other'+i,status:'Failed',message:'other'}))
  const result=await focused({summary:{...stats,selected:7,total:7,passed:0,failed:7},results:[...others,failure]})
  const {proof,attachment}=result
  assert.equal(proof.caseResult?.assertionMatched,true)
  assert.equal(proof.caseResult.status,'Failed')
  assert.equal(proof.failures.length,6)
  assert.doesNotMatch(parseAttachment(attachment).bytes.toString(),/DoubleClick/)
  assert.doesNotMatch(JSON.stringify(proof),/stackTrace|0x00001|one-action-per-frame/)
})

test('an ambiguous catalog, missing detail or truncated result cannot identify the original test',async()=>{
  const pass={fullName:'Tea.Entry.Other',status:'Passed'},results=[pass,failure]
  for(const [run,catalog] of [
    [{results},[]], [{results},[...inventory,...inventory]], [{results},[{...inventory[0],Assembly:'Other'}]],
    [{results},[{...inventory[0],Mode:'EditMode'}]], [{results:[pass]}], [{results,truncated:true}],
    [{results:[{...pass,fullName:focus.fullName},failure]}],
    [{results:[pass,{...failure,assembly:'Other'}]}],
    [{results:[pass,{...failure,status:'Skipped'}]}]
  ]){
    const {proof}=await focused(run,catalog)
    assert.ok(proof.caseGap)
    assert.equal(proof.caseResult,undefined)
  }
})

test('only the requested NUnit assertion at the recorded source line can reproduce a failure',async()=>{
  const pass={fullName:'Tea.Entry.Other',status:'Passed'}
  for(const patch of [
    {message:'System.Exception: Expected: 1'}, {message:'System.Exception: '+failure.message},
    {message:failure.message.replace('Expected: 1','Expected: 10')},
    {message:failure.message+'... (truncated)'}, {stackTrace:null},
    {stackTrace:failure.stackTrace.replace(':7',':70')}, {stackTrace:failure.stackTrace.replace('Entry.cs','Other.cs')},
    {stackTrace:failure.stackTrace.replace('DoubleClick','SetUp')}, {stackTrace:failure.stackTrace.replace(path,path+'-other')}
  ]){
    const {proof}=await focused({results:[pass,{...failure,...patch}]})
    assert.equal(proof.caseResult?.assertionMatched,false)
  }
})

test('a simulated case or substituted test inventory cannot silently keep the original identity',async()=>{
  const results=[{fullName:'Tea.Entry.DoubleClick(1)',status:'Passed'},failure]
  const forged=await focused({results:[results[0],{...failure,simulated:true}]})
  assert.equal(forged.proof.caseResult,undefined)
  assert.ok(forged.proof.caseGap)
  let first=true
  const reply=tests({results},inventory)
  const changed=await check('playmode',(name,args)=>{
    if(name==='test list'){
      if(!first)return [{...inventory[0],Assembly:'Different'}]
      first=false
    }
    return reply(name,args)
  },{filter:focus.filter,target:focus})
  assert.equal(changed.proof.caseResult,undefined)
  assert.ok(changed.proof.caseGap)
})
test('EditMode and PlayMode bind the test run ID and keep real failures, skipping no tests silently',async()=>{
  for(const mode of ['editmode','playmode']){
    const result=await check(mode,tests({}))
    const report=parseAttachment(result.attachment)
    assert.equal(report.meta.summary.passedAll,false)
    assert.equal(report.meta.summary.failed,1)
    assert.match(report.bytes.toString(),/bad &amp; test/)
    assert.equal(result.proof.runId,testId)
  }
  for(const bad of [{id:'wrong'},{summary:{...stats,total:0}},{status:'superseded'},{summary:{...stats,failed:-1}},{summary:{...stats,selected:3}}])
    await assert.rejects(check('editmode',tests(bad)))
  await assert.rejects(check('editmode',tests({status:'running'})),/超时/)
  await assert.rejects(check('playmode',tests({summary:{total:0,passed:0,failed:0,skipped:0,inconclusive:0}})),/没有匹配/)
  const signal=AbortSignal.abort(Error('撤销验证'))
  await assert.rejects(check('editmode',tests({}),{signal}),/撤销/)
})

const poll=async(w,id,jobId)=>{
  for(let i=0;i<50;i++){
    const r=await w.send('editor.result',{path:w.a,id,jobId})
    if(r.status!=='running')return r
    await tick()
  }
  assert.fail('editor job stayed running')
}
test('only an explicit, current verification can attach proof; a stale edit, cancellation, or project switch is safe',async t=>{
  let finish
  const verifyEditor=({mode,signal})=>new Promise((resolve,reject)=>{
    finish=()=>resolve({proof:{mode,version:'6000.3.27f1',frame:42,at:Date.now()},attachment:{kind:'image',base64:png}})
    signal.addEventListener('abort',()=>reject(Error('已停止等待')),{once:true})
  })
  const w=workspace(t,{verifyEditor})
  await w.open(w.a)
  const {id}=await w.run({}),args={id,path:w.a},get=()=>w.send('acceptance.get',args)
  const input={...args,mode:'capture',version:(await get()).version,confirmed:true}
  await assert.rejects(w.send('editor.verify',{...input,confirmed:false}))
  await assert.rejects(w.send('editor.verify',{...input,mode:'shell'}))
  const start=()=>w.send('editor.verify',input)
  const first=await start()
  await assert.rejects(start(),/正在|进行/)
  await w.send('editor.cancel',{...args,jobId:first.jobId})
  assert.equal((await poll(w,id,first.jobId)).status,'cancelled')
  assert.equal((await get()).files.length,0)
  const switching=await start()
  await w.open(w.b)
  finish();await tick()
  await assert.rejects(w.send('editor.result',{...args,jobId:switching.jobId}))
  await w.open(w.a)
  assert.equal((await get()).files.length,0)
  const ok=await start()
  finish()
  assert.equal((await poll(w,id,ok.jobId)).status,'done')
  const record=await get()
  assert.equal(record.files.length,1)
  assert.equal(record.files[0].editor.frame,42)
  assert.equal(record.verdict,'pending')
  await assert.rejects(start(),/版本|记录/)
  w.restart()
  assert.equal((await get()).files[0].editor.version,'6000.3.27f1')
})

test('independent runs with the same counts preserve their identity and filter in exported XML',async()=>{
  const run=await check('editmode',tests({}),{filter:'Crystal&A'})
  assert.equal(run.proof.filter,'Crystal&A')
  const xml=Buffer.from(run.attachment.base64,'base64').toString('utf8')
  assert.match(xml,/89b188cd1234/)
  assert.match(xml,/Crystal&amp;A/)
})

test('the status of a running editor job can be recovered after reopening the same acceptance',async t=>{
  let finish
  const w=workspace(t,{verifyEditor:()=>new Promise(resolve=>{
    finish=()=>resolve({proof:{mode:'capture',version:'6000.3.27f1',frame:42,at:Date.now()},attachment:{kind:'image',base64:png}})
  })})
  await w.open(w.a)
  const task=await w.run({}),other=await w.run({role:'code'})
  const p={path:w.a,id:task.id}
  const job=await w.send('editor.verify',{...p,mode:'capture',version:0,confirmed:true})
  const record=await w.send('acceptance.get',p)
  assert.equal((await w.send('acceptance.get',{...p,id:other.id})).editorJob,undefined)
  finish()
  assert.equal((await poll(w,task.id,job.jobId)).status,'done')
  assert.equal(record.editorJob?.jobId,job.jobId)
  assert.equal(record.editorJob?.mode,'capture')
  assert.equal((await w.send('acceptance.get',p)).editorJob,undefined)
})

test('the read-only correction check reloads both trusted reviews and never changes manual acceptance',async t=>{
  let fixed=false
  const w=workspace(t,{
    run:async()=>{
      writeFileSync(join(w.a,'Assets/Gate.cs'),fixed?'return 1;':'return touches;')
      return {result:'修改计数实现',files:['Assets/Gate.cs']}
    },
    verifyEditor:async request=>{
      const id=fixed?'after-0002':'before-0001'
      return verifyEditor(request,{
        identify:async()=>({pid:1,version:ready.unityVersion}),wait:async()=>{},
        call:async(_,group,verb,args)=>{
          if(group==='editor')return {...ready,projectPath:w.a}
          if(verb==='list')return inventory
          if(verb==='run')return {operation:{id}}
          if(!args.length)return {status:'no_tests'}
          return {id,status:'completed',summary:fixed?{...stats,passed:2,failed:0}:stats,
            results:[{fullName:'Tea.Entry.DoubleClick(1)',status:'Passed'},fixed?{fullName:focus.fullName,status:'Passed'}:
              {...failure,stackTrace:failure.stackTrace.replace(path,w.a)}]}
        }
      })
    }
  })
  mkdirSync(join(w.a,'Assets/Tests'))
  const script=join(w.a,focus.testPath)
  writeFileSync(script,'Assert.AreEqual(1,Gate.Count(touches));')
  writeFileSync(join(w.a,'Assets/Gate.cs'),'return 0;')
  writeFileSync(join(w.a,'Assets/Gate.cs.meta'),'guid: gate')
  await w.open(w.a)
  const send=(action,p)=>w.send(action,{path:w.a,...p})
  const role='code',config=(await send('agents',{scope:'project'})).profiles.code
  await send('agent.save',{scope:'project',role,revision:config.revision,config:{...config,access:'write'}})
  const state=await send('state'),scope={mode:focus.mode,filter:focus.filter}
  const goal={kind:'implementation',criteria:['同帧只触发一次'],targets:[{role,action:'modify',path:'Assets/Gate.cs'}],tests:[scope]}
  const verify=async()=>{
    const {id}=await w.run({role,writable:true,prompt:'修改 Assets/Gate.cs 的点击计数实现',goal,branch:state.project.git.branch})
    const {jobId}=await send('editor.verify',{id,version:0,confirmed:true,...scope,target:focus})
    const job=await poll(w,id,jobId)
    assert.equal(job.status,'done',job.error)
    return id
  }
  const check=p=>send('editor.correction',{target:focus,...p})
  const beforeId=await verify()
  assert.equal((await check({id:beforeId})).status,'reproduced')
  fixed=true
  const id=await verify()
  w.restart()
  const record=await send('acceptance.get',{id})
  assert.equal(record.verdict,'pending')
  assert.equal((await check({id,beforeId})).status,'verified')
  assert.equal((await check({id})).status,'not_reproduced')
  await assert.rejects(check({id,beforeId,required:[],after:{status:'verified'}}))
  assert.deepEqual(await send('acceptance.get',{id}),record)
  const unchanged=await verify()
  assert.equal((await send('acceptance.get',{id:unchanged})).assessment.changes.length,0)
  assert.equal((await check({id:unchanged,beforeId})).status,'unverified')
  writeFileSync(script,'Assert.Pass();')
  assert.equal((await check({id,beforeId})).status,'unverified')
  assert.equal((await send('acceptance.get',{id})).assessment.tests.status,'passed')
})

test('approved retests pin the editor, check the live catalog and record the run id before polling',async()=>{
  const binding={pid:48,version:ready.unityVersion,cases:[{assembly:'Tea.Tests',fullName:focus.fullName}]}
  const events=[]
  const execute=(patch={},list=inventory)=>{
    const call=tests({results:[failure],summary:{total:1,passed:0,failed:1,skipped:0,inconclusive:0}},list)
    return check('playmode',async(name,args)=>{
      events.push(name)
      return call(name,args)
    },{binding,beforeRun:()=>events.push('guard'),onStarted:id=>events.push('started '+id),...patch})
  }
  for(const patch of [{pid:99},{version:'6000.3.1f1'}]){
    await assert.rejects(execute({binding:{...binding,...patch}}),/编辑器|版本/)
    assert.ok(!events.includes('test run'))
  }
  await assert.rejects(execute({},[{...inventory[0],FullName:'Tea.Entry.Other'}]),/用例|范围/)
  await assert.rejects(execute({beforeRun(){throw Error('approval changed')}}),/approval changed/)
  assert.ok(!events.includes('test run'))
  await execute()
  const start=events.indexOf('test run')
  assert.deepEqual(events.slice(start-1,start+3),['guard','test run','started '+testId,'test status'])
})

test('bound retests reject unknown editor state, replaced cases and passing totals below the authorized catalog',async()=>{
  const binding={pid:48,version:ready.unityVersion,cases:[{assembly:'Tea.Tests',fullName:focus.fullName}]}
  const summary={total:1,passed:1,failed:0,skipped:0,inconclusive:0}
  const item={fullName:focus.fullName,status:'Passed'}
  for(const override of [{fullName:'Tea.Entry.Different'},{simulated:true},{assembly:'Wrong.Tests'}]){
    await assert.rejects(check('playmode',tests({summary,results:[{...item,...override}]},inventory),{binding}),/用例|范围|清单/)
  }
  const second={...inventory[0],FullName:'Tea.Entry.DoubleClick(3)'}
  const both={...binding,cases:[...binding.cases,{assembly:second.Assembly,fullName:second.FullName}]}
  await assert.rejects(check('playmode',tests({summary,results:[item]},[...inventory,second]),{binding:both}),/用例|范围|清单/)
  const call=tests({summary,results:[item]},inventory)
  let launched=false
  await assert.rejects(check('playmode',async(name,args)=>{
    if(name==='editor status')return {...ready,sceneDirty:undefined}
    if(name==='test run')launched=true
    return call(name,args)
  },{binding}),/编辑器/)
  assert.equal(launched,false)
})

test('a pending Unity run must be identified as finished before any test or capture, even if the latest result looks idle',async()=>{
  const requireIdle={pid:48,runId:'former-123'}
  for(const mode of ['capture','playCapture','editmode','playmode']){
    for(const previous of [{id:'former-123',status:'running'},{id:'wrong-123',status:'completed'},
      {id:'former-123',status:'superseded'},{status:'no_tests'}]){
      const calls=[]
      await assert.rejects(check(mode,async(name,args)=>{
        calls.push([name,...args])
        if(name==='editor status')return mode==='capture'?running:ready
        if(name==='test status')return args.length?previous:{id:'unrelated-456',status:'completed'}
        assert.fail('unexpected operation '+name)
      },{requireIdle}),/上一轮测试|正在执行/)
      assert.deepEqual(calls,[['editor status'],['test status'],['test status','--id','former-123']])
    }
  }
})

test('a dispatch without an acknowledgement cannot reuse the status before launch, and a replacement editor can recover',async()=>{
  const before={pid:48,previousId:'former-123'}
  for(const status of [{id:'former-123',status:'completed'},{status:'no_tests'}]){
    await assert.rejects(check('editmode',async name=>{
      if(name==='editor status')return ready
      if(name==='test status')return status
      assert.fail('unexpected operation '+name)
    },{requireIdle:before}),/上一轮测试/)
  }
  for(const requireIdle of [before,{pid:99,runId:'different-123'},{pid:48,runId:'latest-123'}]){
    const result=await check('editmode',async(name,args)=>{
      if(name==='editor status')return ready
      if(name==='test run')return {operation:{id:'new-789'}}
      if(name==='test status'&&!args.length)return {id:'latest-123',status:'cancelled'}
      assert.deepEqual(args,['--id','new-789'])
      return {id:'new-789',status:'completed',results:[],summary:{total:1,passed:1,failed:0,skipped:0,inconclusive:0}}
    },{requireIdle})
    assert.equal(result.proof.runId,'new-789')
  }
})

test('after a manual capture verifies the old run is finished it does not block again when Unity discards its ID',async t=>{
  const w=await retestFixture(t,{hold:[1]})
  const other=await w.run({role:'art',prompt:'另一份画面交付'})
  const {runId}=await w.approve(await w.preview())
  const stopped=await w.until(runId,r=>!!r.editorRunId)
  await w.cancel(runId)
  await tick()
  const call=w.editor.call
  let frames=0,retired=false,checks=0
  w.editor.call=async(hit,g,v,args,signal)=>{
    if(g==='editor'&&v==='status')return {...await call(hit,g,v,args,signal),playMode:'playing',status:'playing',frameCount:++frames}
    if(g==='capture')return {...image,base64:png}
    if(g==='test'&&v==='status'){
      if(!args.length)return {id:'other-id',status:'completed'}
      checks++
      return {id:stopped.editorRunId,status:retired?'superseded':'completed'}
    }
    return call(hit,g,v,args,signal)
  }
  const capture=async id=>{
    const {version}=await w.send('acceptance.get',{id})
    const {jobId}=await w.send('editor.verify',{id,confirmed:true,mode:'capture',version})
    await tick()
    const result=await w.send('editor.result',{id,jobId})
    assert.equal(result.status,'done',result.error)
  }
  await capture(w.id)
  assert.equal(checks,1)
  retired=true
  w.restart()
  await capture(other.id)
  assert.equal(checks,1)
  assert.equal(w.starts.length,1)
  assert.equal((await w.get()).correction.editorRunId,stopped.editorRunId)
})
