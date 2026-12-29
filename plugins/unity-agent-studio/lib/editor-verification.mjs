import {execFile} from 'node:child_process'
import {dirname,join,relative,sep} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {resolveUnity} from './platform.mjs'
import {identifyEditor,sameEditorPath} from './project.mjs'
import {parseAttachment} from './evidence.mjs'
import {checkCaseTarget} from './quality-proof.mjs'

const modes=['capture','playCapture','editmode','playmode']
const xml=s=>String(s??'').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g,'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'})[c])
export function checkEditorInput(mode,filter=''){
  if(!modes.includes(mode)||typeof filter!=='string'||filter.length>160||/^\s*-|[\x00-\x1f\x7f]/.test(filter)||
    filter.trim()&&!['editmode','playmode'].includes(mode))throw Error('编辑器操作或测试筛选参数无效')
}

// No shell and no caller-controlled command names. Do not use --result-only
// for test status: Unity CLI 1.4 discards a failed run's counters in that mode.
function command({path,pid},group,verb,args,signal){
  const cli=resolveUnity()
  if(!cli)throw Error('未找到 Unity CLI，无法进行编辑器验证')
  const env={...process.env}
  delete env.UNITY_PROJECT_PATH
  const status=group==='test'&&verb==='status'
  const argv=['--non-interactive','--no-banner','--json','command',group,verb,
    '--project-path',path,'--pid',String(pid),'--timeout','15',...(!status?['--result-only']:[]),...(args.length?['--',...args]:[])]
  return new Promise((resolve,reject)=>{
    execFile(cli,argv,{cwd:dirname(cli),shell:false,signal,env,windowsHide:true,timeout:20000,encoding:'utf8',maxBuffer:8*1024*1024},(err,out,stderr)=>{
      if(signal.aborted)return reject(signal.reason)
      let data
      try{data=JSON.parse(out)}catch{}
      if(!err&&data!==undefined&&data?.success!==false)return resolve(data)
      if(status&&err?.code===6&&data?.status==='completed'&&data.summary&&data.summary.total!==data.summary.passed)return resolve(data)
      const cause=[data?.errors?.[0]?.message,stderr].join(' ')
      if(/no (?:\w+ )?tests? (?:matched|found|selected)|no tests|zero tests/i.test(cause))return reject(Error('没有匹配的测试用例，请检查测试程序集或筛选条件'))
      if(/unknown command|not found|unrecognized|does not exist/i.test(cause))return reject(Error('当前 Unity Pipeline 不支持此验证命令，请检查版本和安装状态'))
      const error=Error(err?.killed?'Unity 验证命令超时':'Unity 编辑器暂不可用，请检查控制台及 Pipeline 状态')
      error.transient=!err?.killed
      reject(error)
    })
  })
}
// Pipeline 1.2 reports assemblies in test list, but not in test status. A
// duplicate FullName in any assembly makes the result ambiguous.
function listed(list,target){
  if(!Array.isArray(list))return false
  const hits=list.filter(row=>row?.FullName===target.fullName)
  return hits.length===1&&!hits[0].simulated&&!hits[0].truncated&&
    hits[0].Assembly===target.assembly&&hits[0].Mode?.toLowerCase()===target.mode
}

function assertionLocation({message,stackTrace}){
  if(typeof message!=='string'||typeof stackTrace!=='string'||message.length>10000||stackTrace.length>10000||
    message.includes('... (truncated)')||stackTrace.includes('... (truncated)'))return false
  // Only accept NUnit's expected/actual pair, optionally preceded by one
  // indented assertion message. An exception may quote the very same text.
  const assertion=/^(?:  [^\r\n]*\r?\n)?  Expected: ([^\r\n]+)\r?\n  But was: +\S[^\r\n]*\r?\n?$/.exec(message)
  const frame=/^\s*at (\S+) .*? in (.+):(\d+)$/.exec(stackTrace.split(/\r?\n/,1)[0])
  return assertion&&frame&&{expected:assertion[1],name:frame[1],file:frame[2],line:Number(frame[3])}
}
function matchesAssertion(row,path,{fullName,testPath,line,expected}){
  const match=assertionLocation(row)
  return !!match&&match.expected===expected&&(fullName===match.name||fullName.startsWith(match.name+'('))&&
    match.line===line&&sameEditorPath(join(path,testPath),match.file)
}

