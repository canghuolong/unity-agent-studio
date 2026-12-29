import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempDisposableSync,realpathSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {editorJobs} from '../lib/editor-jobs.mjs'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {digest,parseAttachment} from '../lib/evidence.mjs'
import {assessTests} from '../lib/test-proof.mjs'
import {assessCorrectionProof} from '../lib/quality-proof.mjs'

const path=process.cwd()
const runId='play-0001'
const mode='playmode',filter='Tea.Entry'
const stats={total:2,passed:2,failed:0,skipped:0,inconclusive:0}
const xml='<test-run result="Passed" total="2" passed="2" failed="0" skipped="0" inconclusive="0"/>'
const attachment=(body=xml)=>({kind:'nunit',base64:Buffer.from(body).toString('base64')})
const current='c'.repeat(64),old='d'.repeat(64)

const target={mode,filter,assembly:'Tea.Tests',fullName:'Tea.Entry.DoubleClick(2)',testPath:'Assets/Tests/Entry.cs',line:7,expected:'1'}
const list=[1,2].map(n=>({FullName:'Tea.Entry.DoubleClick('+n+')',Mode:'PlayMode',Assembly:'Tea.Tests'}))
function editorRun(patch,previous,options={}){
  const id=options.id||runId
  return verifyEditor({mode,path,filter,target:options.target},{
    identify:async()=>({pid:15,version:'6000.3.27f1'}),
    call:async(_target,group,verb,args)=>{
      if(group==='editor')return {projectPath:path,unityVersion:'6000.3.27f1',role:'main',status:'ready',playMode:'stopped'}
      if(verb==='list')return options.list||list
      if(verb==='run')return {operation:{id}}
      if(verb==='status')return args.length?{status:'completed',id,summary:stats,...patch}:previous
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

const passedCases=(...names)=>names.map(fullName=>({fullName,status:'Passed'}))
test('identical pass counts cannot stand in for a specific case, even inside the requested suite',async()=>{
  const cases=[
    [passedCases('Tea.Entry.DoubleClick(1)','Tea.Entry.DoubleClick(2)'),true],
    [passedCases('Tea.Entry.Open','Tea.Entry.Close'),false],
    [[],false],
    [passedCases('Tea.Entry.DoubleClick(1)','Tea.Entry.DoubleClick(3)'),false]
  ]
  for(const [results,matched] of cases){
    const {attachment,proof}=await editorRun({results},undefined,{target})
    const {bytes,meta}=parseAttachment(attachment)
    const file={...meta,editor:{...proof,source:'unity',project:path,taskId:'worker',fingerprint:current,testHash}}
    assert.equal(assessTests({...input,required:[{mode,filter}],files:[file]}).status,'passed')
    const correction=assess({after:{...after,files:[edit,file]}})
    assert.equal(correction.status,matched?'verified':'unverified')
    assert.doesNotMatch(bytes.toString(),/<test-case/)
    if(matched){
      assert.equal(proof.caseResult?.status,'Passed')
      assert.equal(proof.caseResult.fullName,'Tea.Entry.DoubleClick(2)')
      assert.equal(proof.caseResult.assembly,'Tea.Tests')
    }else{
      assert.equal(proof.caseResult,undefined)
      assert.ok(proof.caseGap)
    }
  }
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

test('the confirmed job hashes the actual test before and after execution and rejects in-flight edits',async()=>{
  using dir=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'proof-'))
  const file=join(dir.path,target.testPath),source='Assert.AreEqual(1, Gate.Count(touches));'
  mkdirSync(join(dir.path,'Assets/Tests'),{recursive:true})
  const input={id:'worker',mode,path:dir.path,version:0,confirmed:true,filter,target}
  let edit=false,attached,version=current
  const service=editorJobs({
    checkPath:()=>{},get:()=>({files:[],version:0,assessment:{fingerprint:version}}),
    verify:async ({target})=>{
      const res=await editorRun({results:passedCases(...list.map(r=>r.FullName))},undefined,{target})
      if(edit)writeFileSync(file,'Assert.Pass();')
      return res
    },
    attach:(_p,_file,proof)=>{attached=proof}
  })
  const start=(p=input)=>service.dispatch('editor.verify',p)
  const finish=async({jobId})=>{await tick();return service.dispatch('editor.result',{...input,jobId})}
  assert.throws(()=>start(),/测试文件/)
  writeFileSync(file,source)
  assert.throws(()=>start({...input,target:{...target,testPath:'Assets/../Tests/Entry.cs'}}),/路径|用例/)
  assert.throws(()=>start({...input,target:{...target,testHash:current}}),/目标|用例/)
  version=''
  assert.throws(()=>start(),/版本/)
  version=current
  const result=await finish(start())
  assert.equal(result.status,'done',result.error)
  assert.equal(attached.testHash,digest(source))
  assert.equal(attached.caseResult.fullName,target.fullName)
  assert.equal(attached.fingerprint,current)
  attached=null
  edit=true
  const changed=await finish(start())
  assert.equal(changed.status,'failed')
  assert.match(changed.error,/测试文件/)
  assert.equal(attached,null)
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

const testHash='e'.repeat(64)
const original=attempt({runId:'play-before',at:10,fingerprint:old,reported:2,passed:false,testHash,
  caseResult:{...target,status:'Failed',assertionMatched:true}},{failed:1,passed:1,passedAll:false})
const rerun=attempt({runId:'play-after',at:30,reported:2,passed:true,testHash,
  caseResult:{...target,status:'Passed',assertionMatched:false}})
const before={project:path,taskIds:['worker'],fingerprint:old,files:[original]}
const after={project:path,taskIds:['worker','lead'],fingerprint:current,files:[rerun,edit]}
const assess=(patch={})=>assessCorrectionProof({target,before,after,required,...patch})
const withEditor=(file,patch)=>({...file,editor:{...file.editor,...patch}})

test('a reproduced NUnit assertion and its later green run have separate verdicts from scope acceptance',()=>{
  assert.equal(assess({after:undefined})?.status,'reproduced')
  assert.equal(assess({before:after,after:undefined}).status,'not_reproduced')
  const result=assess()
  assert.equal(result.status,'verified')
  assert.deepEqual(result.caseRef,{assembly:'Tea.Tests',fullName:'Tea.Entry.DoubleClick(2)'})
  assert.deepEqual(result.reasons,[])
  for(const status of ['Skipped','Inconclusive']){
    const file=attempt({reported:2,passed:false,testHash,caseResult:{...target,status}},
      {passed:1,[status.toLowerCase()]:1,passedAll:false})
    assert.equal(assess({after:{...after,files:[file,edit]}}).status,'unverified')
  }
})

test('original pass, unrelated failure, missing details, or a changed test cannot become a verified correction',()=>{
  const gap=patch=>{
    const result=assess(patch)
    assert.equal(result?.status,'unverified')
    assert.ok(result.reasons.length)
  }
  for(const file of [withEditor(original,{caseResult:{...original.editor.caseResult,assertionMatched:false}}),
    {...original,detached:true}, {...original,invalid:true}, {...original,editor:undefined},
    withEditor(original,{caseResult:undefined}),withEditor(original,{testHash:''})]){
    gap({before:{...before,files:[file]}})
  }
  for(const patch of [{assembly:'Other'},{fullName:'Tea.Entry.DoubleClick(3)'},{line:8},
    {expected:'2'},{testPath:'Assets/Tests/Weaker.cs'},{mode:'editmode'},{filter:'Tea'}]){
    gap({after:{...after,files:[edit,withEditor(rerun,{caseResult:{...rerun.editor.caseResult,...patch}})]}})
  }
  for(const patch of [{caseResult:undefined},{caseGap:'截断'},{reported:1},{testHash:'a'.repeat(64)},
    {runId:'play-before'},{at:10},{at:9},{simulated:true},{source:'agent'},{taskId:'foreign'},{project:path+'/other'},
    {fingerprint:old},{mode:'editmode'},{version:'6000.3.24f1'},{filter:'Tea'}]){
    gap({after:{...after,files:[edit,withEditor(rerun,patch)]}})
  }
  gap({after:{...after,files:[edit,parseAttachment(attachment()).meta]}})
  gap({before:undefined})
  gap({after:{...after,files:[rerun]}})
  gap({after:{...after,files:[edit,rerun,attempt({at:40,runId:'summary-only'})]}})
  gap({after:{...after,fingerprint:old,files:[withEditor(rerun,{fingerprint:old}),withEditor(edit,{fingerprint:old})]}})
})

test('a failing retest or another required regression blocks verification, and an imported XML cannot clear it',()=>{
  const failed=withEditor(original,{at:35,runId:'play-0002',fingerprint:current})
  const regression=attempt({mode:'editmode',filter:'',at:40,runId:'edit-0002'},{failed:1,passed:1,passedAll:false})
  for(const file of [failed,regression]){
    const result=assess({after:{...after,files:[rerun,edit,file,parseAttachment(attachment()).meta]}})
    assert.equal(result?.status,'failed')
    assert.ok(result.reasons.length)
  }
})

test('every required retest must be independent, newer than the reproduction and from the same Unity version',()=>{
  for(const patch of [{runId:'play-before'},{at:9},{version:'2021.3.58f1'},{version:'6000.3.24f1'}]){
    const result=assess({after:{...after,files:[rerun,withEditor(edit,patch)]}})
    assert.equal(result.status,'unverified',JSON.stringify(patch))
  }
  for(const extra of [withEditor(rerun,{at:31}),withEditor(edit,{at:32})]){
    assert.equal(assess({after:{...after,files:[...after.files,extra]}}).status,'unverified')
  }
})

test('a known failure outside the planned scope also needs a fresh result on the repaired version',()=>{
  const extra={mode:'playmode',filter:'Tea.Smoke'}
  const failure=attempt({...extra,runId:'old-extra',fingerprint:old,at:8},{failed:1,passed:1,passedAll:false})
  const previous={...before,files:[failure,original]}
  assert.equal(assess({before:previous}).status,'unverified')
  const fresh=attempt({...extra,runId:'new-extra',at:40})
  assert.equal(assess({before:previous,after:{...after,files:[...after.files,fresh]}}).status,'verified')
})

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
