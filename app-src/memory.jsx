import React,{useEffect,useRef,useState} from 'react'
import {ArrowUpRight,BookOpen,BrainCircuit,Check,ChevronLeft,ChevronRight,FileCheck2,History,Lightbulb,Pencil,RefreshCw,Search,Trash2} from 'lucide-react'
import {rpc} from './bridge'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'

const choices=[
  ['autoExtract','验收后提炼','从通过的标准和证据生成本机经验。'],
  ['recall','带入相关任务','匹配同角色的经验，随任务发送给模型。'],
  ['autoPropose','自动提名知识','新提炼的经验进入待审核，批准后才启用。']
]
const date=at=>new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
export function MemoryTrace({task,go}){
  if(!task.memories?.length)return null
  return <details className="mm-trace"><summary>已带入项目记忆 · {task.memories.length}</summary>
    {task.memories.map(m=><div className="mm-line" key={m.id}>
      {m.sourceDeleted?<span>{m.title} · 来源任务已删除</span>:
        <button className="link" onClick={()=>go(m.role,m.taskId)}>{m.title}<ArrowUpRight/></button>}
      <small>{m.reason} · 来源验收 v{m.version}</small>
    </div>)}
  </details>
}

export function MemoryPicker({data,role,prompt,team,paired,checked,change}){
  const [matches,set]=useState(),[error,fail]=useState('')
  const single=checked&&!paired&&!team&&!!prompt.trim()
  useEffect(()=>{
    set(null);fail('')
    if(!single)return
    let live=true
    rpc('memory.match',{path:data.path,role,prompt}).then(r=>{if(live)set(r.items)}).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[data.path,single,role,prompt])
  if(paired)return <small>双人独立审图不带入项目记忆。</small>
  return <div className="mm-picker">
    <label className="wf-tick"><input type="checkbox" checked={checked} onChange={e=>change(e.target.checked)}/>本次带入相关记忆</label>
    {checked&&<small>{team?'每位成员按自己的职责匹配，独立目录除外。':!prompt.trim()?'填写任务后可在这里预览匹配结果。':
      matches?.length===0?'当前没有相关经验。':'每个角色最多带入 3 条，发送前会重新核对来源。'}</small>}
    {single&&matches?.map(m=><div className="mm-match" key={m.id}>
      <strong>{m.title}</strong><small>{m.reason}</small><p>{m.body}</p>
    </div>)}
    {error&&<small className="warning" role="alert">{error}</small>}
  </div>
}
export function ReviewMemory({task,record,go}){
  const [item,save]=useState(record.memory),[busy,lock]=useState(false),[error,fail]=useState('')
  if(!task.path||!['read','write','full'].includes(task.profile?.access)||record.verdict!=='accepted')return null
  async function extract(){
    lock(true);fail('')
    try{save(await rpc('memory.extract',{path:task.path,id:task.id,version:record.version}))}
    catch(e){fail(e.message)}finally{lock(false)}
  }
  return <div className="mm-review">
    <div className="mm-line"><BrainCircuit/><strong>项目记忆</strong>
      {item||record.hasMemory?<button className="link" onClick={()=>go('memory',task.id)}>查看项目记忆<ChevronRight/></button>:
        <button className="link" disabled={busy} onClick={extract}>从本次验收提炼</button>}
    </div>
    {item&&<small>{item.status==='pending'?'经验已提名，等待你审核。':'已根据验收记录提炼，保存在本机。'}</small>}
    {(error||record.memoryNotice||item?.notice)&&<p className="warning" role="alert">{error||record.memoryNotice||item?.notice}</p>}
  </div>
}

function Lesson({item,Sheet,go,busy,submit}){
  const [dialog,show]=useState(''),[title,edit]=useState(item.title),[body,change]=useState(item.body)
  const [error,fail]=useState('')
  const pending=item.status==='pending'
  const label=!item.valid?'需复验':!item.enabled?'已停用':'可用'
  async function run(action,opts={}){
    fail('')
    try{await submit(action,{id:item.id,revision:item.revision,...opts});show('')}
    catch(e){fail(e.message)}
  }
  return <article className="card mm-lesson">
    <div className="mm-line"><span className={'mm-status '+(item.valid&&item.enabled?'ok':'')}>{label}</span>
      <strong>{nameOf(item.role)} Agent</strong><small>{date(item.updated)} · 验收 v{item.version}</small>
      <button className="link mm-end" onClick={()=>go(item.role,item.taskId)}>查看来源<ArrowUpRight/></button>
    </div>
    <h3>{item.title}</h3><div className="mm-body"><p>{item.body}</p></div>
    <details><summary>提炼依据 · {item.taskId.slice(0,8)}</summary><p>{item.evidence}</p></details>
    {!item.valid&&<p className="warning">验收已撤回或依据发生变化，此经验不会带入新任务。</p>}
    <div className="mm-line mm-tools">
      <button className="link" disabled={busy} onClick={()=>{edit(item.title);change(item.body);fail('');show('edit')}}><Pencil/>编辑经验</button>
      <button className="link" disabled={busy} onClick={()=>run('update',{enabled:!item.enabled})}>{item.enabled?'停用':'启用'}</button>
      <button className="link" disabled={busy} onClick={()=>{fail('');show('forget')}}><Trash2/>忘记</button>
      {pending?<button className="outline mm-end" onClick={()=>go('inbox',item.candidate)}><FileCheck2/>去审核</button>:
        item.status==='approved'?<button className="link mm-end" onClick={()=>go('knowledge')}><BookOpen/>查看已批准知识</button>:
        <button className="outline mm-end" disabled={busy||!item.enabled||!item.valid} onClick={()=>run('propose')}><Lightbulb/>提为知识候选</button>}
    </div>
    {error&&!dialog&&<p role="alert" className="warning">{error}</p>}
    {dialog&&<Sheet title={dialog==='edit'?'编辑经验':'忘记这条经验'} onClose={()=>show('')}>
      <div className="mm-editor">
        {dialog==='edit'?<>
          <label>经验标题<input maxLength={80} value={title} onChange={e=>edit(e.target.value)}/></label>
          <label>经验正文<textarea rows={5} maxLength={1800} value={body} onChange={e=>change(e.target.value)}/></label>
          <small>修改本机经验，提炼依据保持原样。已批准的知识不会同步更改。</small>
        </>:<p>将移除本机经验并停止自动提炼此任务。已批准的知识和过去发出的任务记录仍会保留。</p>}
        {pending&&<p className="warning">此操作会撤回该记忆的待审核候选。</p>}
        {error&&<p role="alert" className="warning">{error}</p>}
        <div className="right"><button onClick={()=>show('')}>取消</button>
          {dialog==='edit'?<button className="primary" disabled={busy||!title.trim()||!body.trim()} onClick={()=>run('update',{title,body})}>保存经验</button>:
            <button className="stop" disabled={busy} onClick={()=>run('forget')}>确认忘记</button>}
        </div>
      </div>
    </Sheet>}
  </article>
}

export function MemoryPage({data,roles,go,source,openProject,Sheet,sync}){
  const {path}=data
  const [store,set]=useState(),[error,fail]=useState(''),[busy,lock]=useState(false)
  const [taskId,filter]=useState(source||''),[query,search]=useState(''),[role,pick]=useState(''),[offset,page]=useState(0)
  const seq=useRef(0)
  const config=store?.settings||data.memorySettings
  async function refresh(){
    const n=++seq.current
    try{
      const r=await rpc('memory.list',{path,query,role,offset,taskId:taskId||undefined})
      if(seq.current!==n)return
      set(r);fail('')
      if(!r.items.length&&offset)page(0)
    }catch(e){if(seq.current===n)fail(e.message)}
  }
  useEffect(()=>{
    if(!path)return
    const timer=setTimeout(refresh,query?160:0)
    return ()=>{clearTimeout(timer);seq.current++}
  },[path,query,role,offset,taskId])
  async function submit(action,p){
    lock(true);fail('')
    try{
      const result=await rpc('memory.'+action,{path,...p})
      await refresh()
      sync(action==='configure'?result:null)
    }finally{lock(false)}
  }
  if(!path)return <div className="card empty"><p>连接项目后，可从验收结果提炼经验。</p><button className="primary" onClick={openProject}>连接 Unity 项目</button></div>
  return <div className="mm-page">
    <div className="between title ws-title"><div><h1>项目记忆</h1>
      <p>经验仅保存在本机，按项目和来源角色匹配。知识候选需要你单独批准。</p></div>
      <button className="outline" disabled={busy} onClick={refresh}><RefreshCw/>刷新</button></div>
    <div className="mm-prefs">{choices.map(([key,label,summary])=><button key={key} role="switch" className="card" aria-checked={!!config?.[key]} aria-label={label}
      disabled={busy||!store} onClick={()=>submit('configure',{revision:config.revision,[key]:!config[key]}).catch(e=>fail(e.message))}>
      <span className="mm-line"><strong>{label}</strong><i/></span><small>{summary}</small></button>)}</div>
    <div className="mm-line mm-filter">
      <h3><BrainCircuit/>验收经验 · {store?.total??'…'}</h3>
      {taskId?<button className="outline" onClick={()=>filter('')}><ChevronLeft/>全部记忆</button>:<>
        <label><Search/><input type="search" aria-label="搜索项目记忆" value={query} maxLength={140} placeholder="搜索经验和证据" onChange={e=>{page(0);search(e.target.value)}}/></label>
        <select className="wf-select" aria-label="记忆角色" value={role} onChange={e=>{page(0);pick(e.target.value)}}>
          <option value="">全部角色</option>{Object.keys(roles).map(k=><option key={k} value={k}>{nameOf(k)}</option>)}
        </select>
      </>}
    </div>
    {error&&<div className="notice warning" role="alert">{error}</div>}
    {store&&!store.items.length&&<div className="card empty"><History/><strong>{role||query||taskId?'没有符合条件的经验':'暂无项目记忆'}</strong>
      <p>在已通过验收的项目任务中选择「从本次验收提炼」，或开启验收后自动提炼。</p>
      <button className="link" onClick={()=>go('history')}>查看任务记录<ChevronRight/></button></div>}
    {store?.items.map(item=><Lesson {...{item,Sheet,go,busy,submit}} key={item.id+'-'+item.revision}/>)}
    {(!!offset||store?.more)&&<div className="right"><button disabled={!offset} onClick={()=>page(offset-30)}>上一页</button>
      <button disabled={!store?.more} onClick={()=>page(offset+30)}>下一页</button></div>}
  </div>
}