// This observation is deliberately weaker than caseResult. It is only a hint
// for the confirmation page. Reproduction always re-reads and pins the test
// before running it with an explicit case target.
async function candidate(run,path,mode,filter,ask){
  const rows=run.results
  if(run.summary.failed!==1||rows?.length!==run.summary.total||run.summary.skipped||run.summary.inconclusive)return
  const row=rows.find(r=>r.status==='Failed'),hit=row&&assertionLocation(row)
  if(!hit||typeof row.fullName!=='string')return
  const testPath=relative(path,hit.file).split(sep).join('/')
  if(!/^Assets\/.+\.cs$/.test(testPath)||!sameEditorPath(join(path,testPath),hit.file))return
  const matches=(await catalog(ask,mode)).filter(c=>c.fullName===row.fullName)
  if(matches.length!==1||matches[0].explicit)return
  const target={mode,filter,assembly:matches[0].assembly,fullName:row.fullName,testPath,line:hit.line,expected:hit.expected}
  checkCaseTarget(target,mode,filter)
  if(caseDetail(run,rows,{path,target,identified:true}).caseResult?.assertionMatched)return target
}

function caseDetail(run,results,{target,path,identified}){
  if(!identified)return {caseGap:'无法从 Unity 测试清单唯一确认目标程序集和用例'}
  const counts={Passed:0,Failed:0,Skipped:0,Inconclusive:0}
  for(const row of results)if(Object.hasOwn(counts,row.status))counts[row.status]++
  if(run.truncated||results.some(r=>r.simulated||r.truncated)||Object.entries(counts).some(([k,n])=>run.summary[k.toLowerCase()]!==n))
    return {caseGap:'测试明细缺失、截断或与计数不一致'}
  const hits=results.filter(r=>r.fullName===target.fullName)
  const row=hits[0]
  if(hits.length!==1||row.assembly!=null&&row.assembly!==target.assembly)
    return {caseGap:'未唯一找到目标用例及其完整参数'}
  return {caseResult:{...target,status:row.status,
    assertionMatched:row.status==='Failed'&&matchesAssertion(row,path,target)}}
}

function report(run,mode,filter,focus){
  const actual=String(run.mode).toLowerCase()
  if(run.simulated||run.mode!=null&&actual!==mode&&!(mode==='editmode'&&actual==='editor')||
    run.filter!=null&&run.filter!==filter)throw Error('编辑器未按本次测试模式或筛选执行')
  const counts=run.summary,fields=['total','passed','failed','skipped','inconclusive']
  if(!counts||!fields.every(k=>Number.isSafeInteger(counts[k])&&counts[k]>=0&&counts[k]<1e9)||
     counts.total!==fields.slice(1).reduce((n,k)=>n+counts[k],0)||
     (counts.selected!=null&&counts.total!==counts.selected))throw Error('测试计数不完整或不一致，无法作为验收依据')
  if(!counts.total)throw Error('没有匹配的测试用例')
  const passed=counts.total===counts.passed
  const results=Array.isArray(run.results)?run.results:[]
  // The Pipeline may return only failures. Never infer success from an empty
  // detail list, or ignore an explicit failed/skipped case in a passing run.
  const issues=results.filter(r=>r.status!=='Passed')
  if(results.length-issues.length>counts.passed||issues.length>counts.total-counts.passed)
    throw Error('测试明细与计数不一致，无法作为验收依据')
  // Check literal names when Unity supplies every case. Leave expression
  // filters to the Test Framework rather than evaluating user-supplied regex.
  if(passed&&results.length===counts.total&&/^[\p{L}\p{N}_.]+$/u.test(filter)&&
    results.every(r=>r.fullName&&!r.fullName.toLowerCase().includes(filter.toLowerCase())))
    throw Error('测试用例名称与本次筛选不符，无法作为验收依据')
  const detail=focus?caseDetail(run,results,focus):{}
  const failures=issues.slice(0,6).map(r=>({
    name:String(r.fullName||'未命名用例').slice(0,220),status:String(r.status).slice(0,32),message:String(r.message||'').slice(0,480)
  }))
  const open='<test-run id="'+xml(run.id)+'" name="Unity '+mode+'" filter="'+xml(filter)+'" result="'+(passed?'Passed':'Failed')+'" '+fields.map(k=>k+'="'+counts[k]+'"').join(' ')+'>'
  const details=failures.map(r=>'<test-case fullname="'+xml(r.name)+'" result="'+xml(r.status)+'"><failure><message>'+xml(r.message)+'</message></failure></test-case>')
  const base64=Buffer.from([open,...details,'</test-run>'].join('\n')).toString('base64')
  return {attachment:{kind:'nunit',base64},proof:{runId:run.id,filter,failures,passed,reported:results.length,...detail}}
}

