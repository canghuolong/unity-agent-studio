import React,{useEffect,useState,useSyncExternalStore} from 'react'
import {Check,CloudOff,LoaderCircle} from 'lucide-react'
import {rpc} from './bridge'

// Keep only unacknowledged edits in memory. SQLite is the single durable
// source, including across local port changes and embedded client sessions.
const pending=new Map()
const updated=()=>window.dispatchEvent(new Event('studio-drafts'))
function flushPending(){
  for(const editor of pending.values())editor.flush().catch(()=>{})
}
window.addEventListener('pagehide',flushPending)
document.addEventListener('visibilitychange',()=>{if(document.hidden)flushPending()})
window.addEventListener('beforeunload',e=>{
  if([...pending.values()].some(editor=>editor.read().error)){
    e.preventDefault();e.returnValue=''
  }
})

export async function openDraft({id,path},kind){
  const key=JSON.stringify([path,id,kind]),params={path,kind,...(id!==undefined&&{id})}
  const previous=pending.get(key)
  if(previous){
    try{await previous.flush()}catch{return previous}
  }
  const listeners=new Set()
  const call=(action,p)=>rpc('draft.'+action,{...params,...p})
  let state=await call('get'),timer,queued,writing
  function publish(fields){
    state={...state,...fields}
    for(const listener of listeners)listener()
  }
  function write(value,options={}){
    clearTimeout(timer)
    queued={...options,value}
    pending.set(key,editor)
    publish({value,saving:true,error:''})
    if(kind==='producer'&&!value)void flush().catch(()=>{})
    else timer=setTimeout(()=>flush().catch(()=>{}),300)
  }
  async function drain(){
    while(queued){
      const edit=queued
      queued=null
      try{
        const {revision,basis}=state
        const saved=await call('save',{revision,basis,...edit})
        publish({...saved,saving:!!queued,error:''})
        if(kind!=='producer')updated()
      }catch(e){
        queued??=edit
        publish({saving:false,error:e.message})
        throw e
      }
    }
    pending.delete(key)
    return state.revision
  }
  async function flush(){
    clearTimeout(timer)
    if(writing)await writing
    if(!queued)return state.revision
    publish({saving:true})
    writing=drain().finally(()=>{writing=null})
    return writing
  }
  // Discard waits for any in-flight CAS. Never erase a newer window's save.
  async function discard(){
    publish({clearing:true})
    clearTimeout(timer)
    if(writing)await writing.catch(()=>{})
    try{
      const result=await call('discard',{revision:state.revision})
      queued=null
      pending.delete(key)
      publish({...result,value:null,error:'',saving:false})
      updated()
    }catch(e){publish({saving:false,error:e.message});throw e}finally{publish({clearing:false})}
  }
  async function reload(){
    publish({clearing:true})
    clearTimeout(timer)
    if(writing)await writing.catch(()=>{})
    try{
      const result=await call('get')
      queued=null
      pending.delete(key)
      publish({...result,saving:false,error:''})
      if(kind!=='producer')updated()
    }finally{publish({clearing:false})}
  }
  const editor={read:()=>state,subscribe:listener=>{listeners.add(listener);return ()=>listeners.delete(listener)},
    write,flush,discard,reload}
  return editor
}

export function useDraft(editor){
  const snapshot=useSyncExternalStore(editor.subscribe,editor.read)
  useEffect(()=>()=>{if(editor.read().saving)editor.flush().catch(()=>{})},[editor])
  return snapshot
}

export function DraftStatus({editor,state,discard,recheck,disabled,reload,producer=false}){
  const [confirm,ask]=useState(''),[busy,lock]=useState(false)
  const [error,fail]=useState('')
  const {updated,saving,error:problem,stale}=state
  const message=problem||error
  const stamp=updated&&new Date(updated).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})
  async function run(action){
    lock(true);fail('')
    try{await action();ask('')}catch(e){fail(e.message)}finally{lock(false)}
  }
  if(!state.value&&!message)return null
  return <div className="draft-status">
    <small className={message||stale?'warning':''} role={message?'alert':'status'}>
      {message?<><CloudOff/>未保存 · {message}</>:saving?<><LoaderCircle className="spin"/>正在保存…</>:
        stale?'交付或设置已变更，草稿需要重新核对。':<><Check/>已自动保存 · {stamp} · {producer?'制作人草稿':recheck?'待审核，尚未派发':'尚未提交验收'}</>}
    </small>
    <div className="row">
      {confirm?<>{confirm==='reload'&&<small>将覆盖本页未保存的编辑</small>}
        <button className="link" disabled={busy} onClick={()=>ask('')}>取消</button>
        <button className="link danger" disabled={busy} onClick={()=>run(confirm==='reload'?reload||editor.reload:discard)}>
          {confirm==='reload'?'确认读取':'确认放弃'}</button></>:<>
        {message&&<>
          <button className="link" disabled={busy||disabled} onClick={()=>run(editor.flush)}>重试保存</button>
          <button className="link" disabled={busy||disabled} onClick={()=>ask('reload')}>读取已存草稿</button>
        </>}
        {stale&&recheck&&<button className="link" disabled={busy||disabled||saving} onClick={()=>run(recheck)}>重新核对草稿</button>}
        <button className="link" disabled={busy||disabled} onClick={()=>recheck||producer?ask('discard'):run(discard)}>{recheck||producer?'放弃草稿':'撤销验收草稿'}</button>
      </>}
    </div>
  </div>
}
