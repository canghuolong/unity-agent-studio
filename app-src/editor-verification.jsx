import React,{useState,useEffect,useRef} from 'react'
import {Camera,FlaskConical,LoaderCircle,MonitorCheck,Square} from 'lucide-react'
import {rpc} from './bridge'
import {download,fileBlob} from './sound'

const choices={
  capture:['当前播放画面','截取运行画面','只读取正在播放的 Game 视图。画面未在推进时不会保存截图。'],
  playCapture:['运行后截图','运行并截图','会运行此工程的代码。若由工作台进入播放，截图后会退出，已在播放时保持原状。'],
  editmode:['EditMode 测试','运行 EditMode 测试','在已打开的编辑器中执行项目 EditMode 测试。请先保存场景。'],
  playmode:['PlayMode 测试','运行 PlayMode 测试','Unity 将进入播放模式并运行项目测试。请先保存场景。']
}
export function EditorVerification({task,record,disabled,share,refresh,unity}){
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
