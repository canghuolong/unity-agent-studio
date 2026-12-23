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
          show(r.proof.passed===false?'测试未全部通过，已保存失败证据。':'已添加 Unity 验证证据，等待你核对。')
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
