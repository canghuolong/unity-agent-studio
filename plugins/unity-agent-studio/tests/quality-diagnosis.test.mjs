import test from 'node:test'
import assert from 'node:assert/strict'
import {symlinkSync,readdirSync,readFileSync,statSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {join,dirname} from 'node:path'
import {inspectEditorTests} from '../lib/editor-verification.mjs'
import {preflightQuality} from '../lib/quality-preflight.mjs'
import {summarizeDispatch} from '../lib/dispatch.mjs'
import {put,configure,project,inspect,pipeline,scenario,version,mode,scope,script,definition,testAssembly} from './quality-fixture.mjs'
import {criterion,symptom,caseGoal,target,testPath,nunit,recorded} from './quality-fixture.mjs'

const scan=(path,other={})=>preflightQuality({path,script,tests:[scope]}, {inspect,editor:pipeline(path),...other})

test('preflight pins the main editor, lists tests once per mode, and never starts or stops anything',async()=>{
  const path=process.cwd(),service=pipeline(path)
  const result=await inspectEditorTests({path,version,modes:[mode,mode]},service)
  assert.deepEqual(result?.cases,[{mode,assembly:'Tea.Tests',fullName:'Tea.Entry.DoubleClick(2)'}])
  assert.equal(service.calls.filter(c=>c==='test list').length,1)
  assert.ok(service.calls.every(c=>['test list','editor status','test status'].includes(c)))
})

test('wrong or busy sessions stop before enumerating, including a pre-existing asynchronous run',async()=>{
  const path=process.cwd()
  for(const [patch,code] of [
    [{state:{projectPath:path+'X'}},'editor_mismatch'],[{state:{unityVersion:'6000.0.1f1'}},'editor_mismatch'],
    [{state:{role:'clone'}},'editor_mismatch'],[{state:{compiling:true}},'compiling'],
    [{state:{domainReloadInProgress:true}},'reloading'],[{state:{sceneDirty:true}},'unsaved_scene'],
    [{state:{playMode:'playing'}},'playing'],[{state:{playMode:'paused'}},'paused'],
    [{status:'running'},'tests_running'],[{status:'pending'},'tests_running'],[{status:'unknown'},'test_status_unknown']
  ]){
    const service=pipeline(path,patch)
    const result=await inspectEditorTests({path,version,modes:[mode]},service)
    assert.equal(result?.issue?.code,code)
    assert.ok(service.calls.every(c=>c==='editor status'||c==='test status'))
  }
})

test('a resolved test framework, legacy and explicit NUnit references and asmdef GUIDs are recognized',async t=>{
  const path=project(t)
  for(const asmdef of [testAssembly,{name:'Tea.Tests',references:['Tea.Gameplay','UnityEngine.TestRunner'],
    overrideReferences:true,precompiledReferences:['nunit.framework.dll'],defineConstraints:['UNITY_INCLUDE_TESTS']}]){
    put(path,definition,asmdef)
    const result=await scan(path)
    assert.equal(result?.framework,'1.6.0')
    assert.equal(result.pipeline,'1.2.0')
    assert.deepEqual(result.issues,[])
    assert.deepEqual(result.assemblies.map(x=>x.path),[definition])
    assert.equal(result.cases[0].assembly,'Tea.Tests')
  }
})

test('real missing dependencies and references list actionable files, not guesses from zero matches',async t=>{
  const path=project(t),editor=pipeline(path,{list:[]})
  assert.deepEqual((await scan(path,{editor}))?.issues,[])
  put(path,definition,{name:'Tea.Tests',references:['UnityEngine.TestRunner']})
  const broken=await scan(path,{editor})
  for(const code of ['nunit_missing','code_reference_missing']){
    const item=broken.issues.find(i=>i.code===code)
    assert.equal(item.kind,'missing')
    assert.equal(item.path,definition)
    assert.ok(item.impact&&item.recheck)
  }
  put(path,definition,{...testAssembly,includePlatforms:['Editor']})
  assert.ok((await scan(path,{editor})).issues.some(x=>x.code==='assembly_missing'&&x.kind==='missing'))
  put(path,'Packages/manifest.json',{dependencies:{}})
  put(path,'Packages/packages-lock.json',{dependencies:{}})
  const missing=await scan(path,{editor})
  assert.ok(missing.issues.some(x=>x.code==='framework_missing'&&x.path==='Packages/manifest.json'))
  assert.ok(missing.issues.some(x=>x.code==='pipeline_missing'))
})

test('unresolved configuration, non-Unity 6, foreign projects and busy editors stay distinct from missing packages',async t=>{
  const path=project(t)
  put(path,'Packages/packages-lock.json','{')
  const unresolved=await scan(path)
  assert.ok(unresolved?.issues.some(x=>x.code==='framework_unknown'&&x.kind==='unverified'))
  assert.ok(!unresolved.issues.some(x=>x.kind==='missing'))
  configure(path)
  const editor=pipeline(path,{state:{compiling:true}})
  assert.ok((await scan(path,{editor})).issues.some(x=>x.kind==='busy'&&x.code==='compiling'))
  const unused=pipeline(path)
  for(const patch of [{path:path+'X'},{version:'2022.3.62f3'}]){
    const result=await scan(path,{inspect:async()=>({...await inspect(path),...patch}),editor:unused})
    assert.ok(result.issues.some(x=>x.kind==='unverified'))
    assert.equal(unused.calls.length,0)
  }
})

test('a linked assembly directory cannot make an external test assembly look usable',async t=>{
  const path=project(t)
  put(path,definition,'{')
  const other=join(dirname(path),'other')
  put(other,'Hidden.asmdef',testAssembly)
  symlinkSync(other,join(path,'Assets/Linked'),process.platform==='win32'?'junction':'dir')
  const result=await scan(path,{editor:pipeline(path,{list:[]})})
  assert.deepEqual(result?.assemblies,[])
  assert.ok(result.issues.some(x=>x.code==='assembly_unknown'&&x.kind==='unverified'))
  assert.ok(!JSON.stringify(result).includes(other))
})

test('a missing report alone preserves member decisions but never enables acceptance',async t=>{
  const {task,first}=await scenario(t)
  assert.deepEqual(task.dispatch.tasks.map(r=>r.decision),['pass','pass'])
  assert.equal(first.assessment.eligible,false)
  assert.equal(first.assessment.onlyTestGaps,true,JSON.stringify(first.assessment.gaps))
  const reviews=task.dispatch.tasks.map(({role,decision,evidence})=>({role,decision,evidence}))
  summarizeDispatch(task,JSON.stringify({summary:'核对',reviews}),first.assessment)
  assert.deepEqual(task.dispatch.tasks.map(r=>r.decision),['pass','pass'])
  task.dispatch.tasks[0].blocked=true
  task.dispatch.tasks[0].outcome='程序未能交付'
  summarizeDispatch(task,JSON.stringify({summary:'核对',reviews}),first.assessment)
  assert.deepEqual(task.dispatch.tasks.map(r=>r.decision),['insufficient','pass'])
})

function snapshot(root){
  return readdirSync(root,{recursive:true}).sort().map(name=>{
    const file=join(root,name),stat=statSync(file)
    return [name,stat.mtimeMs,stat.isFile()?readFileSync(file,'utf8'):'']
  })
}

test('correction.preview is a read-only, edition-bound plan even across repeat visits',async t=>{
  const w=await scenario(t)
  const files=snapshot(w.path),calls=w.calls.length
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'),{readOnly:true})
  const changes=()=>db.prepare('PRAGMA data_version').get().data_version
  const baseline=changes()
  const plan=await w.preview()
  assert.equal(plan.action,'retest')
  assert.ok(plan.planId&&plan.revision)
  assert.deepEqual(plan.scope.keep,['code','test'])
  assert.deepEqual(plan.scope.files,[])
  assert.equal(plan.scope.tests[0].matches,1)
  assert.equal(plan.scope.tests[0].status,'missing')
  assert.ok(plan.findings.some(x=>x.code==='report_missing'))
  assert.deepEqual(await w.preview(),plan)
  assert.deepEqual(await w.get(),w.first)
  assert.equal(changes(),baseline)
  assert.deepEqual(snapshot(w.path),files)
  assert.equal(w.calls.length,calls)
  assert.equal(w.verification.length,0)
  assert.ok(w.editor.calls.every(c=>['test list','editor status','test status'].includes(c)))
  for(const p of [{version:w.first.version+1},{path:w.b},{id:'wrong'},{action:'repair'},{approved:true},{target},{symptom:3},
    {caseGoal:{...caseGoal,path:'../Bad.cs'}},{caseGoal:{...caseGoal,fullName:'../../bad'}}])
    await assert.rejects(w.preview(p),/项目|版本|验收|诊断|用例/)
  assert.equal(w.calls.length,calls)
})

test('the same preview explains stale deliveries, subjective symptoms, an empty filter result and absent test infrastructure',async t=>{
  const w=await scenario(t)
  assert.equal((await w.preview({symptom:'点击时手感不太对'})).action,'manual')
  Object.assign(w.editor,pipeline(w.a,{list:[]}))
  const none=await w.preview({caseGoal,symptom})
  assert.equal(none.action,'check_scope')
  assert.ok(none.findings.some(x=>x.code==='no_matches'))
  assert.ok(!none.blockers.some(x=>x.code==='framework_missing'))
  put(w.path,'Packages/manifest.json',{dependencies:{}})
  put(w.path,'Packages/packages-lock.json',{dependencies:{}})
  const env=await w.preview()
  assert.equal(env.action,'blocked')
  assert.ok(env.blockers.some(x=>x.code==='framework_missing'&&x.path&&x.impact&&x.recheck))
  put(w.path,script,'class Changed {}')
  const stale=await w.preview()
  assert.equal(stale.action,'blocked')
  assert.ok(stale.blockers.some(x=>x.code==='delivery_stale'))
  assert.equal(stale.scope.files.length,0)
})

test('a proposed missing case requires a specific input, a named sibling, an original criterion and a free file pair',async t=>{
  const w=await scenario(t)
  const noInput=await w.preview({caseGoal})
  assert.equal(noInput.action,'manual')
  const p=await w.preview({caseGoal,symptom})
  assert.equal(p.action,'add_test')
  assert.equal(p.scope.target.expected,criterion)
  assert.equal(p.scope.target.fullName,caseGoal.fullName)
  assert.deepEqual(p.scope.files.map(f=>f.path),['Assets/Tests/EntryReopenTests.cs','Assets/Tests/EntryReopenTests.cs.meta',script])
  assert.equal((await w.preview({symptom,caseGoal:{...caseGoal,fullName:'Tea.Entry.DoubleClick'}})).action,'retest')
  assert.equal((await w.preview({symptom,caseGoal:{...caseGoal,fullName:'Other.Entry.Reopen'}})).action,'check_scope')
  await assert.rejects(w.preview({symptom,caseGoal:{...caseGoal,criterionIndex:7}}),/验收|用例/)
  put(w.a,p.scope.files[1].path,'guid: collision')
  const conflict=await w.preview({caseGoal,symptom})
  assert.equal(conflict.action,'blocked')
  assert.ok(conflict.blockers.some(x=>x.code==='path_occupied'))
  assert.deepEqual(conflict.scope.files,[])
})

test('revision and project are checked again after Unity discovery',async t=>{
  const w=await scenario(t)
  let resume,entered
  const gate=new Promise(r=>resume=r),started=new Promise(r=>entered=r)
  Object.assign(w.editor,pipeline(w.a,{list:async()=>{entered();await gate;return []}}))
  const result=w.preview()
  await Promise.race([started,result.then(()=>assert.fail('discovery was skipped'))])
  await w.open(w.b)
  await w.open(w.a)
  resume()
  await assert.rejects(result,/项目|刷新/)
})

test('only a current phase-one failure attributable to the approved script proposes a repair',async t=>{
  const w=await recorded(t)
  const plan=await w.preview()
  assert.equal(plan.action,'repair')
  assert.deepEqual(plan.scope.files,[{path:script,action:'modify'}])
  assert.deepEqual(plan.scope.keep,['test'])
  assert.equal(plan.scope.target.fullName,target.fullName)
  assert.ok(plan.hypotheses.length&&plan.questions.length)
  assert.equal((await w.preview({symptom:'可能是动画也可能是输入'})).action,'manual')
  put(w.a,testPath,'// changed test')
  const changed=await w.preview()
  assert.equal(changed.action,'manual')
  assert.ok(changed.findings.some(f=>f.code==='case_unverified'))
  assert.equal(changed.scope.files.length,0)
})

test('a stale Unity version, incomplete failure or indirect assertion never suggests touching code',async t=>{
  for(const options of [{focus:false},{proof:{version:'6000.3.20f1'}},{proof:{reported:0}},
    {implementation:'public partial class TeaGate {} public static class Other { public static int Count(int n) => n; }'},
    {implementation:'public partial class TeaGate { public static int Count(int n) => n; }'},
    {implementation:'class TeaGate { static int Count(int n) => n; static int Count(float n) => 0; }'},
    {source:'// header\n// setup\nAssert.AreEqual(1, Unrelated.Count(n));'},
    {proof:{caseResult:{...target,status:'Failed',assertionMatched:false}}},
    {editor:{list:[{FullName:target.fullName,Assembly:'Tea.Tests',Mode:'PlayMode'},
      {FullName:target.fullName,Assembly:'Other.Tests',Mode:'PlayMode'}]}}]){
    const w=await recorded(t,options)
    const p=await w.preview()
    assert.equal(p.action,options.proof?.version?'retest':'manual')
    assert.deepEqual(p.scope.files,[])
  }
})

test('passed scopes stay intact and unexpected failures expand the retest obligation',async t=>{
  const w=await recorded(t,{failed:false})
  assert.equal((await w.preview()).action,'review')
  const extra=await recorded(t,{filter:'DoubleClick'})
  const p=await extra.preview()
  assert.equal(p.action,'repair')
  assert.deepEqual(p.scope.tests.map(x=>[x.filter,x.required,x.status]),[['Tea.Entry',true,'missing'],['DoubleClick',false,'failed']])
})

test('an imported failure remains a request for live evidence, even when it names the right test',async t=>{
  const w=await scenario(t)
  const r=await w.send('acceptance.attach',{id:w.id,version:w.first.version,...nunit(true)})
  const plan=await w.preview({version:r.version})
  assert.equal(plan.action,'retest')
  assert.equal(plan.scope.tests[0].status,'imported')
  assert.deepEqual(plan.scope.files,[])
  assert.equal(w.verification.length,0)
  assert.equal(r.assessment.eligible,false)
})

test('invalid package maps and malformed editor lists are unverified, never zero matches',async t=>{
  const path=project(t)
  for(const value of ['not a map',[]]){
    put(path,'Packages/manifest.json',{dependencies:value})
    put(path,'Packages/packages-lock.json',{dependencies:{}})
    const r=await scan(path)
    assert.ok(r.issues.some(x=>x.kind==='unverified'&&x.path==='Packages/manifest.json'))
    assert.ok(!r.issues.some(x=>x.kind==='missing'))
  }
  configure(path)
  for(const patch of [{truncated:true},{simulated:true},{FullName:'  '},{Assembly:'A\nB'},{FullName:'x'.repeat(1025)}]){
    const row={FullName:target.fullName,Assembly:target.assembly,Mode:'PlayMode',...patch}
    const r=await scan(path,{editor:pipeline(path,{list:[row]})})
    assert.equal(r.discovered,false)
    assert.ok(r.issues.some(i=>i.code==='catalog_unknown'))
  }
  const noList=await scenario(t,{editor:{status:'pending'}})
  const plan=await noList.preview()
  assert.equal(plan.action,'blocked')
  assert.equal(plan.scope.tests[0].matches,null)
  assert.ok(!plan.findings.some(f=>f.code==='no_matches'))
})

test('the closest folder wins over long assembly file names, including assembly references',async t=>{
  const path=project(t)
  put(path,'Assets/LongerParentAssemblyThanGame.asmdef',{name:'Parent'})
  assert.equal((await scan(path)).issues.length,0)
  put(path,'Assets/Game/Sub/Bound.asmref',{reference:'Tea.Gameplay'})
  const r=await preflightQuality({path,script:'Assets/Game/Sub/Shop.cs',tests:[scope]},{inspect,editor:pipeline(path)})
  assert.deepEqual(r.issues,[])
  put(path,'Assets/Game/Sub/Other.asmdef',{name:'Wrong'})
  assert.ok((await scan(path)).issues.some(i=>i.code==='assembly_unknown'))
})

test('the Gate assertion format from the Unity 6 smoke project supports an NUnit message',async t=>{
  const w=await recorded(t,{source:'using NUnit.Framework; namespace Tea { public class Entry {\n[TestCase(2)] public void DoubleClick(int taps) {\n    Assert.AreEqual(1, TeaGate.Count(taps), "one-action-per-frame");\n} } }'})
  assert.equal((await w.preview()).action,'repair')
  assert.equal((await w.preview({symptom,caseGoal})).action,'manual','a different named issue cannot authorize this repair')
})

test('ambiguous cases, unverifiable expectations and write guards cannot expand the proposal',async t=>{
  const w=await scenario(t)
  assert.equal((await w.preview({caseGoal,symptom:'坏了'})).action,'manual')
  const busy=await scenario(t,{services:{inspect:async(path,opts)=>({
    ...await inspect(path),...(opts?.offline&&{git:{writable:false,branch:'feat/tea',reason:'工作区有未提交改动'}})
  })}})
  const plan=await busy.preview()
  assert.equal(plan.action,'retest')
  assert.ok(plan.blockers.find(x=>x.writeOnly))
  assert.equal((await busy.preview({caseGoal,symptom})).action,'blocked')
})

test('Pipeline 1.2 empty lists, literal parameters and explicit-only cases require distinct advice',async t=>{
  const empty=await scenario(t,{editor:{list:null}})
  const blank=await empty.preview()
  assert.equal(blank.action,'check_scope')
  assert.equal(blank.scope.tests[0].matches,0)
  const args=await scenario(t,{tests:[{mode,filter:target.fullName}]})
  assert.equal((await args.preview()).action,'retest')
  const editor={list:args=>{
    assert.deepEqual(args,['--mode','editor'])
    return [{Mode:'EditMode',Assembly:'Tea.Tests',FullName:'Tea.Entry.SingleClick',Explicit:true}]
  }}
  const w=await scenario(t,{editor,tests:[{mode:'editmode',filter:'Tea.Entry'}]})
  put(w.path,definition,{...testAssembly,includePlatforms:['Editor']})
  const plan=await w.preview()
  assert.equal(plan.scope.tests[0].explicit,1)
  assert.equal(plan.action,'check_scope')
  assert.ok(plan.findings.some(f=>f.code==='explicit_only'))
  assert.equal(w.verification.length,0)
})

test('an attachment added mid-preview invalidates the pending diagnostic',async t=>{
  const w=await scenario(t)
  Object.assign(w.editor,pipeline(w.a,{list:async()=>{
    await w.send('acceptance.attach',{id:w.id,version:w.first.version,...nunit(false)})
    return []
  }}))
  await assert.rejects(w.preview(),/验收版本|已变更/)
  assert.equal(w.verification.length,0)
})

test('a failed external report or a manual rejection cannot become a new script proposal',async t=>{
  const w=await scenario(t)
  const r=await w.send('acceptance.attach',{id:w.id,version:w.first.version,...nunit(true)})
  const plan=await w.preview({version:r.version,caseGoal,symptom})
  assert.equal(plan.action,'retest')
  assert.deepEqual(plan.scope.files,[])
  const items=r.criteria.map((_,i)=>({status:i?'pass':'fail',evidence:'还需人工检查'}))
  const review=await w.send('acceptance.review',{id:w.id,version:r.version,items,decision:'return'})
  const returned=await w.preview({version:review.version,caseGoal,symptom})
  assert.equal(returned.action,'manual')
  assert.ok(!returned.scope.keep.includes('code'))
  assert.deepEqual(returned.scope.files,[])
  assert.deepEqual((await w.get()).items,review.items)
})

test('inspecting a stopped writer does not materialize a recovery snapshot in SQLite',async t=>{
  const w=await scenario(t)
  using db=new DatabaseSync(join(w.profile,'studio.sqlite'))
  const root=w.task,writer=root.dispatch.tasks[0]
  const child=await w.send('detail',{id:writer.id})
  writer.status=child.status='stopped'
  const save=db.prepare('UPDATE tasks SET body=? WHERE id=?')
  for(const task of [child,root])save.run(JSON.stringify(task),task.id)
  db.prepare('UPDATE implementation_runs SET result=NULL WHERE task=?').run(child.id)
  const read=()=>db.prepare('SELECT result FROM implementation_runs WHERE task=?').get(child.id).result
  assert.equal(read(),null)
  assert.equal((await w.preview()).action,'blocked')
  assert.equal(read(),null)
  await w.get()
  assert.ok(read(),'a normal acceptance visit can still record recovery')
})

test('current edition and selected delivery are read from the studio, never from preview input',async t=>{
  const w=await scenario(t)
  const keys=w.first.delivery.suggested.map(p=>p.key)
  assert.ok(keys.length)
  const picked=await w.send('acceptance.select',{id:w.id,version:w.first.version,confirmed:true,keys})
  const latest=await w.preview({version:picked.version})
  assert.deepEqual(latest.scope.selected,picked.selection.picks.map(({role,edition})=>({role,edition})))
  await assert.rejects(w.preview({version:picked.version,latestId:w.id}),/诊断/)
  const next=await w.done(await w.send('dispatch.resummarize',{id:w.id,version:w.task.dispatch.version,confirmed:true,
    revision:w.opts.revisions.lead,contextToken:w.opts.contextToken}))
  assert.equal(next.status,'done',next.error)
  const old=await w.preview({version:picked.version})
  assert.ok(old.blockers.some(b=>b.code==='older_edition'))
  assert.equal(old.action,'blocked')
  assert.deepEqual(next.dispatch.tasks.map(r=>r.decision),['pass','pass'])
})

test('an editor job already in flight or started during discovery stops the diagnostic',async t=>{
  const path=project(t),unused=pipeline(path)
  const blocked=await scan(path,{editor:unused,busy:()=>true})
  assert.equal(unused.calls.length,0)
  assert.ok(blocked.issues.some(i=>i.code==='tests_running'))
  let busy=false
  const editor=pipeline(path,{list:()=>{busy=true;return []}})
  const result=await scan(path,{editor,busy:()=>busy})
  assert.ok(result.issues.some(i=>i.code==='tests_running'))
  assert.equal(result.discovered,false)
})

test('an unrelated assembly cannot mask a missing code reference in the selected suite',async t=>{
  const path=project(t)
  put(path,definition,{...testAssembly,references:[]})
  put(path,'Assets/Other/Other.Tests.asmdef',{...testAssembly,name:'Other.Tests'})
  const result=await scan(path)
  assert.ok(result.issues.some(i=>i.code==='code_reference_missing'&&i.path===definition))
  put(path,definition,{...testAssembly,references:['GUID:00000000000000000000000000000000']})
  assert.ok((await scan(path)).issues.some(i=>i.code==='code_reference_unknown'&&i.kind==='unverified'))
})

test('an explicit case alongside a regular sibling cannot justify creating a duplicate test',async t=>{
  const rows=[{FullName:target.fullName,Mode:'PlayMode',Assembly:target.assembly},
    {FullName:caseGoal.fullName,Mode:'PlayMode',Assembly:target.assembly,Explicit:true}]
  const w=await scenario(t,{editor:{list:rows}})
  const p=await w.preview({symptom,caseGoal})
  assert.equal(p.action,'check_scope')
  assert.equal(p.scope.files.length,0)
})

test('a missing-case preview checks the other test mode without adding a retest obligation',async t=>{
  const editor={list:args=>args[1]==='editor'?
    [{FullName:caseGoal.fullName,Mode:'EditMode',Assembly:'Tea.EditorTests'}]:
    [{FullName:target.fullName,Mode:'PlayMode',Assembly:target.assembly}]}
  const w=await scenario(t,{editor})
  const plan=await w.preview({caseGoal,symptom})
  assert.equal(plan.action,'check_scope')
  assert.equal(plan.scope.tests.length,1)
  assert.ok(plan.findings.some(f=>f.code==='existing_case'&&f.message.includes('EditMode')))
  assert.deepEqual(plan.scope.files,[])
})

test('known existing cases only need another run even when Git prevents a write proposal',async t=>{
  const w=await scenario(t,{services:{inspect:async(path,opts)=>({
    ...await inspect(path),...(opts?.offline&&{git:{writable:false,branch:'feat/tea',reason:'工作区有未提交改动'}})
  })}})
  const plan=await w.preview({caseGoal:{...caseGoal,fullName:'Tea.Entry.DoubleClick'},symptom})
  assert.equal(plan.action,'retest')
  assert.deepEqual(plan.scope.files,[])
})

test('a later passing XML cannot hide the retest required by a failed import',async t=>{
  const w=await recorded(t,{failed:false})
  await w.send('acceptance.attach',{id:w.id,version:(await w.get()).version,...nunit(true)})
  assert.equal((await w.preview()).retest?.ready,true)
  // Use a distinct import rather than reattaching the original editor report.
  const xml=Buffer.from(nunit(false).base64,'base64').toString().replace('<test-run ','<test-run id="another-run" ')
  const r=await w.send('acceptance.attach',{id:w.id,version:(await w.get()).version,kind:'nunit',
    base64:Buffer.from(xml).toString('base64')})
  assert.equal(r.assessment.eligible,false)
  assert.equal(r.assessment.tests.status,'failed')
  const plan=await w.preview()
  assert.equal(plan.action,'retest')
  assert.equal(plan.scope.tests[0].status,'imported')
  assert.equal(plan.retest?.ready,true)
  assert.deepEqual(plan.retest.tests,[scope])
})
