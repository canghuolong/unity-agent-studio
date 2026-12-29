import React,{useState,useEffect,useRef} from 'react'
import {Camera,FlaskConical,LoaderCircle,MonitorCheck,Square} from 'lucide-react'
import {rpc} from './bridge'
import {download,fileBlob} from './sound'
import {modeLabels} from './goal'

const choices={
  capture:['当前播放画面','截取运行画面','只读取正在播放的 Game 视图。画面未在推进时不会保存截图。'],
  playCapture:['运行后截图','运行并截图','会运行此工程的代码。若由工作台进入播放，截图后会退出，已在播放时保持原状。'],
  editmode:['EditMode 测试','运行 EditMode 测试','在已打开的编辑器中执行项目 EditMode 测试。请先保存场景。'],
  playmode:['PlayMode 测试','运行 PlayMode 测试','Unity 将进入播放模式并运行项目测试。请先保存场景。']
}

export function TestRuns({tests}){
  const state={pending:'待验证',passed:'全部通过',failed:'需修改'}
  return <div>
    <strong>测试结果</strong>　{state[tests.status]||'证据不足'} · 实跑 {tests.total} 项
    {tests.runs?.map(({summary,editor,valid,reason,detached,at,taskId,id},i)=>{
      const time=editor?.at||at
      return <details key={id||i}>
        <summary>{editor?'Unity '+(modeLabels[editor.mode]||editor.mode)+' · '+(editor.filter||'全部用例'):'导入 XML'}
          {' · '+(valid?'已关联':'仅供参考')}{detached&&' · 附件已移除'}
          {summary&&' · 通过 '+summary.passed+' / '+summary.total+' · 失败 '+summary.failed}
        </summary>
        {reason&&<div>{reason}</div>}
        {summary&&<div>共 {summary.total} 项 · 通过 {summary.passed} · 失败 {summary.failed} · 跳过 {summary.skipped} · 不确定 {summary.inconclusive}</div>}
        {time&&<small>{editor?'实测':'上传'}时间 · {new Date(time).toLocaleString('zh-CN')}</small>}
        {editor?.project&&<small>项目 · {editor.project}</small>}
        {(editor?.taskId||taskId)&&<small>任务 · {editor?.taskId||taskId}</small>}
        {editor?.fingerprint&&<small>变更指纹 · {editor.fingerprint}</small>}
        {editor?.runId&&<small>Unity {editor.version} · 运行编号 {editor.runId}</small>}
      </details>
    })}
  </div>
}

const runLabels={approved:'已确认',verifying:'正在补测',awaiting_review:'补测完成',failed:'测试失败',unverified:'验证未完成',
  blocked:'补测受阻',interrupted:'补测中断',cancelled:'已停止补测'}

const repairLabels={approved:'已确认',reproducing:'正在复现原版',preparing:'正在准备新版',proposing:'程序正在提出修改建议',
  designing_test:'测试成员正在起草用例',writing_test:'正在新增测试',importing_test:'等待测试编译和配套文件',
  writing:'正在写入批准的脚本',summarizing:'正在核对实施记录',importing:'等待 Unity 编译与重载',verifying:'正在复测新版',
  not_reproduced:'未复现',awaiting_review:'新版复测通过',failed:'复测失败',unverified:'验证未完成',blocked:'纠错受阻',
  interrupted:'纠错中断',cancelled:'已停止纠错'}

