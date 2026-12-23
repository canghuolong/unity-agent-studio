import {execFile} from 'node:child_process'
import {dirname} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {resolveUnity} from './platform.mjs'
import {identifyEditor,sameEditorPath} from './project.mjs'
import {parseAttachment} from './evidence.mjs'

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
function report(run,mode,filter){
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
  const failures=issues.slice(0,6).map(r=>({
    name:String(r.fullName||'未命名用例').slice(0,220),status:String(r.status).slice(0,32),message:String(r.message||'').slice(0,480)
  }))
  const open='<test-run id="'+xml(run.id)+'" name="Unity '+mode+'" filter="'+xml(filter)+'" result="'+(passed?'Passed':'Failed')+'" '+fields.map(k=>k+'="'+counts[k]+'"').join(' ')+'>'
  const details=failures.map(r=>'<test-case fullname="'+xml(r.name)+'" result="'+xml(r.status)+'"><failure><message>'+xml(r.message)+'</message></failure></test-case>')
  const base64=Buffer.from([open,...details,'</test-run>'].join('\n')).toString('base64')
  return {attachment:{kind:'nunit',base64},proof:{runId:run.id,filter,failures,passed,reported:results.length}}
}

export async function verifyEditor({path,mode,filter='',signal:cancel},services={}){
  checkEditorInput(mode,filter)
  const signal=AbortSignal.any([AbortSignal.timeout(mode==='capture'?45000:mode==='playCapture'?100000:600000),...(cancel?[cancel]:[])])
  signal.throwIfAborted()
  const hit=await (services.identify||identifyEditor)(path,signal)
  if(!hit?.pid)throw Error('没有匹配的已就绪编辑器')
  const target={...hit,path}
  const ask=(group,verb,args=[],token=signal)=>(services.call||command)(target,group,verb,args,token)
  const wait=services.wait||((ms,token=signal)=>sleep(ms,undefined,{signal:token}))
  async function inspect(token=signal){
    const state=await ask('editor','status',[],token)
    if(!state||state.role!=='main'||typeof state.projectPath!=='string'||!sameEditorPath(path,state.projectPath)||
      hit.version&&state.unityVersion!==hit.version)throw Error('项目或编辑器已变化，请重新连接匹配实例')
    return state
  }
  const current=await inspect()
  if(current.compiling||current.domainReloadInProgress||!['ready','playing'].includes(current.status)||
    !['stopped','playing'].includes(current.playMode))throw Error('请等待编译、域重载或暂停状态结束')
  if(current.sceneDirty&&mode!=='capture')throw Error('当前场景有未保存的修改，请先处理后再运行验证')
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
  if(current.playMode!=='stopped')throw Error('请先结束当前播放，再运行自动化测试')
  const previous=await ask('test','status')
  if(['running','queued','pending'].includes(previous?.status))throw Error('Unity 正在执行其他测试，请完成后再验证')
  const run=await ask('test','run',['--mode',mode==='editmode'?'editor':'playmode','--async-tests','true',
    ...(filter.trim()?['--filter',filter.trim()]:[])])
  const id=run?.operation?.id
  if(typeof id!=='string'||!/^[a-z0-9_-]{6,96}$/i.test(id))throw Error('没有收到测试运行编号，请检查 Unity Test Framework 和匹配用例')
  if(id===previous?.id||id===previous?.operation?.id)throw Error('测试运行编号与上次相同，请重新验证')
  let retries=0
  for(let i=0;i<620;i++){
    signal.throwIfAborted()
    await wait(i<5?420:1000)
    let status
    try{status=await ask('test','status',['--id',id]);retries=0}
    catch(e){if(e.transient&&++retries<=12)continue;throw e}
    if(status?.id!==id||status.status==='superseded')throw Error('测试运行编号已变化，未采用其他测试结果')
    if(['running','queued','pending'].includes(status.status))continue
    if(status.status!=='completed')throw Error('测试被中断或未完成，请检查 Unity 控制台')
    await inspect()
    return outcome(report(status,mode,filter.trim()))
  }
  throw Error('等待 Unity 测试结果超时')
}