function problem(code,message,recheck,kind='busy'){
  return Object.assign(Error(message),{issue:{code,message,recheck,kind}})
}
async function session(path,signal,services){
  signal.throwIfAborted()
  const hit=await (services.identify||identifyEditor)(path,signal)
  if(!hit?.pid)throw Error('没有匹配的已就绪编辑器')
  const target={...hit,path}
  const ask=(group,verb,args=[],token=signal)=>(services.call||command)(target,group,verb,args,token)
  async function inspect(token=signal,version=hit.version){
    const state=await ask('editor','status',[],token)
    if(!state||state.role!=='main'||typeof state.projectPath!=='string'||!sameEditorPath(path,state.projectPath)||
      hit.version&&state.unityVersion!==hit.version||version&&state.unityVersion!==version)
      throw problem('editor_mismatch','项目或编辑器已变化，请重新连接匹配实例','核对项目路径、Unity 版本和主编辑器。','unverified')
    return state
  }
  return {ask,inspect,pid:hit.pid}
}
const testing=run=>['running','queued','pending'].includes(run?.status)
function checkState(state,mode,requireKnown=false){
  if(state.compiling)throw problem('compiling','Unity 正在编译','等待编译完成并处理编译错误。')
  if(state.domainReloadInProgress)throw problem('reloading','Unity 正在域重载','等待域重载结束。')
  if(state.playMode==='paused')throw problem('paused','Unity 已暂停','先处理暂停的播放会话。')
  if(!['ready','playing'].includes(state.status)||!['stopped','playing'].includes(state.playMode))
    throw problem('editor_busy','编辑器暂未就绪','等待编辑器恢复就绪状态。')
  if(state.sceneDirty&&mode!=='capture')throw problem('unsaved_scene','当前场景有未保存的修改','处理未保存的场景后再检查。')
  if(mode!=='capture'&&mode!=='playCapture'&&(state.playMode!=='stopped'||state.status==='playing'))
    throw problem('playing','请先结束当前播放，再运行自动化测试','手动退出播放模式后再检查。')
  if(requireKnown&&['compiling','domainReloadInProgress','sceneDirty'].some(k=>state[k]!==false))
    throw problem('editor_state_unknown','未能核实编辑器状态','核对主编辑器和 Pipeline 版本。','unverified')
}
function checkTestBusy(run){
  if(testing(run))throw problem('tests_running','Unity 正在执行其他测试，请完成后再验证','等待当前测试结束。')
}
function checkIdle(run){
  checkTestBusy(run)
  if(!['completed','no_tests','cancelled'].includes(run?.status))
    throw problem('test_status_unknown','无法确认上一轮测试是否结束','检查 Test Runner 后重新诊断。','unverified')
}
const validRunId=id=>typeof id==='string'&&/^[a-z0-9_-]{6,96}$/i.test(id)
async function checkPrevious(ask,pid,latest,pending){
  checkIdle(latest)
  if(!pending||pending===true||pending.pid&&pending.pid!==pid)return
  const unknown=()=>problem('test_status_unknown','无法核实上一轮测试的运行编号和结束状态',
    '核对 Test Runner，等待该次测试结束。若运行编号已丢失，请保存项目并重新打开编辑器。','unverified')
  const id=pending.runId
  if(!id){
    // The service could have lost the acknowledgement after sending test run.
    if(!validRunId(latest.id)||latest.id===pending.previousId||latest.status==='no_tests')throw unknown()
    return
  }
  if(!validRunId(id))throw unknown()
  const run=latest.id===id?latest:await ask('test','status',['--id',id])
  checkTestBusy(run)
  if(run?.id!==id||!['completed','cancelled'].includes(run.status))throw unknown()
}

