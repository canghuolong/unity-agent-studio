import React,{useEffect,useRef,useState} from 'react'
import {AudioLines,Download,Play,Pause,Dices,SlidersHorizontal,Save,RotateCcw,ChevronRight} from 'lucide-react'
import {rpc} from './bridge'
import {presets} from '../plugins/unity-agent-studio/lib/studio-tools.mjs'

const defaults=key=>({preset:key,durationMs:presets[key][1],pitch:0,level:65,seed:42})
const ranges=[
 ['durationMs','时长',60,5000,' ms'],['pitch','音高',-12,12,' 半音'],
 ['level','峰值',5,95,'%'],['seed','变体',1,9999,'']
]
export function fileBlob(base64,type) {
  return new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type})
}
export function download(blob,name){
  const url=URL.createObjectURL(blob)
  const a=document.createElement('a')
  a.href=url;a.download=name
  document.body.append(a);a.click();a.remove()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}

export function stopSounds(except,rewind=true){
  for(const player of document.querySelectorAll('.sfx-track audio')){
    if(player===except)continue
    player.pause()
    if(rewind&&player.readyState)player.currentTime=0
  }
}

function Player({clip,adjust,variant,sync,isSource,revise,singleEdit}){
  const audio=useRef(null)
  const [playing,toggle]=useState(false), [progress,seek]=useState(0),[error,fail]=useState('')
  useEffect(()=>{
    const player=audio.current
    const url=URL.createObjectURL(fileBlob(clip.base64,'audio/wav'))
    player.src=url
    return ()=>{player.pause();player.removeAttribute('src');URL.revokeObjectURL(url)}
  },[clip.base64])
  async function play(linked=false){
    const player=audio.current
    try{
      fail('')
      if(!linked&&!player.paused){player.pause();return}
      stopSounds(player,!!variant)
      if(linked){
        player.currentTime=0
        sync()
      }
      await player.play()
    }catch(e){
      // A second click or closing the tab may cancel an in-flight play().
      if(e.name!=='AbortError'&&audio.current===player)fail('当前页面无法播放，请下载 WAV 试听。')
    }
  }
  const edit=clip.refinement
  const source=edit&&String.fromCharCode(65+edit.sourceIndex)
  return <div className={'sfx-track'+(isSource?' sfx-source':'')}>
    {variant&&<div className="between rv-take">
      <strong>{singleEdit?'精修版':'音效 '+variant}
        {isSource&&<span className="sfx-origin">精修来源</span>}
        {edit&&<span className="sfx-origin" title={edit.sourceName}>精修自 {source}</span>}
      </strong>
      {sync&&<button type="button" className="option on" title={'从头播放特效，同时试听'+(singleEdit?'精修版':'音效 '+variant)}
        onClick={()=>play(true)}><Play/>联播 {singleEdit?'精修版':variant}</button>}
    </div>}
    <audio ref={audio} preload={variant?'auto':'metadata'} onPlay={()=>toggle(true)} onPause={()=>toggle(false)}
      onEnded={()=>seek(0)} onTimeUpdate={e=>seek(e.target.currentTime/(e.target.duration||1))}/>
    <div className="row sfx-player">
      <button className="sfx-play" type="button" aria-label={playing?'暂停':'试听'} title={playing?'暂停':'试听'} onClick={()=>play()}>
        {playing?<Pause fill="currentColor"/>:<Play fill="currentColor"/>}
      </button>
      <div className="sfx-wave" aria-label="音效波形" role="img">
        {clip.peaks.map((v,i)=><i key={i} style={{height:Math.max(4,v)+'%'}} className={i<progress*clip.peaks.length?'played':''}/>)}
      </div>
      <strong>{clip.spec.durationMs} ms</strong>
    </div>
    <div className="between sfx-file">
      <span>{!variant&&<strong>{clip.label} </strong>}<code>{clip.name}</code>
        <small>48 kHz · 16 位 · 单声道 · 峰值 {clip.peakDb} dBFS</small>
      </span>
      <div className="row">
        {adjust&&clip.spec.preset&&<button className="option" onClick={()=>adjust(clip.spec)}><SlidersHorizontal/>微调</button>}
        <button className="link" onClick={()=>download(fileBlob(clip.base64,'audio/wav'),clip.name)}><Download/>下载 WAV</button>
      </div>
    </div>
    {edit&&<small className="sfx-proof">原件 {edit.sourceName} · 前 {edit.startMs} ms 保留
      {edit.toneHz>0?' · 泛音 '+edit.toneHz+' Hz':''}{edit.gainDb10?' · 尾音 '+edit.gainDb10/10+' dB':''}</small>}
    {revise&&<button type="button" className="link rw-adjust" onClick={()=>{stopSounds();revise(clip)}}>
      <RotateCcw/>{edit?'基于精修版修改':'基于 '+variant+' 修改'}
    </button>}
    {error&&<p className="warning" role="alert">{error}</p>}
  </div>
}

