import React,{useEffect,useLayoutEffect,useRef,useState} from 'react'
import {AudioLines,MonitorPlay,Play,RefreshCw,Square} from 'lucide-react'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {rpc} from './bridge'
import {SavedClip,stopSounds} from './sound'

// srcdoc inherits the host restrictions. Add these before any supplied markup.
// Only the opaque sandbox runs the delivered scripts. Never send it a token,
// the WAV, workspace data or RPC access. Messages are display signals only.
const isolation='<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" '+
  'content="default-src \'none\'; script-src \'unsafe-inline\'; style-src \'unsafe-inline\'; img-src data: blob:; '+
  'font-src data:; connect-src \'none\'; media-src \'none\'; frame-src \'none\'; worker-src \'none\'; '+
  'base-uri \'none\'; form-action \'none\'"><meta name="referrer" content="no-referrer">'+
  '<script>addEventListener("error",()=>parent.postMessage("fx:failed","*"),{once:true});'+
  'addEventListener("securitypolicyviolation",()=>parent.postMessage("fx:blocked","*"),{once:true});'+
  'addEventListener("load",()=>parent.postMessage("fx:loaded","*"),{once:true})</script>'

function EffectFrame({effect}){
  const frame=useRef(null),[notice,setNotice]=useState('')
  useLayoutEffect(()=>{
    const active=frame.current
    active.scrollIntoView({block:'nearest'})
    const timer=setTimeout(()=>setNotice('预览未响应。请检查交付内容或当前浏览器是否允许隔离预览。'),6000)
    function message(e){
      if(e.source!==active.contentWindow||e.origin!=='null')return
      if(e.data==='fx:failed')setNotice('特效脚本运行出错，请核对交付源码。')
      else if(e.data==='fx:blocked')setNotice('部分资源被隔离策略拦截，请使用不依赖外部资源的单文件 HTML。')
      else if(e.data!=='fx:loaded')return
      clearTimeout(timer)
    }
    window.addEventListener('message',message)
    return ()=>{clearTimeout(timer);window.removeEventListener('message',message)}
  },[])
  return <>
    <iframe ref={frame} title="特效预览" sandbox="allow-scripts" referrerPolicy="no-referrer"
      allow="autoplay 'none'; camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      srcDoc={isolation+effect.html}/>
    {notice&&<p role="alert" className="warning">{notice}</p>}
  </>
}

function sourceOf(task,index,other){
  const edit=other.refinement
  return edit?.sourceSha256===task.audio[index].sha256&&edit.sourceIndex===index&&
    (!edit.sourceTaskId||edit.sourceTaskId===task.audioSource)
}

export function ReviewMedia({task,compareWith,revise,selectedAudio,selectedEffect,reviseSelected}){
  const [expand,toggle]=useState(false)
  const [data,set]=useState(null),[attempt,retry]=useState(0)
  const [index,pick]=useState(0),[run,start]=useState(0)
  const {path}=task,id=selectedEffect?.taskId||task.id
  const clips=selectedAudio?[selectedAudio]:task.audio||[]
  const audioTask=selectedAudio?{path,id:selectedAudio.taskId,audio:clips}:task
  // Put the source take beside the edit without changing the A/B lettering.
  const tracks=clips.map((clip,i)=>{
    const isSource=!!compareWith?.audio?.some(other=>sourceOf(task,i,other))
    const matched=isSource||!!compareWith?.audio?.some((_,n)=>sourceOf(compareWith,n,clip))
    return {i:selectedAudio?.clipIndex??i,isSource,matched}
  }).sort((a,b)=>Number(b.matched)-Number(a.matched))
  const extras=tracks.some(t=>t.matched)?tracks.filter(t=>!t.matched).length:0
  const effect=data?.effects?.[index]
  function stop(){
    start(0)
    stopSounds()
  }
  function replay(){start(n=>n+1)}
  useEffect(()=>{
    let active=true
    if(!task.local)rpc('acceptance.previews',{id,path}).then(result=>{
      if(!active)return
      if(selectedEffect){
        const effects=result.effects.filter(e=>e.sha256===selectedEffect.sha256)
        if(!effects.length)result.warnings.push('所选美术没有匹配的 HTML 预览，请核对交付文件。')
        set({...result,effects})
      }else set(result)
    }).catch(error=>{if(active)set({error:error.message})})
    const hide=()=>{if(document.hidden)stop()}
    document.addEventListener('visibilitychange',hide)
    return ()=>{active=false;document.removeEventListener('visibilitychange',hide)}
  },[id,path,attempt,selectedEffect?.sha256])
  if(!clips.length&&!effect&&!data?.warnings?.length&&!data?.error)return null
  const title=effect?(clips.length?'特效与音效预览':'特效预览'):'音效试听'
  return <section className="rv-media" aria-label={title}>
    {data?.error&&<p className="warning" role="alert">特效预览暂不可用 · {data.error}
      <button type="button" className="link" onClick={()=>{set(null);retry(n=>n+1)}}>重试</button></p>}
    {data?.warnings?.map(message=><p className="warning" role="alert" key={message}>{message}</p>)}
    {(effect||clips.length>0)&&<>
      <div className="between rv-heading">
        <h3>{effect?<MonitorPlay/>:<AudioLines/>}{title}</h3>
        {effect&&run>0&&<div className="row">
          <button type="button" className="link" onClick={stop}><Square/>停止预览</button>
          <button type="button" className="option on" onClick={()=>{stopSounds();replay()}}>
            <RefreshCw/>{clips.length?'只看特效':'重播特效'}
          </button>
        </div>}
      </div>
      <div className={'rv-layout'+(effect&&clips.length?' paired':'')}>
        {effect&&<div className="rv-visual">
          <div className="rv-caption">
            <small>{nameOf(effect.role)} Agent</small>
            {data.effects.length===1?<strong title={effect.title}>{effect.title}</strong>:
              <select aria-label="选择特效" className="wf-select" value={index} onChange={e=>{stop();pick(Number(e.target.value))}}>
                {data.effects.map((item,i)=><option value={i} key={item.sha256}>{i+1}. {item.title}</option>)}
              </select>}
          </div>
          {run?<EffectFrame effect={effect} key={run}/>:<div className="rv-start">
            <button type="button" onClick={()=>{stopSounds();replay()}}><Play fill="currentColor"/>预览特效</button>
            <span>点击后在隔离区域运行交付的 HTML</span>
          </div>}
        </div>}
        {clips.length>0&&<div className="rv-sounds" style={tracks.some(t=>t.matched)?{order:-1}:undefined}>
          {tracks.filter(t=>!extras||expand||t.matched).map(({i,isSource})=><SavedClip key={i} t={audioTask} index={i} isSource={isSource} expected={selectedAudio?.sha256}
            revise={selectedAudio?reviseSelected:revise&&task.audioSource?()=>revise(task,'audio',i):null}
            variant={String.fromCharCode(65+i)} sync={effect?replay:null}/>)}
          {extras>0&&<button type="button" className="link rw-expand" aria-expanded={expand} onClick={()=>{stopSounds();toggle(!expand)}}>
            {expand?'收起其他版本':'展开其他 '+extras+' 个版本'}
          </button>}
          {effect&&<small>点圆形播放键单独试听。点「联播」从头加载特效并播放所选 WAV。</small>}
        </div>}
      </div>
      {effect&&<small className="rv-hint">浏览器预览 · 需手动触发的特效可在画面内操作。Unity 实际运行效果需另行验证。</small>}
    </>}
  </section>
}