async function catalog(ask,mode){
  const label=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&s.trim()===s&&!/[\x00-\x1f\x7f]/.test(s)
  // CLI 1.4 --result-only returns JSON null on success with zero records.
  const result=await ask('test','list',['--mode',mode==='editmode'?'editor':'playmode'])
  const rows=result===null?[]:result
  if(!Array.isArray(rows)||rows.length>50000||rows.some(r=>r?.Mode?.toLowerCase()!==mode||r.truncated||r.simulated||
    !label(r.FullName,1024)||!label(r.Assembly,256)||r.Explicit!==undefined&&typeof r.Explicit!=='boolean'))
    throw problem('catalog_unknown','未取得完整的测试清单','核对模式、测试程序集和 Pipeline 的 test list 支持。','unverified')
  return rows.map(r=>({mode,assembly:r.Assembly,fullName:r.FullName,...(r.Explicit&&{explicit:true})}))
}

export const matchesTest=(test,c)=>c.mode===test.mode&&c.fullName.toLowerCase().includes(test.filter.trim().toLowerCase())
export function matchingCases(cases,test){
  return cases.filter(c=>!c.explicit&&matchesTest(test,c)).map(({assembly,fullName})=>({assembly,fullName}))
    .sort((a,b)=>a.assembly.localeCompare(b.assembly)||a.fullName.localeCompare(b.fullName))
}

// A passed subset must never stand in for the entire approved filter.
// The CLI may omit successful rows. Check the total and every supplied
// identity, preserving the multiplicity of parameterized NUnit cases.
function checkRetestResults(status,cases){
  const mismatch=()=>problem('catalog_changed','实测用例与确认时的清单不一致，未采用本次结果。','重新诊断后核对测试范围。','unverified')
  if(status.summary?.total!==cases.length)throw mismatch()
  const expected=new Map()
  for(const c of cases){
    const names=expected.get(c.fullName)||[]
    names.push(c.assembly)
    expected.set(c.fullName,names)
  }
  for(const row of status.results||[]){
    const names=expected.get(row?.fullName)
    const i=row?.assembly==null?0:names?.indexOf(row.assembly)
    if(!names?.length||i<0||row.simulated)throw mismatch()
    names.splice(i,1)
  }
}

// Discovery has no path to test run, playmode controls or screenshots.
export async function inspectEditorTests({path,version,modes,pending,signal=AbortSignal.timeout(25000)},services={}){
  const cases=[]
  try{
    const {ask,inspect,pid}=await session(path,signal,services)
    async function check(){
      const state=await inspect(signal,version)
      checkState(state,'tests',true)
      await checkPrevious(ask,pid,await ask('test','status'),pending)
    }
    await check()
    for(const mode of new Set(modes))cases.push(...await catalog(ask,mode))
    await check()
    return {cases,pid}
  }catch(e){
    return {issue:e.issue||{code:'editor_unavailable',kind:'unverified',message:'无法核实唯一主编辑器和测试清单',
      recheck:'打开对应项目，核对 Unity CLI、Pipeline 连接和 Test Runner，待编辑器就绪后重试。'}}
  }
}

