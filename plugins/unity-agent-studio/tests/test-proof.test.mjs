import test from 'node:test'
import assert from 'node:assert/strict'
import {setImmediate as tick} from 'node:timers/promises'
import {editorJobs} from '../lib/editor-jobs.mjs'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {parseAttachment} from '../lib/evidence.mjs'
import {assessTests} from '../lib/test-proof.mjs'

const path=process.cwd()
const runId='play-0001'
const mode='playmode',filter='Tea.Entry'
const stats={total:2,passed:2,failed:0,skipped:0,inconclusive:0}
const xml='<test-run result="Passed" total="2" passed="2" failed="0" skipped="0" inconclusive="0"/>'
const attachment=(body=xml)=>({kind:'nunit',base64:Buffer.from(body).toString('base64')})
const current='c'.repeat(64),old='d'.repeat(64)

function editorRun(patch,previous){
  return verifyEditor({mode,path,filter},{
    identify:async()=>({pid:15,version:'6000.3.27f1'}),
    call:async(_target,group,verb,args)=>{
      if(group==='editor')return {projectPath:path,unityVersion:'6000.3.27f1',role:'main',status:'ready',playMode:'stopped'}
      if(verb==='run')return {operation:{id:runId}}
      if(verb==='status')return args.length?{status:'completed',id:runId,summary:stats,...patch}:previous
      assert.fail(group+' '+verb)
    },wait:async()=>{}
  })
}

test('Unity cannot reuse an earlier operation or contradict the requested scope or result counters',async()=>{
  await assert.rejects(editorRun({}, {status:'completed',id:runId}),/编号/)
  for(const patch of [{mode:'editmode'},{filter:'Puzzle2048'},{results:[{fullName:'Tea.Entry',status:'Skipped'}]}])
    await assert.rejects(editorRun(patch),/模式|筛选|计数/)
})

test('a full set of passing cases in a different suite cannot confirm a literal name filter',async()=>{
  const cases=suite=>['Open','Close'].map(name=>({fullName:suite+'.'+name,status:'Passed'}))
  await assert.rejects(editorRun({results:cases('Puzzle2048')}),/筛选/)
  const result=await editorRun({mode:'PlayMode',results:cases('Tea.Entry')})
  assert.equal(result.proof.passed,true)
})

test('NUnit rejects a second run, a false selected count and incomplete XML',()=>{
  const open=xml.replace('/>','>')
  for(const data of [open+xml+'</test-run>',xml.replace('total=', 'selected="4" total='),open+'<test-case></test-run>',
    open+'<test-case result="Failed"/></test-run>',open+'<test-case result="Skipped"/></test-run>',
    open+'<test-case name="A" name="B"/></test-run>'])
    assert.throws(()=>parseAttachment(attachment(data)),/XML/)
  const report=open+'<test-suite><test-case result="Passed"><output><![CDATA[</test-run>]]></output></test-case></test-suite></test-run>'
  assert.equal(parseAttachment(attachment(report)).meta.summary.passedAll,true)
})

async function runJob(end,patch={},count=0,implementation=true){
  let attached,version=current
  const service=editorJobs({
    get:()=>({version:0,files:Array(count),assessment:implementation?{fingerprint:version}:undefined}),
    verify:async()=>{
      version=end
      return {attachment:attachment(),proof:{mode,filter,runId,at:Date.now(),version:'6000.3.27f1',...patch}}
    },
    attach:(_p,_file,proof)=>{attached=proof},
    checkPath:()=>{}
  })
  const input={id:'worker',mode,path,version:0,confirmed:true,filter}
  const {jobId}=service.dispatch('editor.verify',input)
  await tick()
  return {...service.dispatch('editor.result',{...input,jobId}),attached}
}
test('only a stable run can attach proof for this project, task, version and filter',async()=>{
  for(const res of [await runJob(old),await runJob(current,{mode:'editmode'}),await runJob(current,{filter:'Other'}),
    await runJob(current,{at:1}),await runJob(current,{simulated:true}),await runJob(current,{passed:false})]){
    assert.equal(res.status,'failed')
    assert.equal(res.attached,undefined)
  }
  const {attached}=await runJob(current)
  assert.equal(attached.fingerprint,current)
  assert.equal(attached.project,path)
  assert.equal(attached.taskId,'worker')
  assert.equal(attached.filter,filter)
})

