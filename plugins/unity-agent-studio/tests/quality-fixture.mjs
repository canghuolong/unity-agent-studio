import assert from 'node:assert/strict'
import {mkdirSync,writeFileSync,mkdtempDisposableSync,realpathSync,symlinkSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,dirname} from 'node:path'
import {workspace} from './workspace.mjs'
import {verifyEditor} from '../lib/editor-verification.mjs'
import {setImmediate as tick} from 'node:timers/promises'

const version='6000.3.27f1',mode='playmode',filter='Tea.Entry'
const scope={mode,filter}
const catalog=[{FullName:'Tea.Entry.DoubleClick(2)',Assembly:'Tea.Tests',Mode:'PlayMode'}]
const script='Assets/Game/Tea.cs',definition='Assets/Tests/Tea.Tests.asmdef'
const gameplay='Assets/Game/Tea.asmdef',guid='acbb15436f228b948ab78c42ab6d9201'
const testAssembly={name:'Tea.Tests',optionalUnityReferences:['TestAssemblies'],references:['GUID:'+guid]}
const packages={'com.unity.test-framework':'1.6.0','com.unity.pipeline':'1.2.0'}
const lock={dependencies:Object.fromEntries(Object.entries(packages).map(([name,version])=>[name,{version,source:'registry'}]))}
function put(path,file,data){
  const target=join(path,file)
  mkdirSync(dirname(target),{recursive:true})
  writeFileSync(target,typeof data==='string'?data:JSON.stringify(data))
}
function configure(path){
  put(path,'Packages/manifest.json',{dependencies:packages})
  put(path,'Packages/packages-lock.json',lock)
  for(const [name,version] of Object.entries(packages))put(path,'Library/PackageCache/'+name+'@abc/package.json',{name,version})
  put(path,gameplay,{name:'Tea.Gameplay'})
  put(path,gameplay+'.meta','guid: '+guid+'\n')
  put(path,script,'public static class Tea {}')
  put(path,definition,testAssembly)
}
function project(t){
  const d=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'studio-preflight-'))
  t.after(()=>d.remove())
  const path=join(d.path,'project')
  configure(path)
  return path
}
const inspect=async path=>({path,version,git:{writable:true,branch:'feat/tea'},forceText:true})
function pipeline(path,{state={},status='no_tests',list=catalog,identify}={}){
  const calls=[]
  return {calls,identify:identify|| (async()=>({pid:42,version})),call:async(hit,group,verb,args)=>{
    assert.equal(hit.path,path)
    assert.equal(hit.pid,42)
    calls.push(group+' '+verb)
    if(group==='editor'&&verb==='status')return {role:'main',projectPath:path,unityVersion:version,playMode:'stopped',
      status:'ready',sceneDirty:false,compiling:false,domainReloadInProgress:false,...state}
    if(group==='test'&&verb==='status')return {status}
    if(group==='test'&&verb==='list')return typeof list==='function'?list(args):
      list?.filter(row=>row.Mode===(args[1]==='editor'?'EditMode':'PlayMode'))??null
    assert.fail('unexpected editor command '+group+' '+verb)
  }}
}

export {put,configure,project,inspect,pipeline,version,mode,scope,script,definition,testAssembly}
export const criterion='关闭茶肆后再次点击入口，应重新打开一次'
export const testPath='Assets/Tests/Entry.cs'
export const caseGoal={fullName:'Tea.Entry.Reopen',criterionIndex:0}
export const symptom='点击茶肆进入，关闭后再次点击，没有再次打开'
export const target={...scope,assembly:'Tea.Tests',fullName:catalog[0].FullName,testPath,line:3,expected:'1'}

