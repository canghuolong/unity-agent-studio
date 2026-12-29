import React,{useEffect,useState} from 'react'
import {BookOpen,ClipboardCheck,Lightbulb,ChevronRight,Inbox,Check,X,ShieldCheck} from 'lucide-react'
import {rpc} from './bridge'
import {prepareVisual,SourceLink} from './review'

import {MemoryPicker} from './memory'
import {ProjectRoles} from './custom-agents'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
const roleNames={lead:'主控',design:'策划',code:'程序',art:'美术',audio:'音效',test:'测试',review:'审查'}
const roleKeys=Object.keys(roleNames)
export function RoleScope({value=[],change}){
  const ids=[...new Set([...Object.keys(React.useContext(ProjectRoles)),...value])]
  function toggle(key){
    const selected=value.includes(key)?value.filter(k=>k!==key):[...value,key]
    change(selected.length===ids.length?[]:selected)
  }
  return <div className="wf-scope" role="group" aria-label="适用角色">
    <strong>适用角色</strong>
    <button className="wf-choice" aria-pressed={!value.length} onClick={()=>change([])}>全部</button>
    {ids.map(k=><button className="wf-choice" aria-pressed={value.includes(k)} key={k} onClick={()=>toggle(k)}>{nameOf(k)}</button>)}
  </div>
}
export function TaskSetup({prompt,data,role,planning,following,team,includeAudio,options,apply,close,Sheet}){
  const [value,set]=useState(options), [doc,load]=useState(),[err,fail]=useState(''),[query,search]=useState('')
  const [reading,wait]=useState(false),[pictureError,invalidImage]=useState('')
  const visualRole=role==='art'||role==='review'
  const paired=role==='art'&&!!value.visual&&!!value.independent
  const canPair=!data.path||['art','review'].every(k=>data.agents[k]?.access!=='isolated')
  const members=(team?roleKeys.filter(k=>k!=='audio'||includeAudio):paired?['art','review']:[role]).filter(k=>data.agents[k]?.access!=='isolated')
  const attached=!!data.path&&members.length>0
  useEffect(()=>{
    if(!attached)return
    let active=true
    rpc('context.get',{path:data.path}).then(r=>{if(active)load(r)}).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[data.path,attached])
  const entries=doc?.entries.filter(e=>e.enabled&&(!e.roles||
    (paired?members.every(r=>e.roles.includes(r)):e.roles.some(r=>members.includes(r)))))||[]
  const possible=entries.map(e=>e.id)
  const ids=value.knowledgeIds?.filter(id=>possible.includes(id))||possible
  const criteria=(value.lines||'').split('\n').map(t=>t.trim()).filter(Boolean)
  const invalid=criteria.length>10||criteria.some(s=>s.length>180)||new Set(criteria).size!==criteria.length
  function edit(patch){set(prev=>({...prev,...patch}))}
  function toggle(id){edit({knowledgeIds:ids.includes(id)?ids.filter(k=>k!==id):[...ids,id]})}
  async function choosePicture(e){
    const file=e.target.files[0]
    if(!file)return
    e.target.value=''
    wait(true);invalidImage('')
    edit({visual:undefined})
    try{edit({visual:await prepareVisual(file),verifyEntries:true})}
    catch(error){invalidImage(error.message)}
    finally{wait(false)}
  }
  return <Sheet title="知识与验收" onClose={close}>
    <div className="wf-form">
      <label htmlFor="wf-criteria"><ClipboardCheck/>验收标准</label>
      <textarea id="wf-criteria" rows="3" value={value.lines||''} onChange={e=>edit({lines:e.target.value})}
        placeholder={'每行一条，例如\n点击按钮后只触发一次音效\n切换场景后不会重复播放'}/>
      <small>最多 10 条，每条 180 字。留空时按任务要求验收。</small>
      {invalid&&<p role="alert" className="warning">请检查条数、长度和重复的验收标准。</p>}
      {visualRole&&<div className="wf-visual">
        <div className="between">
          <strong>画面核对 <small>可选 · PNG / JPEG</small></strong>
          <label className="wf-upload">{reading?'正在准备…':value.visual?'替换截图':'选择截图'}
            <input type="file" aria-label="选择审图截图" accept="image/png,image/jpeg" disabled={reading} onChange={choosePicture}/>
          </label>
        </div>
        {pictureError&&<p role="alert" className="warning">{pictureError}</p>}
        {value.visual&&<>
          <div className="wf-visual-row"><img alt="将随任务发送的画面" src={'data:'+value.visual.mime+';base64,'+value.visual.base64}/>
            <div><small>确认发送后会把此预览交给 Codex，保留为验收依据。请先检查清晰度和敏感信息。</small>
              <button className="link" onClick={()=>edit({visual:undefined,independent:false})}>移除截图</button></div>
          </div>
          {role==='art'&&!following&&<>
            <label className="wf-tick"><input type="checkbox" checked={paired} disabled={!canPair&&!paired}
              onChange={e=>edit({independent:e.target.checked})}/>审查 Agent 独立复核</label>
            <small>{!canPair?'独立复核要求两位角色均可只读访问项目，或切换到独立空间。':paired?'分别发起 2 次只读请求，仅带入共同适用的知识。两份结论独立生成。':'勾选后审查和美术分别读图，使用两次请求额度。'}</small>
          </>}
        </>}
      </div>}
      {attached?<><div className="between wf-heading"><strong><BookOpen/>本次引用 · {ids.length} / {possible.length}{doc&&' · v'+doc.revision}</strong>
        <div className="row"><button className="link" onClick={()=>edit({knowledgeIds:undefined})}>全部可用</button>
          <button className="link" onClick={()=>edit({knowledgeIds:[]})}>清空</button></div></div>
        {entries.length>0&&<input type="search" aria-label="查找可用知识" value={query} onChange={e=>search(e.target.value)} placeholder="搜索标题、ID 或 Markdown 路径"/>}
        <div className="wf-pick">
          {entries.filter(e=>[e.title,e.id,...e.sources||[]].join(' ').toLowerCase().includes(query.trim().toLowerCase())).map(e=>
            <div className="wf-pick-row" key={e.id}><label className="wf-tick">
              <input type="checkbox" checked={ids.includes(e.id)} onChange={()=>toggle(e.id)}/>
              <span>{e.title}<small>{e.id}{e.sources?.map(s=><span key={s}> · {s}</span>)}</small></span>
            </label><SourceLink entry={e} revision={doc.revision} path={data.path} Sheet={Sheet}/></div>)}
          {!entries.length&&<p>{doc?'没有适用于当前角色的启用条目。':'正在载入项目资料…'}</p>}
        </div>
        <p>所选知识按角色范围分发，开发规范仍会带入。团队成员会共享阶段结论。</p>
        <label className="wf-tick"><input type="checkbox" disabled={!ids.length} checked={!!value.verifyEntries&&!!ids.length} onChange={e=>edit({verifyEntries:e.target.checked})}/>按知识条目逐条验收</label>
        <MemoryPicker {...{data,role,team,paired,prompt}} checked={value.useMemory??!!data.memorySettings?.recall} change={useMemory=>edit({useMemory})}/>
        {!planning&&<><label className="wf-tick"><input type="checkbox" checked={!!value.learn} onChange={e=>edit({learn:e.target.checked})}/>允许 Agent 提出知识候选</label>
        <small>候选留在本机，只有你审核批准后才会写入知识库。</small></>}
      </>:<p>独立目录不加载项目资料。</p>}
      {err&&<p role="alert" className="warning">{err}</p>}
      <div className="right">
        {!following&&Object.keys(options).length>0&&<button className="link" onClick={()=>{set({});invalidImage('')}} disabled={reading}>重置本次设置</button>}
        <button onClick={close}>取消</button>
        <button className="primary" disabled={invalid||reading||(attached&&!doc)||(paired&&!canPair)}
          onClick={()=>apply({lines:criteria.join('\n'),criteria,...(value.visual&&{visual:value.visual,independent:paired}),...(attached&&{
            contextToken:doc.token,contextRevision:doc.revision,useMemory:paired?false:value.useMemory,
            knowledgeIds:following||value.knowledgeIds?ids:undefined,learn:!!value.learn,verifyEntries:!!ids.length&&!!value.verifyEntries
          })})}>应用本次设置</button></div>
    </div>
  </Sheet>
}

export function Propose({t,Sheet,close,finish}){
  const [title,name]=useState(''),[body,content]=useState(''),[evidence,note]=useState(''),[busy,wait]=useState(false),[error,fail]=useState('')
  async function send(){
    wait(true)
    try{await rpc('context.propose',{path:t.path,id:t.id,title,body,evidence});finish()}
    catch(e){fail(e.message);wait(false)}
  }
  return <Sheet title="提为知识候选" onClose={close}>
    <div className="wf-form">
      <p>来源任务 · {nameOf(t.role)} · {t.prompt.slice(0,90)}</p>
      <label>候选标题<input value={title} maxLength={80} onChange={e=>name(e.target.value)}/></label>
      <label>候选正文<textarea value={body} maxLength={4000} rows={4} onChange={e=>content(e.target.value)} placeholder="写出可以在后续任务中复用的规则或经验"/></label>
      <label>提议证据<textarea value={evidence} maxLength={1200} rows={2} onChange={e=>note(e.target.value)} placeholder="填写依据、复现步骤或验证结果"/></label>
      <p>提交后进入本机待审核列表。批准前不会带入新任务。</p>
      {error&&<p role="alert" className="warning">{error}</p>}
      <div className="right"><button onClick={close}>取消</button><button className="primary" disabled={busy||![title,body,evidence].every(v=>v.trim())} onClick={send}>提交候选</button></div>
    </div>
  </Sheet>
}

function Decision({item,doc,dirty,go,done,Sheet}){
  const [roles,setRoles]=useState([item.role]),[title,name]=useState(item.title),[body,content]=useState(item.body)
  const [note,comment]=useState(''),[error,fail]=useState(''),[busy,wait]=useState(false),[decision,show]=useState('')
  async function decide(){
    wait(true);fail('')
    try{
      const result=await rpc('context.review',{id:item.id,path:item.path,token:doc.token,revision:doc.revision,decision,title,body,note,roles})
      done(decision==='approve'?result:null)
    }catch(e){fail(e.message);show('');wait(false)}
  }
  const approve=decision==='approve'
  return <div className="wf-form card wf-decision">
    <div className="between"><span><Lightbulb/> {nameOf(item.role)} · {new Date(item.created).toLocaleString('zh-CN')}</span>
      <button className="link" onClick={()=>go(item.role,item.taskId)}>来源任务<ChevronRight/></button></div>
    <label>候选标题<input value={title} maxLength={80} onChange={e=>name(e.target.value)}/></label>
    <label>候选正文<textarea rows="4" value={body} maxLength={4000} onChange={e=>content(e.target.value)}/></label>
    <div className="wf-evidence"><strong>提议证据</strong><p>{item.evidence}</p></div>
    {!!item.sources?.length&&<div className="wf-evidence"><strong>入库时关联的 Markdown 引用</strong>
      {item.sources.map(source=><p key={source}>{source}</p>)}</div>}
    <RoleScope value={roles} change={setRoles}/>
    <input aria-label="审核说明" placeholder="审核说明（可选）" value={note} maxLength={500} onChange={e=>comment(e.target.value)}/>
    {dirty&&<p className="warning">知识库还有草稿，请先保存或撤销再批准。</p>}
    {error&&<p className="notice warning" role="alert">{error}</p>}
    <div className="right"><button disabled={busy} onClick={()=>show('reject')}><X/>驳回</button>
      <button className="primary" disabled={busy||dirty||!title.trim()||!body.trim()} onClick={()=>show('approve')}><Check/>批准并启用</button>
    </div>
    {decision&&<Sheet title={approve?'确认批准知识':'驳回候选'} onClose={()=>show('')}>
      <p>「{title}」</p>
      {approve?<><p>将正文、来源任务和提议证据保存到{doc.sourceFile?'开发版副本':'项目知识库'}。新任务按所选角色加载正文。</p>
        <p>{roles.length?roles.map(k=>nameOf(k)).join('、'):'全部角色'} · {doc.file}</p></>:<p>驳回后只保留审核记录，不会启用此候选。</p>}
      <div className="right"><button disabled={busy} onClick={()=>show('')}>取消</button>
        <button className="primary" disabled={busy} onClick={decide}>{approve?'确认启用':'确认驳回'}</button></div>
    </Sheet>}
  </div>
}
export function InboxPage({initialId,path,go,dirty,Sheet,apply,count}){
  const [store,set]=useState(null),[error,fail]=useState(''),[notice,report]=useState(''),[id,select]=useState(initialId||'')
  async function refresh(){
    try{
      const [doc,{items}]=await Promise.all([rpc('context.get',{path}),rpc('context.candidates',{path})])
      set({doc,items});fail('');count(items.filter(x=>x.status==='pending').length)
    }catch(e){fail(e.message)}
  }
  useEffect(()=>{refresh()},[path])
  const pending=store?.items.filter(r=>r.status==='pending')||[]
  const past=store?.items.filter(r=>r.status!=='pending')||[]
  const current=pending.find(r=>r.id===id)||pending[0]
  return <>
    <div className="between title"><div><h1>知识审核</h1><p>待审核 {pending.length} 条 · 候选仅保存在当前工作台</p></div>
      <button className="outline" onClick={refresh}>重新加载</button></div>
    {notice&&<div role="status" className="notice"><ShieldCheck/>{notice}</div>}
    {error&&<p role="alert" className="notice warning">{error}</p>}
    {current?<div className="wf-inbox">
      <div className="card wf-queue">{pending.map(item=><button key={item.id} aria-pressed={item.id===current.id}
        onClick={()=>select(item.id)}><strong>{item.title}</strong><small>{nameOf(item.role)} · {new Date(item.created).toLocaleDateString('zh-CN')}</small></button>)}</div>
      <Decision key={current.id} item={{...current,path}} doc={store.doc} Sheet={Sheet} dirty={dirty} go={go} done={doc=>{
        if(doc)apply(doc)
        report(doc?'已批准并启用，新任务将按角色读取。':'已驳回，知识库未更改。')
        set(null);refresh()
      }}/>
    </div>:store&&<div className="card empty"><Inbox/><strong>暂无待审核候选</strong><p>可从已完成的任务提名知识，或在发送前允许 Agent 提出候选。</p></div>}
    {!!past.length&&<section className="card wf-history"><h3>最近审核</h3>{past.map(row=>
      <button key={row.id} disabled={row.sourceDeleted} onClick={()=>go(row.role,row.taskId)}
        title={row.sourceDeleted?'来源任务已删除':'查看来源任务'}>
        <span>{row.status==='approved'?'已批准':'已驳回'}</span><strong>{row.title}</strong>
        <small>{row.note||nameOf(row.role)} · {new Date(row.reviewed).toLocaleDateString('zh-CN')}</small>
        {row.sourceDeleted?<small>来源任务已删除</small>:<ChevronRight/>}</button>
    )}</section>}
  </>
}