export function RetestProgress({run,record,stopping,cancel,task,go}){
  const {active,completed,tests,current,phase,reason}=run
  const repair=run.kind==='repair',original=repair&&task.id===run.id
  const partial=repair&&!run.fingerprint
  const labels=repair?repairLabels:runLabels
  const last=record.assessment.tests.runs.findLast(f=>f.valid&&!f.detached)?.editor
  const history=!active&&phase==='awaiting_review'&&(original||record.version!==run.reviewVersion||!record.assessment.eligible)
  return <section className="qc-panel ev-progress" aria-label={repair?'定向纠错进度':'补测进度'}>
    <div className="qc-head">
      <strong role="status">{active?<LoaderCircle className="ev-spin"/>:<FlaskConical/>}
        {history?(repair?'上次纠错':'上次补测'):labels[phase]} · {repair?'新版报告':'已附报告'} {completed.length} / {tests.length}</strong>
      {active&&<button type="button" disabled={stopping} onClick={cancel}><Square/>{stopping?'正在停止…':repair?'停止纠错':'停止补测'}</button>}
      {original&&!active&&run.newTaskId&&!partial&&go&&<button type="button" onClick={()=>go('lead',run.newTaskId,false,'tab3')}>查看新版验收</button>}
      {partial&&!active&&run.writerId&&(run.change||run.planned||run.testFiles?.length>0||run.observation?.test==='matches')&&go&&
        <button type="button" onClick={()=>go('code',run.writerId,false,'tab1')}>查看程序差异</button>}
    </div>
    {repair&&<div className="ev-origin">
      {run.addition&&<>
        <div>{run.testFiles?.length?'已新增测试':run.testPlan?'测试写入待核实':'拟新增测试'} · {run.target.testPath}</div>
        <small>{run.testFiles?.length===2?'已核实':active?'等待 Unity 生成':run.testPlan?'待核实':'未创建'} · {run.target.testPath}.meta</small>
        <small>{run.addition.design.inputs.map(n=>run.addition.design.method+'('+n+')').join(' → ')}</small>
      </>}
      <div>{run.probe?.status==='reproduced'?'原版已复现':phase==='not_reproduced'?'原版已通过':run.probe?'原版结果待核实':'原版核对'} · {run.target.fullName}</div>
      <small>{!run.addition&&run.target.testPath+' · '}第 {run.target.line} 行 · 预期 {run.target.expected}
        {run.actual!==undefined&&' · 实际 '+run.actual}</small>
      {(run.probe?.editorRunId||phase==='reproducing'&&run.editorRunId)&&<small>原版运行编号 {run.probe?.editorRunId||run.editorRunId}</small>}
      <div>{run.change?'已修改':run.planned?'请核实写入结果':run.addition?'尚未修改玩法':'限定脚本'} · {run.script}</div>
      {run.observation&&<small className="warning">{run.observation.message}</small>}
    </div>}
    <ol>{tests.map(({mode,filter},index)=>{
      const step=completed[index],summary=step?.summary,here=current&&index===completed.length&&(!repair||run.fingerprint)
      const failures=step&&record.files.find(f=>f.id===step.proofRef)?.editor?.failures
      const status=step?summary.passedAll?'通过':summary.failed?'失败':'未通过':here?active?'进行中':'未取回':active?'待运行':'未运行'
      return <li key={index} className={here?'ev-current':''}>
        <span className={summary?summary.passedAll?'good':'warning':''}>{status}</span>
        <div>{modeLabels[mode]} · {filter||'全部用例'}
          {step&&<small>通过 {summary.passed} / {summary.total} · 失败 {summary.failed} · 跳过 {summary.skipped} · 不确定 {summary.inconclusive}</small>}
          {failures?.length>0&&<small className="warning">未通过用例 · {failures.map(f=>f.name).join('、')}</small>}
          {here&&run.editorRunId&&<small>Unity 运行编号 {run.editorRunId}</small>}
        </div>
      </li>
    })}</ol>
    {active&&<small>停止后将保留已有{repair?'差异和':''}报告。Unity 中已启动的测试可能继续运行。</small>}
    {reason&&<p className={phase==='awaiting_review'?'':'warning'} role="status">
      {history?(original?'原版记录已保留，请到新版核对最新结论。':'验收依据或结论已更新，请以当前记录为准。'):reason.message}</p>}
    {!active&&run.mayBeRunning&&(repair||reason?.code!=='user_cancelled')&&<small>Unity 测试可能仍在运行，请在 Test Runner 核实。</small>}
    {last&&<small>最近有效证据 · {modeLabels[last.mode]} · {last.filter||'全部用例'}<br/>Unity 运行编号 {last.runId}</small>}
    <details><summary>{repair?'纠错':'补测'}轮次 {run.runId}</summary>
      {run.change&&<><small>修改前 · {run.change.beforeHash}</small><small>修改后 · {run.change.afterHash}</small></>}
      {repair&&run.stoppedAt&&<small>停止时 · {labels[run.stoppedAt]}</small>}
      {run.testFiles?.map(f=><small key={f.path}>{f.path} · {f.hash}</small>)}
      {run.writerId&&!partial&&go&&<button className="link" type="button" onClick={()=>go('code',run.writerId,false,'tab1')}>查看程序差异</button>}
      {completed.map((s,i)=><small key={s.proofRef}>第 {i+1} 份 · Unity {s.editorRunId} · 附件 {s.proofRef}</small>)}
    </details>
  </section>
}