export function SoundLab({path,go,initial,onClose}){
  const [spec,set]=useState(initial||defaults('coin')),[clip,put]=useState(null),[error,fail]=useState(''),[busy,lock]=useState(false)
  useEffect(()=>{
    let current=true
    const timer=setTimeout(async()=>{
      try{
        const result=await rpc('audio.preview',{path,spec})
        if(current){put(result);fail('')}
      }catch(e){if(current)fail(e.message)}
    },110)
    return ()=>{clearTimeout(timer);current=false}
  },[spec,path])
  const ready=clip&&ranges.every(([key])=>clip.spec[key]===spec[key])&&clip.spec.preset===spec.preset
  async function save(){
    lock(true);fail('')
    try{
      const {id}=await rpc('audio.render',{path,spec})
      onClose?.()
      go('audio',id)
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  return <section className="card sfx-lab">
    <div className="between"><h2><AudioLines/>本机音效合成</h2><button className="link" disabled={busy} onClick={()=>set(defaults(spec.preset))}><RotateCcw/>重置</button></div>
    <p>选择预设并试听，或在任务框描述你需要的音效，交给 Agent 制作。</p>
    <fieldset disabled={busy}>
      <div role="group" aria-label="音效预设" className="sfx-presets">
        {Object.entries(presets).map(([key,[name]])=><button key={key} aria-pressed={spec.preset===key} onClick={()=>set(defaults(key))}>{name}</button>)}
      </div>
      {ready?<Player clip={clip} key={clip.sha256}/>:<div className="sfx-wait muted">{error||'正在合成波形…'}</div>}
      <div className="sfx-ranges">{ranges.map(([key,label,min,max,unit])=>
        <div key={key}>
          <label htmlFor={'sfx-'+key}>{label}
            <span>{key==='pitch'&&spec[key]>0?'+':''}{spec[key]}{unit}</span>
          </label>
          <div className="row"><input id={'sfx-'+key} type="range" min={min} max={max} value={spec[key]}
            onChange={e=>set({...spec,[key]:Number(e.target.value)})}/>
          {key==='seed'&&<button className="icon" title="随机变体" onClick={()=>set({...spec,seed:Math.floor(Math.random()*9999)+1})}><Dices/></button>}</div>
        </div>)}
      </div>
    </fieldset>
    {error&&ready&&<p role="alert" className="notice warning">{error}</p>}
    <div className="between sfx-bottom"><small>本机合成不消耗 Codex 额度，不写入项目。</small>
      <button className="primary" disabled={!ready||busy} onClick={save}><Save/>保存为任务</button>
    </div>
  </section>
}

export function SavedClip({t,index,adjust,variant,sync,isSource,revise,expected}){
  const [clip,put]=useState(null),[error,fail]=useState('')
  useEffect(()=>{
    let current=true
    rpc('audio.read',{path:t.path,id:t.id,index}).then(data=>{
      if(expected&&expected!==data.sha256)throw Error('所选音效已变化，请重新核对。')
      if(current)put(data)
    }).catch(e=>{if(current)fail(e.message)})
    return ()=>{current=false}
  },[t.id,t.path,index,expected])
  return clip?<Player clip={clip} adjust={adjust} variant={variant} sync={sync} isSource={isSource} revise={revise} singleEdit={!!clip.refinement&&t.audio?.length===1}/>:<p role={error?'alert':'status'}>{variant&&'音效 '+variant+' · '}{error||'正在读取 WAV…'}</p>
}

export function AudioResults({t,Sheet,go}){
  const [adjust,set]=useState(null)
  return <section className="card sfx-lab">
    <div className="between"><h3><AudioLines/>音效附件 · {t.audio.length}</h3>
      <button className="link" onClick={()=>set(defaults('click'))}>新建音效 <ChevronRight/></button>
    </div>
    {t.audio.map((a,i)=><SavedClip key={t.id+i} t={t} index={i} adjust={set}/>)}
    {adjust&&<Sheet title="调整并另存音效" onClose={()=>set(null)}>
      <SoundLab path={t.path} go={go} initial={adjust} onClose={()=>set(null)}/>
    </Sheet>}
  </section>
}