export async function scenario(t,{editor={},services={},tests=[scope],implementation,proposal,art=false,knowledge=false}={}){
  const rows=[{role:'code',access:'write',task:'修改茶肆入口的重复打开逻辑',criterion,dependsOn:[]},
    {role:'test',access:'read',task:'核对茶肆验收条件',criterion:'确认入口回归范围',dependsOn:['code']}]
  if(art)rows.push({role:'art',access:'read',task:'设计茶肆图标',criterion:'图标预览',dependsOn:[]})
  const prompt='修改茶肆入口脚本，连点两次只能打开一次。'+criterion
  const goal={kind:'implementation',original:prompt,criteria:[criterion],targets:[{role:'code',action:'modify',path:script}],tests}
  const verification=[]
  const w=workspace(t,{inspect,qualityEditor:editor,verifyEditor:p=>{verification.push(p);throw Error('unexpected test run')},...services,
    run:async req=>{
      if(req.proposalOnly)return proposal(req)
      if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'修改并检查茶肆',tasks:rows.map(({access,...row})=>row)})}
      if(req.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'逐项核对',reviews:rows.map(({role})=>({role,decision:'pass',evidence:'已完成 '+role}))})}
      if(art&&req.prompt.includes('设计茶肆图标'))return {result:'<html><body>私有图标预览</body></html>'}
      if(req.writable)put(w.a,script,implementation??'public static class TeaGate { public static int Count(int clicks) => clicks; }')
      return {result:'已核对茶肆入口'}
    }})
  const path=w.a,send=(action,p)=>w.send(action,{path,...p})
  configure(path)
  put(path,script+'.meta','guid: bebcf16000a741f2a8fd1d18878a4ee9')
  put(path,testPath,'using NUnit.Framework; namespace Tea { public class Entry {\n[TestCase(2)] public void DoubleClick(int n) {\nAssert.AreEqual(1, TeaGate.Count(n));\n} } }')
  Object.assign(editor,pipeline(path,editor))
  await w.open(path)
  if(knowledge){
    const current=await send('context.get')
    await send('context.save',{...current,entries:[{id:'required',roles:['lead'],title:'复查开关顺序',body:'主控专用验收资料',enabled:true}]})
  }
  const config=(await send('agents',{scope:'project'})).profiles.code
  await send('agent.save',{scope:'project',role:'code',revision:config.revision,config:{...config,access:'write'}})
  const state=await send('state'),revisions=Object.fromEntries(Object.entries(state.agents).map(([id,a])=>[id,a.revision]))
  const opts={revisions,branch:state.project.git.branch,contextToken:state.context.token,parallel:state.parallelFullAccess}
  const plan=await w.done(await send('start',{role:'lead',plan:true,prompt,criteria:[criterion],
    ...(knowledge&&{knowledgeIds:['required'],verifyEntries:true})}))
  const done=await w.done(await send('dispatch.approve',{...opts,tasks:rows,goal,id:plan.id,version:plan.dispatch.version,approved:true}))
  assert.equal(done.status,'done',done.error)
  const id=done.id,get=()=>send('acceptance.get',{id})
  const first=await get()
  const preview=(extra={})=>send('correction.preview',{id,version:first.version,...extra})
  return {...w,send,path,get,first,preview,id,task:done,editor,verification,opts}
}

export function nunit(failed){
  return {kind:'nunit',base64:Buffer.from('<test-run result="'+(failed?'Failed':'Passed')+
    '" total="1" passed="'+(failed?0:1)+'" failed="'+(failed?1:0)+'" skipped="0" inconclusive="0"/>').toString('base64')}
}

// Set up historical evidence through the normal editor pipeline. The preview
// must never ask this verification service to produce additional evidence.
export async function recorded(t,{proof={},failed=true,focus=true,tests,editor,source,implementation,filter=scope.filter}={}){
  let count=0
  const w=await scenario(t,{tests,editor,implementation,services:{verifyEditor:async req=>{
    const caseResult={...req.target,status:failed?'Failed':'Passed',assertionMatched:failed}
    return {proof:{mode,filter,version,at:Date.now(),reported:1,runId:'verified'+(++count),passed:!failed,
      failures:failed?[{name:target.fullName,status:'Failed',message:'private evidence'}]:[],
      ...(req.target&&{caseResult}),...proof},attachment:nunit(failed)}
  }}})
  if(source)put(w.path,testPath,source)
  const id=w.id
  const {jobId}=await w.send('editor.verify',{id,version:w.first.version,mode,filter,confirmed:true,...(focus&&{target:{...target,filter}})})
  await tick()
  const result=await w.send('editor.result',{id,jobId})
  assert.equal(result.status,'done',result.error)
  const preview=async(extra={})=>{
    const result=await w.preview({version:(await w.get()).version,...extra})
    assert.equal(count,1)
    assert.ok(!JSON.stringify(result).includes('private evidence'))
    return result
  }
  return {...w,preview,runCount:()=>count}
}

