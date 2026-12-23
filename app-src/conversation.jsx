import React,{useState,useEffect,useRef} from 'react'
import {MessageCircleQuestion,MessagesSquare,CornerDownLeft,ArrowUp,ArrowUpRight,Check,Plus,ChevronDown} from 'lucide-react'
import {rpc} from './bridge'

export function ChatInbox({items,roles,go}){
  if(!items.length)return null
  return <section className="chat-inbox" aria-label="待回复的任务">
    <strong><MessageCircleQuestion size={17}/>等待你回复</strong>
    {items.map(t=><button key={t.id} title={t.prompt} onClick={()=>go(t.role,t.id)}>
      {roles[t.role][0]} Agent <ArrowUpRight size={14}/>
    </button>)}
  </section>
}

export function ChatMode({task,following,change}){
  return <div className="chat-mode">
    <div role="group" aria-label="对话方式">
      <button aria-pressed={!!following} onClick={()=>change(true)}><MessagesSquare/>继续对话</button>
      <button aria-pressed={!following} onClick={()=>change(false)}><Plus/>新对话</button>
    </div>
    {following?<span title={task.prompt}>续接第 {task.round||1} 轮 · {task.prompt}</span>:<span>不带入之前的对话</span>}
  </div>
}

export function ChatHistory({task,go,roleName}){
  const {previousTurns=[],dialogue=[]}=task
  if(!previousTurns.length&&!dialogue.length)return null
  return <details className="chat-history card">
    <summary><MessagesSquare size={17}/>对话记录 <span>{task.round||1} 轮</span>{task.historyTruncated&&<span>历史已节选</span>}<ChevronDown size={15}/></summary>
    <div className="chat-thread">
      {previousTurns.map(t=><article key={t.id}>
        <button className="link" onClick={()=>go(task.role,t.id)}>第 {t.round} 轮 · 查看原任务<ArrowUpRight size={14}/></button>
        <p><strong>你</strong>{t.prompt}</p>
        {t.dialogue&&<p className="chat-exchange">{t.dialogue}</p>}
        {t.result&&<p><strong>{roleName} Agent</strong>{t.result}</p>}
      </article>)}
      <article>
        <b>第 {task.round||1} 轮 · 当前任务</b>
        <p><strong>你</strong>{task.prompt}</p>
        {dialogue.map((m,i)=><p key={i}><strong>{m.role==='user'?'你':roleName+' Agent'}</strong>{m.text}</p>)}
        {task.result&&<p><strong>{roleName} Agent</strong>{task.result}</p>}
      </article>
    </div>
  </details>
}

// Drafts belong to one exact request. The next question must start empty
// even if it arrives while the browser is still acknowledging this answer.
export function LiveReply({task,roleName,drafts,changeDraft,refresh,children}){
  const [sending,wait]=useState(false),[error,fail]=useState('')
  const pane=useRef()
  const pending=task.question,canSend=!!pending||task.canSteer
  const key=JSON.stringify([task.path,task.id,pending?.id||'note'])
  const fields=pending?.items||[{}]
  const values=fields.map((_,i)=>drafts[key]?.[i]||'')
  const valid=canSend&&!sending&&values.every(v=>!!v.trim())
  useEffect(()=>{
    if(pending)pane.current?.scrollIntoView({block:'nearest'})
  },[pending?.id])
  function edit(index,value){
    changeDraft(old=>({...old,[key]:{...old[key],[index]:value}}))
  }
  async function send(){
    if(!valid)return
    fail('');wait(true)
    try{
      const target={path:task.path,id:task.id}
      if(pending)await rpc('reply',{...target,requestId:pending.id,answers:values})
      else await rpc('steer',{...target,message:values[0],revision:task.dialogue?.length||0})
      changeDraft(old=>{const next={...old};delete next[key];return next})
      await refresh()
    }catch(e){fail(e.message)}finally{wait(false)}
  }
  function shortcut(e){
    if(!e.nativeEvent.isComposing&&(e.metaKey||e.ctrlKey)&&e.key==='Enter'){
      e.preventDefault()
      send()
    }
  }
  return <div ref={pane} id="chat-reply" className={'composer chat-live'+(pending?' chat-question':'')}>
    {children}
    <div className="chat-caption" role="status">
      {pending?<MessageCircleQuestion size={17}/>:<MessagesSquare size={17}/>}
      <strong>{roleName} Agent · {pending?'等待你回复':canSend?'补充当前任务':task.team?'团队协作中':'正在连接'}</strong>
      <span>{task.fullAccess?'完全权限':task.writable?'项目写入':'只读'}</span>
    </div>
    {canSend?<>{fields.map((item,i)=><div className="chat-field" key={i}>
      {pending&&<label htmlFor={'reply-'+i}>{fields.length>1&&(i+1)+'. '}{item.question}</label>}
      {!!item.options?.length&&<div className="chat-options">{item.options.map(({label,description},n)=>
        <button key={n} title={description||undefined} aria-label={label} disabled={sending} aria-pressed={label===values[i]}
          onClick={()=>edit(i,label)}>{label===values[i]&&<Check size={14}/>}<span>{label}{description&&<small>{description}</small>}</span></button>)}</div>}
      <textarea id={'reply-'+i} aria-label={pending?undefined:'补充当前任务'} value={values[i]} disabled={sending}
        placeholder={pending?'输入你的回答，或补充选项细节…':'补充要求，或直接回答工作记录里的问题…'} rows={fields.length>1?1:2}
        onChange={e=>edit(i,e.target.value)} onKeyDown={shortcut} maxLength={6000}/>
    </div>)}
    {error&&<div className="notice warning" role="alert">{error}</div>}
    <div className="chat-send">
      <span>仅发给当前任务 · 请勿填写密码或密钥</span>
      <button className="primary send" disabled={!valid} onClick={send}>{sending?'发送中…':pending?'回复并继续':'发送补充'}{pending?<CornerDownLeft size={16}/>:<ArrowUp size={16}/>}</button>
    </div></>:<div className="chat-idle">{task.team?'需要回答问题时，点击等待回复的成员进入对应任务。':'连接成功后可在此补充消息。'}</div>}
  </div>
}