export function EditorVerification({task,record,disabled,share,flushDraft,refresh,unity}){
  const [mode,choose]=useState('capture'),[filter,edit]=useState(''),[job,setJob]=useState('')
  const [note,show]=useState(''),[error,fail]=useState(''),[starting,start]=useState(false)
  const args={id:task.id,path:task.path}
  const panel=useRef(),reload=useRef(refresh)
  useEffect(()=>{
    const pending=record.editorJob
    if(pending){
      choose(pending.mode);edit(pending.filter);setJob(pending.jobId)
      if(panel.current)panel.current.open=true
    }
  },[record.editorJob?.jobId])
  reload.current=refresh
  const testing=mode==='editmode'||mode==='playmode'
  const active=!!job||starting
  const required=record.assessment?.goal?.tests
  useEffect(()=>{
    if(!job)return
    let timer,live=true
    async function check(){
      try{
        const r=await rpc('editor.result',{...args,jobId:job})
        if(!live)return
        if(r.status==='running'){timer=setTimeout(check,650);return}
        setJob('')
        if(r.status==='done'){
          show(r.proof.candidate?'已定位失败断言，请在只读诊断中检查环境与证据。':
            r.proof.passed===false?'测试未全部通过，已保存失败证据。':'已添加 Unity 验证证据，等待你核对。')
          await reload.current()
        }else fail(r.error||'编辑器验证未完成')
      }catch(e){if(live){setJob('');fail(e.message)}}
    }
    check()
    return ()=>{live=false;clearTimeout(timer)}
  },[job,task.id,task.path])
  async function verify(){
    if(active||disabled)return
    start(true);fail('');show('')
    try{
      // The editor job can attach evidence and advance the review version
      // before a debounced draft save has reached the server.
      await flushDraft()
      const result=await rpc('editor.verify',{...args,mode,filter:testing?filter.trim():'',share,confirmed:true,version:record.version})
      setJob(result.jobId)
    }catch(e){fail(e.message)}finally{start(false)}
  }
  async function cancel(){
    try{await rpc('editor.cancel',{...args,jobId:job});show('正在结束等待…')}catch(e){fail(e.message)}
  }
  return <details className="ev-panel" ref={panel}>
    <summary><MonitorCheck/><strong>Unity 编辑器验证</strong>
      <small>{active?'验证中…':unity?.matched?'已匹配当前项目':'按项目路径匹配'}</small></summary>
    {!!required?.length&&<>
      <p>按必测项填入方式和筛选范围，确认后再运行。请先打开匹配的 Unity 项目并等待编译结束。</p>
      <div className="rv-required">{required.map((test,i)=>
        <button type="button" className="option" key={i} disabled={active}
          onClick={()=>{choose(test.mode);edit(test.filter||'');fail('');show('')}}>
          填入 {modeLabels[test.mode]} · {test.filter||'全部用例'}
        </button>)}</div>
    </>}
    <div className="ev-controls">
      <select className="wf-select" aria-label="验证方式" value={mode} disabled={active}
        onChange={e=>{choose(e.target.value);fail('');show('')}}>
        {Object.entries(choices).map(([key,v])=><option key={key} value={key}>{v[0]}</option>)}
      </select>
      {testing&&<input className="ev-filter" disabled={active} aria-label="测试名筛选" placeholder="测试名筛选，留空运行全部" value={filter} maxLength={160} onChange={e=>edit(e.target.value)}/>}
      {!active?<button type="button" className="primary" disabled={disabled} onClick={verify}>
        {testing?<FlaskConical/>:<Camera/>}{choices[mode][1]}</button>:
        <button className="outline" disabled={!job} onClick={cancel}><Square/>停止等待</button>}
    </div>
    <p>{choices[mode][2]} 证据保存到本次验收，{share?'已允许后续共享。':'默认仅供人工核对。'}</p>
    {active&&<p role="status"><LoaderCircle className="ev-spin"/>正在核对编辑器并等待结果。停止等待不会取消 Unity 内已启动的测试。</p>}
    {error&&<p role="alert" className="warning">{error}</p>}
    {note&&<p role="status">{note}</p>}
  </details>
}

export function EditorEvidence({task,file}){
  const [error,fail]=useState('')
  const v=file.editor
  if(!v)return null
  async function exportFile(){
    try{
      const data=await rpc('acceptance.file',{id:task.id,path:task.path,fileId:file.id})
      download(fileBlob(data.base64,data.mime),'Unity-'+v.mode+'-'+file.id.slice(0,8)+(file.kind==='nunit'?'.xml':'.png'))
    }catch(e){fail(e.message)}
  }
  return <div className="ev-proof">
    <small>Unity {v.version} · {choices[v.mode]?.[0]} · {new Date(v.at).toLocaleString('zh-CN')}
      {v.filter&&' · 筛选 '+v.filter}{v.frame?' · 运行帧 '+v.frame+' · '+v.width+' × '+v.height:' · 运行编号 '+v.runId}</small>
    {v.failures?.map((f,i)=><p key={i} className="warning">{f.name} · {f.status} {f.message}</p>)}
    <button type="button" className="link" onClick={exportFile}>{v.frame?'下载运行截图':'下载测试摘要 XML'}</button>
    {error&&<small role="alert">{error}</small>}
  </div>
}