// An inactive Editor may have auto-refresh disabled. A completed refresh
// request alone does not establish that the new assembly is running.
export async function refreshRepair({path,pid,version,signal:cancel,guard,previous,tests,cases},services={}){
  const signal=AbortSignal.any([cancel,AbortSignal.timeout(120000)])
  const wait=services.wait||((ms)=>sleep(ms,undefined,{signal}))
  const editor=await session(path,signal,services)
  if(editor.pid!==pid)throw Error('主编辑器实例已变化，请重新诊断')
  if(previous!==undefined){
    await guard()
    await editor.ask('asset','refresh')
  }
  for(let i=0;i<160;i++){
    signal.throwIfAborted()
    if(i)await wait(700)
    try{
      const state=await editor.inspect(signal,version)
      if(state.compiling||state.domainReloadInProgress)continue
      checkState(state,'tests',true)
      const count=state.codeLoadCount
      if(!Number.isSafeInteger(count)||count<1)throw Error('无法核实 Unity 脚本加载次数。')
      const truth=(await editor.ask('console','status'))?.groundTruth
      if(truth?.compilationFailed)throw Error('Unity 编译失败，请核对控制台并手动处理。')
      if(truth?.compilationFailed!==false||truth.compiling!==false||previous!==undefined&&count<=previous)continue
      if(tests){
        const lists=new Map()
        for(const [index,test] of tests.entries()){
          if(!lists.has(test.mode))lists.set(test.mode,await catalog(editor.ask,test.mode))
          const now=matchingCases(lists.get(test.mode),test)
          if(JSON.stringify(now)!==JSON.stringify(cases[index]))throw Error('批准的测试清单已变化，未修改脚本。')
        }
        const current=await editor.inspect(signal,version)
        checkState(current,'tests',true)
        if(current.codeLoadCount!==count)throw Error('Unity 脚本已重新加载，请重新诊断。')
      }
      checkIdle(await editor.ask('test','status'))
      await guard()
      return count
    }catch(e){if(!e.transient)throw e}
  }
  throw Error('等待 Unity 导入、编译和域重载超时，未继续执行。')
}