test('a development review can retain ten required tests while keeping the old attachment cap elsewhere',async()=>{
  assert.equal((await runJob(current,{},9)).status,'done')
  await assert.rejects(runJob(current,{},15),/附件已满/)
  await assert.rejects(runJob(current,{},5,false),/附件已满/)
})

const required=[{mode,filter},{mode:'editmode',filter:''}]
const attempt=(patch={},summary={})=>({
  ...parseAttachment(attachment()).meta,taskId:'worker',at:20,
  editor:{source:'unity',mode,filter,runId,version:'6000.3.27f1',at:20,project:path,taskId:'worker',fingerprint:current,...patch},
  summary:{...stats,passedAll:true,...summary}
})
const edit=attempt({mode:'editmode',filter:'',runId:'edit-0001'})
const input={project:path,taskIds:['worker','lead'],fingerprint:current,required}

test('a plan, screenshot, zero cases, unrelated run or imported XML cannot replace a required editor run',()=>{
  const check=(...files)=>assessTests({...input,files})
  assert.equal(assessTests({...input,required:[],files:[edit]}).status,'pending')
  assert.match(check().gaps.join(' '),/PlayMode/)
  for(const f of [{kind:'image'},attempt({taskId:'other'}),attempt({project:path+'/other'}),attempt({filter:'Tea.Entry.Other'}),
    attempt({source:'simulated'}),attempt({simulated:true}),attempt({fingerprint:old}),attempt({runId:''}),{...attempt(),invalid:true},
    attempt({},{total:0,passed:0}),parseAttachment(attachment()).meta]){
    const result=check(edit,f)
    assert.equal(result.status,'pending')
    assert.match(result.gaps.join(' '),/PlayMode/)
    assert.equal(result.total,2)
  }
  assert.equal(check(edit,attempt()).status,'passed')
  assert.equal(check(edit,attempt()).total,4)
})

test('a removed failure still blocks earlier successes until a new passing run covers the same version and scope',()=>{
  const failed={...attempt({at:30,runId:'play-0002'},{passed:1,failed:1,passedAll:false}),detached:true}
  const check=(...files)=>assessTests({...input,files:[edit,attempt(),failed,...files]})
  assert.equal(check().status,'failed')
  assert.equal(check(attempt({at:32,fingerprint:old,runId:'play-0003'})).status,'failed')
  assert.equal(check(attempt({at:32,filter:'Tea.Other',runId:'play-0004'})).status,'failed')
  assert.equal(check(attempt({at:32,runId:'play-0002'})).status,'failed')
  for(const outcome of ['skipped','inconclusive']){
    const incomplete=attempt({at:40,runId:'play-0005'},{passed:1,[outcome]:1,passedAll:false})
    assert.equal(assessTests({...input,files:[edit,incomplete]}).status,'pending')
    assert.notEqual(check(incomplete).status,'passed')
  }
  const complete=check(attempt({at:45,runId:'play-0006'}))
  assert.equal(complete.status,'passed')
  assert.equal(complete.total,4)
  assert.equal(complete.runs.length,4)
})

test('an unbound failure requires fresh tests for all agreed scopes, even when the XML was removed',()=>{
  const manual={...attempt({},{passed:1,failed:1,passedAll:false}),editor:undefined,at:35,detached:true}
  const check=(...files)=>assessTests({...input,files:[edit,attempt(),manual,...files]})
  assert.equal(check().status,'failed')
  const fresh=attempt({runId:'play-0002',at:40})
  assert.equal(check(fresh).status,'failed')
  assert.equal(check(fresh,attempt({runId:'edit-0002',at:45,...required[1]})).status,'passed')
})

test('a known failure in an additional scope or a corrupted report cannot be hidden behind an earlier required pass',()=>{
  const check=(...files)=>assessTests({...input,files:[edit,attempt(),...files]})
  const extra={filter:'Tea.Smoke',runId:'play-0002',at:30}
  const failed=attempt(extra,{failed:1,passed:1,passedAll:false})
  assert.equal(check(failed).status,'failed')
  assert.equal(check(failed,attempt({...extra,runId:'play-0003',at:45})).status,'passed')
  const corrupt={...attempt({runId:'play-0004',at:60}),invalid:true}
  assert.equal(check(corrupt).status,'pending')
})