export const retestScopes=[
  {mode:'editmode',filter:'Tea.EditorEntry'},
  {mode:'playmode',filter:'Tea.Entry.DoubleClick'},
  {mode:'playmode',filter:'Tea.Entry.Reopen'}
]

// Use real editor jobs, SQLite attachments and NUnit handling. Only the Unity
// transport and the initial role responses are simulated.
export async function retestFixture(t,{tests=retestScopes,hold=[],failAt=0,skipAt=0,overrides={}}={}){
  const queue=hold.map(n=>[n,Promise.withResolvers()])
  const gates=new Map(queue),starts=[],finished=[]
  const git={branch:'feat/tea',head:'a'.repeat(40),writable:true,files:[]}
  const cases=[{FullName:'Tea.EditorEntry.SingleClick',Mode:'EditMode',Assembly:'Tea.EditorTests'},...catalog,
    {FullName:'Tea.Entry.Reopen',Mode:'PlayMode',Assembly:'Tea.Tests'}]
  const editor={list:cases}
  const services={inspect:async path=>({path,version,forceText:true,git:{...git}}),...overrides,
    verifyEditor:async req=>{
      const base=editor.call
      let index,runId
      return verifyEditor(req,{identify:editor.identify,wait:async()=>{},
        call:async(hit,group,verb,args,signal)=>{
          if(group==='test'&&verb==='run'){
            index=starts.push({mode:req.mode,filter:req.filter})
            runId='unity-step-'+index
            return {operation:{id:runId}}
          }
          if(group==='test'&&verb==='status'&&args.length&&runId){
            assert.deepEqual(args,['--id',runId])
            const gate=gates.get(index)
            if(gate){
              signal.addEventListener('abort',()=>gate.resolve(),{once:true})
              await gate.promise
            }
            signal.throwIfAborted()
            const failed=Number(index===failAt),skipped=Number(index===skipAt)
            const results=cases.filter(c=>c.Mode.toLowerCase()===req.mode&&c.FullName.includes(req.filter))
              .map((c,i)=>({fullName:c.FullName,status:i===0&&failed?'Failed':i===0&&skipped?'Skipped':'Passed',message:'private diagnostic'}))
            finished.push(index)
            return {id:runId,status:'completed',results,summary:{total:results.length,passed:results.length-failed-skipped,failed,skipped,inconclusive:0}}
          }
          return base(hit,group,verb,args,signal)
        }})
    }}
  const w=await scenario(t,{tests,editor,services})
  const base=editor.call
  editor.call=async(hit,g,v,args,signal)=>{
    if(g==='test'&&v==='status'&&args[0]==='--id'&&starts.some((_,i)=>args[1]==='unity-step-'+(i+1)))
      return {id:args[1],status:'cancelled'}
    return base(hit,g,v,args,signal)
  }
  put(w.a,'Assets/EditorTests/Tea.EditorTests.asmdef',{...testAssembly,name:'Tea.EditorTests',includePlatforms:['Editor']})
  const call=(name,p)=>w.send('correction.'+name,{id:w.id,...p})
  const approve=({planId,revision},extra)=>call('approve',{planId,revision,confirmed:true,...extra})
  const status=runId=>call('get',{runId})
  const cancel=runId=>call('cancel',{runId})
  async function until(runId,condition=r=>!r.active){
    const end=Date.now()+8000
    let r
    do{
      await tick()
      r=await status(runId)
      if(condition(r))return r
      if(!r.active)break
    }while(Date.now()<end)
    assert.fail('unexpected retest state '+JSON.stringify(r))
  }
  return {...w,git,cases,starts,finished,approve,status,cancel,until,release:index=>gates.get(index).resolve()}
}

