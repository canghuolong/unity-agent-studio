import React,{useState,useEffect,useRef} from 'react'
import {BookOpen,ScrollText,History,Settings2,ArrowRight,Box,Plus,ScanSearch,FolderOpen,Layers3,LoaderCircle,Search,TriangleAlert,RefreshCw,CheckCircle2,Unplug,ChevronRight} from 'lucide-react'
import {rpc} from './bridge'
import {useTaskActions} from './task-actions'

export function shortName(path){
 const parts=path.split(/[\\/]/).filter(Boolean)
 return /^unity$/i.test(parts.at(-1))&&parts.length>1?parts.at(-2)+'/Unity':parts.at(-1)||'独立空间'
}

export function ProjectLinks({data,manage,go,hasDraft}){
 const info=data.context
 const sections=[
   ['agents',Settings2,'Agent 配置',Object.keys(data.agents).length+' 个角色'],
   ['knowledge',BookOpen,'项目知识库',info.enabled+' / '+info.count+' 条启用'],
   ['rules',ScrollText,'开发规范',info.hasRules?'已配置':'待填写'],
   ['history',History,'任务记录',(data.projects.find(row=>row.path===data.path)?.taskCount||0)+' 项']
 ]
 return <div className="ws-links">{sections.map(([key,I,title,label])=>
   <button key={key} onClick={()=>key==='agents'?manage('lead'):go(key)}><I/><span><strong>{title}</strong><small>{hasDraft&&(key==='knowledge'||key==='rules')?'有未保存资料':label}</small></span><ChevronRight/></button>
 )}</div>
}

export function Projects({data,openProject,update,go,manage,hasDraft}){
 const [editors,setEditors]=useState([]),[loading,load]=useState(false),[switching,choose]=useState(null),[error,fail]=useState('')
 const [filter,search]=useState('')
 const mounted=useRef(false)
 const current=data.path, known=data.projects
 const active=data.tasks.some(t=>['running','queued'].includes(t.status))
 async function scan(){
   load(true);fail('')
   try{const r=await rpc('discover');if(mounted.current)setEditors(r.paths)}
   catch(e){if(mounted.current)fail(e.message)}
   finally{if(mounted.current)load(false)}
 }
 useEffect(()=>{mounted.current=true;scan();return()=>{mounted.current=false}},[])
 async function change(path){
   if(switching!==null||active)return
   choose(path);fail('')
   try{const next=await rpc('project',{path,from:current});update(next)}
   catch(e){if(mounted.current)fail(e.message)}
   finally{if(mounted.current)choose(null)}
 }
 const visible=path=>path!==current&&path.toLowerCase().includes(filter.trim().toLowerCase())
 const recent=known.filter(r=>visible(r.path))
 const available=editors.filter(p=>visible(p)&&!known.some(r=>r.path===p))
 const locked=switching!==null||active
 function projectRow({path,taskCount,version},fresh=false){
   const online=editors.includes(path)
   return <button className="ws-project" key={path} disabled={locked} onClick={()=>change(path)} title={path}>
     <span className={'ws-folder'+(online?' online':'')}>{online?<Box/>:<FolderOpen/>}</span>
     <span className="ws-col"><strong>{shortName(path)}</strong><span className="ws-path">{path}</span>
      <small>{online&&<b>Pipeline 就绪</b>}{version&&'Unity '+version}{!fresh&&(version?' · ':'')+taskCount+' 项任务'}</small></span>
     <span className="ws-action">{switching===path?<LoaderCircle className="spin"/>:<>{fresh?'连接':'切换'}<ArrowRight/></>}</span>
   </button>
 }
 return <>
   <div className="between title ws-title"><div><h1>项目管理</h1><p>按项目加载团队配置、资料与任务记录</p></div>
    <button className="primary" disabled={locked} onClick={openProject}><Plus/>添加项目</button></div>
   {error&&<div className="notice warning"><TriangleAlert/>{error}</div>}
   {active&&<div className="notice"><LoaderCircle className="spin"/>当前项目有任务运行中，结束后可切换。</div>}
   {current&&<section className="card ws-current">
    <div className="between"><div className="ws-current-title"><span className="ws-folder"><FolderOpen/></span>
    <div className="ws-col"><small>当前项目</small><h2>{shortName(current)}</h2></div></div>
    <button className="link" disabled={locked} onClick={()=>change('')}><Unplug/>断开项目</button></div>
    <p className="ws-path">{current}</p>
    <ProjectLinks {...{data,go,manage,hasDraft}}/>
   </section>}
   <div className="ws-head"><h3>我的项目</h3><button className="link" disabled={loading||locked} onClick={scan}>{loading?<LoaderCircle className="spin"/>:<ScanSearch/>}{loading?'正在检测…':'检测编辑器'}</button></div>
   {known.length+editors.length>4&&<label className="ws-search"><Search/><input placeholder="搜索项目名称或路径" value={filter} onChange={e=>search(e.target.value)}/></label>}
   {recent.length>0&&<div className="card ws-rows">{recent.map(r=>projectRow(r))}</div>}
   {available.length>0&&<><div className="ws-label">Unity CLI 发现的项目 · {available.length}</div>
     <div className="card ws-rows">{available.map(path=>projectRow({path},true))}</div></>}
   {!recent.length&&!available.length&&<div className="card empty ws-empty">{loading?<LoaderCircle className="spin"/>:<FolderOpen/>}
     <h3>{loading?'正在检测 Unity 编辑器':filter?'没有匹配的项目':current?'还没有其他项目':'连接第一个 Unity 项目'}</h3>
     {!loading&&!filter&&<><p>编辑器未启动时，也可以从磁盘添加已有的 Unity 项目。</p><button className="outline" onClick={openProject} disabled={locked}>输入项目路径</button></>}
   </div>}
   <button className="card ws-template" onClick={()=>manage('lead',true)}><span className="ws-folder"><Layers3/></span>
    <span className="ws-col"><strong>全局 Agent 模板</strong><small>新项目第一次连接时复制全部角色。修改模板不会影响已有项目。</small></span><ChevronRight/></button>
 </>
}