export async function verifyEditor({path,mode,filter='',target:caseTarget,discover,signal:cancel,binding,beforeRun,onStarted,onCompleted,requireIdle,onIdle},services={}){
  checkEditorInput(mode,filter)
  if(caseTarget!==undefined)checkCaseTarget(caseTarget,mode,filter)
  const signal=AbortSignal.any([AbortSignal.timeout(mode==='capture'?45000:mode==='playCapture'?100000:600000),...(cancel?[cancel]:[])])
  const {ask,inspect,pid}=await session(path,signal,services)
  const wait=services.wait||((ms,token=signal)=>sleep(ms,undefined,{signal:token}))
  if(binding&&binding.pid!==pid)throw Error('主编辑器实例已变化，请重新诊断')
  const current=await inspect()
  if(binding&&binding.version!==current.unityVersion)throw Error('Unity 版本已变化，请重新诊断')
  checkState(current,mode,!!binding)
  async function confirmIdle(latest){
    await checkPrevious(ask,pid,latest,requireIdle)
    signal.throwIfAborted()
    onIdle?.()
  }
  if(requireIdle&&!mode.endsWith('mode'))await confirmIdle(await ask('test','status'))
  const started=Date.now()
  function outcome({proof,attachment}){
    parseAttachment(attachment)
    return {proof:{mode,version:current.unityVersion,at:Date.now(),elapsedMs:Date.now()-started,...proof},attachment}
  }
  if(mode==='capture'||mode==='playCapture'){
    if(mode==='capture'&&current.playMode!=='playing')throw Error('未进入播放模式，请先播放或选择运行后截图')
    let own=false
    try{
      if(current.playMode!=='playing'){
        await ask('editor.playmode','start')
        own=true
      }
      let frame=null,advanced=false
      for(let i=0;i<60;i++){
        signal.throwIfAborted()
        await wait(i===0?180:300)
        const s=await inspect().catch(e=>{if(!own||!e.transient)throw e})
        if(!s||s.compiling||s.domainReloadInProgress||s.playMode!=='playing')continue
        if(!Number.isSafeInteger(s.frameCount)||s.frameCount<0)throw Error('无法核对运行帧，请检查 Pipeline 版本')
        if(frame!=null&&s.frameCount>frame){advanced=true;frame=s.frameCount;break}
        frame=s.frameCount
        if(i>=12)break
      }
      if(!advanced)throw Error('未检测到播放帧推进，画面可能暂停或冻结')
      for(const size of [768,512,320,224]){
        const shot=await ask('capture','game_view',['--source','screen','--max-resolution',String(size)])
        if(shot?.encoding!=='png'||shot.source!=='screen'||typeof shot.base64!=='string')throw Error('未取得 Game 视图 PNG 截图')
        if(shot.base64.length>232000||Buffer.byteLength(shot.base64,'base64')>170*1024)continue
        const bytes=Buffer.from(shot.base64,'base64')
        if(bytes.length<45||bytes.readUInt32BE(16)!==shot.width||bytes.readUInt32BE(20)!==shot.height||
           !shot.width||!shot.height||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Game 视图截图格式或尺寸无效')
        const now=await inspect()
        if(now.playMode!=='playing'||!Number.isSafeInteger(now.frameCount)||now.compiling||now.domainReloadInProgress||now.frameCount<frame)throw Error('截图时播放已经中断，请重新验证')
        return outcome({proof:{frame,width:shot.width,height:shot.height,startedPlay:own},attachment:{kind:'image',base64:shot.base64}})
      }
      throw Error('运行截图缩小后仍超过 170 KiB，请降低 Game 视图分辨率')
    }finally{
      if(own){
        const stop=AbortSignal.timeout(18000)
        const state=await inspect(stop)
        if(state.playMode!=='stopped')await ask('editor.playmode','stop',[],stop)
      }
    }
  }
  const testMode=mode==='editmode'?'editor':'playmode'
  async function identifyCase(){
    try{return listed(await ask('test','list',['--mode',testMode]),caseTarget)}
    catch{signal.throwIfAborted();return false}
  }
  const focus=caseTarget&&{target:caseTarget,path,identified:await identifyCase()}
  if(binding){
    const listed=matchingCases(await catalog(ask,mode),{mode,filter})
    if(!listed.length||JSON.stringify(listed)!==JSON.stringify(binding.cases))
      throw Error('匹配用例或程序集已变化，请重新诊断')
    checkState(await inspect(signal,binding.version),mode,true)
  }
  const previous=await ask('test','status')
  if(binding||requireIdle)await confirmIdle(previous)
  else checkTestBusy(previous)
  if(beforeRun)await beforeRun({pid,previousId:previous?.id||previous?.operation?.id})
  signal.throwIfAborted()
  const run=await ask('test','run',['--mode',testMode,'--async-tests','true',
    ...(filter.trim()?['--filter',filter.trim()]:[])])
  const id=run?.operation?.id
  if(!validRunId(id))throw Error('没有收到测试运行编号，请检查 Unity Test Framework 和匹配用例')
  if(id===previous?.id||id===previous?.operation?.id||id===requireIdle?.runId)throw Error('测试运行编号与上次相同，请重新验证')
  onStarted?.(id)
  let retries=0
  for(let i=0;i<620;i++){
    signal.throwIfAborted()
    await wait(i<5?420:1000)
    let status
    try{status=await ask('test','status',['--id',id]);retries=0}
    catch(e){if(e.transient&&++retries<=12)continue;throw e}
    if(status?.id!==id||status.status==='superseded')throw Error('测试运行编号已变化，未采用其他测试结果')
    if(testing(status))continue
    if(status.status==='completed'||status.status==='cancelled')onCompleted?.(id)
    if(status.status!=='completed')throw Error('测试被中断或未完成，请检查 Unity 控制台')
    await inspect(signal,binding?.version)
    if(binding)checkRetestResults(status,binding.cases)
    if(binding?.strict&&(status.truncated||!Array.isArray(status.results)||status.results.length!==status.summary.total||
      status.results.some(row=>row.truncated)||['Passed','Failed','Skipped','Inconclusive'].some(
        key=>status.results.filter(row=>row.status===key).length!==status.summary[key.toLowerCase()])))
      throw problem('cases_incomplete','纠错所需的逐例明细不完整，已停止。','核对实际用例和结果。','unverified')
    if(focus?.identified)focus.identified=await identifyCase()
    const result=report(status,mode,filter.trim(),focus)
    if(discover&&!focus&&!result.proof.passed){
      const hint=await candidate(status,path,mode,filter.trim(),ask).catch(()=>{signal.throwIfAborted()})
      if(hint)result.proof.candidate=hint
    }
    return outcome(result)
  }
  throw Error('等待 Unity 测试结果超时')
}