export async function repairFixture(t,options={}){
  const focused={...target,filter:'Tea.Entry.DoubleClick'},tests=retestScopes.slice(1)
  const git={repo:true,branch:'feat/tea',head:'c'.repeat(40),tracked:true},starts=[],events=[],requests=[]
  const cases=[...catalog,{FullName:'Tea.Entry.Reopen',Assembly:'Tea.Tests',Mode:'PlayMode'}]
  const original='public static class TeaGate { public static int Count(int clicks) => clicks; }'
  const editor={list:cases,wait:async()=>{}}
  const services={
    inspect:async path=>{
      const dirty=readFileSync(join(path,script),'utf8').includes('clicks >')
      return {path,version,forceText:true,git:{root:path,dirty,files:dirty?[' M '+script]:[],writable:!dirty,...git}}
    },
    verifyEditor:req=>verifyEditor(req,editor)
  }
  const w=await scenario(t,{editor,tests,implementation:original,art:options.art,knowledge:options.knowledge,services,proposal:async req=>{
    requests.push(req)
    events.push('proposal')
    if(options.propose)return options.propose(req)
    return {result:JSON.stringify({original:'clicks',replacement:'clicks > 0 ? 1 : 0'})}
  }})
  const read=(name=script)=>readFileSync(join(w.path,name),'utf8')
  put(w.path,testPath+'.meta','guid: '+'7'.repeat(32))
  const base=editor.call
  editor.call=async(hit,group,verb,args,signal)=>{
    if(group==='editor'&&verb==='status'){
      const loaded=events.includes('refresh')
      return {...await base(hit,group,verb,args,signal),codeLoadCount:loaded?2:1,...options.state?.(loaded)}
    }
    if(group==='console'&&verb==='status')return {groundTruth:{compiling:false,compilationFailed:!!options.compileError&&events.includes('refresh')}}
    if(group==='asset'&&verb==='refresh'){
      events.push('refresh')
      if(options.refresh)await options.refresh()
      return {refreshed:true}
    }
    if(group==='test'&&verb==='run'){
      const filter=args.at(-1),index=starts.push(filter)
      events.push('run:'+filter)
      return {operation:{id:'unity-case-'+index}}
    }
    if(group==='test'&&verb==='status'&&args.length){
      const id=args.at(-1),index=Number(id.split('-').at(-1)),filter=starts[index-1]
      if(index>1)await options.beforeResult?.(index,signal)
      signal.throwIfAborted()
      const failed=index===1||index===2&&!options.passed||index===options.failed
      const name=cases.find(c=>c.FullName.includes(filter)).FullName
      const row={fullName:name,assembly:'Tea.Tests',status:failed?'Failed':'Passed',message:'  Expected: 1\n  But was:  2\n',
        stackTrace:'  at '+name.split('(')[0]+' (System.Int32 n) in '+join(w.path,testPath)+':3'}
      const run={id,status:'completed',results:[row],summary:{total:1,failed:+failed,passed:+!failed,skipped:0,inconclusive:0}}
      if(index>1)options.result?.(run,index)
      return run
    }
    return base(hit,group,verb,args,signal)
  }
  if(options.art)await w.send('acceptance.select',{id:w.id,version:w.first.version,confirmed:true,
    keys:w.first.delivery.suggested.map(p=>p.key)})
  const {jobId}=await w.send('editor.verify',{id:w.id,version:(await w.get()).version,...tests[0],confirmed:true,
    ...(!options.unfocused&&{target:focused})})
  await tick()
  const recorded=await w.send('editor.result',{id:w.id,jobId})
  assert.equal(recorded.status,'done',recorded.error)
  if(!options.unfocused)assert.equal(recorded.proof.caseResult.assertionMatched,true)
  const preview=async()=>w.preview({version:(await w.get()).version})
  const approve=async(plan,extra={})=>{
    const {planId,revision}=plan||await preview()
    return w.send('correction.approve',{id:w.id,planId,revision,confirmed:true,...extra})
  }
  const status=(runId,id=w.id)=>w.send('correction.get',{id,runId})
  const cancel=(runId,id=w.id)=>w.send('correction.cancel',{id,runId})
  async function until(runId,condition=r=>!r.active){
    let r
    const deadline=Date.now()+7000
    do{
      await tick()
      r=await status(runId)
      if(condition(r))return r
      if(!r.active)break
    }while(Date.now()<deadline)
    assert.fail('unexpected repair status '+JSON.stringify(r))
  }
  return {...w,focused,tests,original,read,events,starts,requests,git,preview,approve,status,cancel,until,cases}
}