export function Records({data,roles,TaskList,go,Sheet,tasksChanged}){
 const [q,setQ]=useState(''),[role,setRole]=useState(''),[verdict,filter]=useState(''),[page,to]=useState(0)
 const [archived,archive]=useState(false)
 const [error,fail]=useState(''),[loaded,show]=useState(null),[tick,refresh]=useState(0)
 const stamp=data.desk.revision
 const active=data.tasks.filter(t=>['queued','running'].includes(t.status)).map(t=>t.id+t.status).join('/')
 const filters={role,verdict,archived,query:q}
 const scope=JSON.stringify([filters,tick])
 const key=JSON.stringify([data.path,scope,page,stamp,active])
 const result=loaded?.key===key?loaded:null
 const actions=useTaskActions({data,roles,Sheet,scope,items:result?.items,
   across:(page>0||result?.more)&&{source:'history',...filters},changed:async change=>{
   refresh(n=>n+1)
   await tasksChanged(change)
 }})
 useEffect(()=>{
   let live=true
   fail('')
   const timer=setTimeout(async()=>{
     try{
       const answer=await rpc('history',{path:data.path,...filters,offset:page*50})
       if(!live)return
       if(page&&!answer.items.length)to(0)
       else show({...answer,key})
     }
     catch(e){if(live)fail(e.message)}
   },q?180:0)
   return()=>{live=false;clearTimeout(timer)}
 },[key])
 return <>
   <div className="between title ws-title"><div><h1>任务记录</h1><p>{shortName(data.path)} · 含团队子任务</p></div><button className="outline" onClick={()=>go('create')}><Plus/>新任务</button></div>
   <div className="ws-filter"><label className="ws-search"><Search/><input aria-label="搜索任务" maxLength={140} placeholder="搜索任务内容" value={q} onChange={e=>{setQ(e.target.value);to(0)}}/></label>
   <div className="ws-doc-tabs record-scope" role="group" aria-label="按归档状态筛选">
     {[false,true].map(value=><button key={String(value)} aria-pressed={value===archived} onClick={()=>{archive(value);to(0)}}>{value?'已归档':'未归档'}</button>)}
   </div>
   <select aria-label="按上次验收结论筛选" value={verdict} onChange={e=>{filter(e.target.value);to(0)}}>
     <option value="">全部验收状态</option><option value="pending">待验收</option><option value="skipped">无需验收</option><option value="accepted">上次通过</option>
     <option value="changes">需修改</option><option value="insufficient">证据不足</option>
   </select>
   <select aria-label="按角色筛选" value={role} onChange={e=>{setRole(e.target.value);to(0)}}><option value="">全部角色</option>{Object.keys(roles).map(k=><option key={k} value={k}>{roles[k][0]}</option>)}</select>
   <button className="icon" onClick={()=>refresh(tick+1)} title="刷新任务记录"><RefreshCw/></button></div>
   {actions.bar}
   {error?<div className="notice warning">{error}</div>:!result?<div className="empty"><LoaderCircle className="spin"/></div>:!result.items.length?
     <div className="empty card"><Search/>{q||role||verdict?'没有匹配的任务':archived?'暂无已归档任务':'暂无未归档任务'}</div>:
     <TaskList items={result.items} checkbox={actions.checkbox}/>}
   {(page>0||result?.more)&&<div className="between"><button className="outline" disabled={!page} onClick={()=>to(page-1)}>上一页</button><small>第 {page+1} 页</small><button className="outline" disabled={!result?.more} onClick={()=>to(page+1)}>下一页</button></div>}
 </>
}
