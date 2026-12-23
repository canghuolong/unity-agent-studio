import {test} from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {parseAttachment} from '../lib/evidence.mjs'
import {workspace} from './workspace.mjs'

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
function tests(response){
  let started=false
  return async (name,args)=>{
    if(name==='editor status')return ready
    if(name==='test run'){started=true;assert.ok(args.includes('--async-tests'));return {operation:{id:testId}}}
    if(name==='test status'){
      if(!started)return {status:'no_tests'}
      assert.ok(args.includes(testId))
      return {status:'completed',summary:stats,id:testId,results:[{fullName:'Case <1>',status:'Failed',message:'bad & test'}],...response}
    }
    assert.fail(name)
  }
}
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
