import React,{useEffect,useState} from 'react'
import {LayoutGrid,History,BookOpen,SlidersHorizontal,GitBranch,CheckCheck,BrainCircuit,
  ScrollText,Network,Folders,Pin,PinOff,UsersRound,ChevronRight,ChevronLeft,Plus,
  ArrowUpRight,AudioLines,MessageCircleQuestion,ClipboardList,CircleCheck,Settings2,GitCompareArrows,LoaderCircle} from 'lucide-react'
import {rpc} from './bridge'
import {accessNames} from './agents'
import {OutcomeLine} from './review'
import {useTaskActions} from './task-actions'

const sections=[
  ['home','工作台',LayoutGrid,[]],
  ['history','任务',History,[['history','任务记录',History],['git','项目变更',GitBranch]]],
  ['knowledge','项目资料',BookOpen,[['knowledge','项目知识库',BookOpen],['inbox','待审核',CheckCheck],['memory','项目记忆',BrainCircuit],['rules','开发规范',ScrollText]]],
  ['agents','设置',SlidersHorizontal,[['agents','Agent 管理',SlidersHorizontal],['workflows','工作流模板',Network],['projects','项目管理',Folders]]]
]
const groupFor=page=>sections.find(([key,,,pages])=>key===page||pages.some(([p])=>p===page))||sections[['create','producer'].includes(page)?0:1]
const kinds={reply:['待回复','去回复',MessageCircleQuestion],plan:['待审核','审核清单',ClipboardList],review:['待验收','去验收',CheckCheck]}
export const todoCount=data=>Object.values(data.desk?.counts||{}).reduce((n,x)=>n+x,0)

export function Navigation({data,page,move,hasDraft,active}){
  const counts={home:todoCount(data),history:active,knowledge:data.candidateCount}
  return <nav aria-label="主导航">{sections.map(([key,label,Icon])=>
    <button key={key} aria-label={label} aria-current={groupFor(page)[0]===key?'page':undefined}
      className={groupFor(page)[0]===key?'current':''} onClick={()=>move(key)}>
      <Icon/>{label}{counts[key]>0&&<b className="desk-count">{counts[key]}</b>}
      {key==='knowledge'&&hasDraft&&<i title="资料未保存" className="ws-unsaved"/>}
    </button>)}</nav>
}

export function Sections({data,page,go}){
  const [,label,,pages]=groupFor(page)
  if(!pages.some(([key])=>key===page))return null
  return <div className="ws-doc-tabs desk-sections" role="group" aria-label={label}>
    {pages.filter(([key])=>key!=='inbox'||data.path).map(([key,title,Icon])=>
      <button key={key} aria-label={title} aria-pressed={page===key} onClick={()=>go(key)}>
        <Icon/>{title}{key==='inbox'&&data.candidateCount>0&&' · '+data.candidateCount}
      </button>)}
  </div>
}

export function Shortcuts({roles,pins,Icon,current,create,manage,open,indicators}){
  return <section className="desk-pins" aria-label="常用角色">
    <div className="caption">常用角色</div>
    {pins.map(k=><div className={'role-slot'+(current===k?' current':'')} key={k}>
      <button title={'新任务 · '+roles[k][0]+' Agent'} aria-label={roles[k][0]+' Agent'} onClick={()=>create(k)}>
        <Icon role={k} size={16}/><span className="ca-label">{roles[k][0]} Agent</span>{indicators(k)}
      </button>
      <button className="icon" title={'编辑'+roles[k][0]+' Agent'} onClick={()=>manage(k)}><Settings2/></button>
    </div>)}
    <button className="desk-all" onClick={open}><UsersRound/>全部角色<ChevronRight/></button>
  </section>
}

export function Directory({data,roles,visible,pins,Icon,go,manage,save}){
  const [busy,lock]=useState(false),[error,fail]=useState('')
  async function toggle(role,pinned){
    if(busy)return
    lock(true);fail('')
    try{save(await rpc('desk.pin',{path:data.path,role,pinned}))}
    catch(e){fail(e.message)}finally{lock(false)}
  }
  return <div className="desk-directory">
    <p>点角色新建独立对话。固定后可从侧栏直接派发。</p>
    {error&&<p role="alert" className="warning">{error}</p>}
    {visible.map(k=>{
      const label=roles[k][0]+' Agent',pinned=pins.includes(k),Mark=pinned?PinOff:Pin
      return <div key={k} className="desk-person">
        <button onClick={()=>go('create',k)} aria-label={'新建'+label+'任务'}>
          <Icon role={k}/><span><strong>{label}</strong><small>{roles[k][2]} · {accessNames[data.agents[k]?.access]}</small></span>
        </button>
        <button className="link" onClick={()=>go(k)}>对话<ArrowUpRight/></button>
        <button className="icon" title={'编辑'+label} onClick={()=>manage(k)}><Settings2/></button>
        <button className={'icon'+(pinned?' pinned':'')} aria-pressed={pinned} title={(pinned?'取消固定':'固定')+label}
          disabled={busy} onClick={()=>toggle(k,!pinned)}><Mark/></button>
      </div>
    })}
  </div>
}

export function DeskInbox({data,roles,go,filter,setFilter,time,Sheet,tasksChanged}){
  const {kind,offset}=filter
  const {counts,revision,resume}=data.desk
  const [result,put]=useState(null),[error,fail]=useState(''),[tick,retry]=useState(0)
  const key=JSON.stringify([data.path,kind,offset,revision,tick])
  useEffect(()=>{
    let active=true
    fail('')
    rpc('desk.list',{path:data.path,kind,offset}).then(r=>{
      if(!active)return
      if(offset&&r.total<=offset){setFilter({kind,offset:Math.floor(Math.max(0,r.total-1)/r.pageSize)*r.pageSize});return}
      put({...r,key})
    }).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[key])
  const page=result?.key===key?result:null
  const actions=useTaskActions({data,roles,Sheet,scope:kind,items:kind==='review'?page?.items:[],
    across:kind==='review'&&page&&page.total>page.pageSize&&{source:'review'},total:page?.selectable,changed:tasksChanged})
  return <section className="desk-inbox" aria-label="待我处理">
    <div className="between desk-head"><h1>待我处理</h1>
      <button className="primary" onClick={()=>go('create')}><Plus/>新任务</button>
    </div>
    {resume&&<button className="desk-resume" aria-label="继续上次任务" title={resume.prompt}
      onClick={()=>go(resume.role,resume.id,false,'tab'+resume.tab)}>
      <History/><strong>继续上次任务</strong><span>{resume.prompt.split(/[。\n]/,1)[0]||resume.prompt}</span>
      <small>{resume.status==='review'?'派发清单':['工作记录','文件变更','执行结果','任务验收'][resume.tab]}</small><ChevronRight/>
    </button>}
    <div className="desk-filter" role="group" aria-label="按待办类型筛选">
      {['',...Object.keys(kinds)].map(k=>{
        const title=k?kinds[k][0]:'全部'
        return <button key={k} aria-label={title} aria-pressed={kind===k} onClick={()=>setFilter({kind:k,offset:0})}>
          {title}<b>{k?counts[k]:todoCount(data)}</b>
        </button>
      })}
    </div>
    {actions.bar}
    <div className="card desk-queue">
      {error?<p role="alert" className="warning">{error}<button className="link" onClick={()=>retry(n=>n+1)}>重试</button></p>:
        !page?<div className="empty"><LoaderCircle className="spin"/></div>:
        !page.items.length?<div className="desk-clear"><CircleCheck/><div>
          <strong>{kind?'暂无'+kinds[kind][0]+'任务':'待办已清空'}</strong>
          <p>{kind?'切换到全部查看其他待办。':'Agent 的问题、派发与返工清单、待验收交付会显示在这里。'}</p>
        </div></div>:page.items.map(row=>{
          const [label,action,Icon]=kinds[row.kind]
          const take=row.pair&&String.fromCharCode(65+row.pair.index)
          const title=row.edition?row.prompt.replace(/^第 \d+ 版 · /,'').split(/[。\n]/,1)[0]||row.prompt:row.prompt
          return <div key={row.id} className={'desk-item '+row.kind+(take?' paired':'')}>
            {kind==='review'&&actions.checkbox(row)}
            <button className="desk-open" onClick={()=>go(row.role,row.id,false,row.rework?'draft':row.kind)}>
              <span className="desk-kind"><Icon/>{label}</span>
              <span className="desk-text"><strong title={row.question||row.prompt}>{row.question||title}</strong>
                <OutcomeLine task={data.tasks.find(t=>t.id===row.id)||row} verifying={row.verifying}/>
                <small>{roles[row.role]?.[0]||row.role} Agent{row.edition&&' · 第 '+row.edition+' 版'} · {row.rework?'返工草稿 · ':row.reviewDraft?'验收草稿 · ':''}{row.question?row.prompt:time(row.updated||row.created,true)}</small>
              </span>
              <span className="desk-action">{row.rework?'审核返工':row.reviewDraft?'继续验收':action}<ChevronRight/></span>
            </button>
            {take&&<div className="desk-take">
              <AudioLines/><span>原版 {take}<small>{row.pair.durationMs} ms</small></span>
              <button className="link" onClick={()=>go(row.role,row.id,false,'source')}>基于 {take} 修改<ArrowUpRight/></button>
            </div>}
            {row.edition>1&&!row.rework&&<div className={take?'desk-take':'desk-compare'}>
              {take&&<><AudioLines/><span>{take} 精修版<small>{row.pair.durationMs} ms</small></span></>}
              <button className="link" onClick={()=>go(row.role,row.id,false,'compare')}><GitCompareArrows/>版本对比</button>
            </div>}
          </div>
        })}
    </div>
    {page&&page.total>page.pageSize&&<div className="desk-pager">
      <button className="icon" title="上一页" disabled={!offset} onClick={()=>setFilter({kind,offset:offset-page.pageSize})}><ChevronLeft/></button>
      <small>{Math.floor(offset/page.pageSize)+1} / {Math.ceil(page.total/page.pageSize)}</small>
      <button className="icon" title="下一页" disabled={offset+page.pageSize>=page.total} onClick={()=>setFilter({kind,offset:offset+page.pageSize})}><ChevronRight/></button>
    </div>}
    {!!data.candidateCount&&<button className="desk-candidates" onClick={()=>go('inbox')}>
      <BookOpen/>另有 {data.candidateCount} 条知识候选待审核<ChevronRight/></button>}
  </section>
}

export function NewTask({roles,visible,role,route,select,Icon,go,disabled,folder,children}){
  return <>
    <div className="between title desk-new"><h1>新任务</h1>
      <button className="link" onClick={()=>go('home')}>返回工作台<ArrowUpRight/></button>
    </div>
    <section className="card desk-create">
      <div className="desk-route">
        <Icon role={role}/>
        <label>交给谁<select className="wf-select" value={route} disabled={disabled} onChange={e=>select(e.target.value)}>
          <option value="plan">主控拆解 · 先审核再派发</option>
          <optgroup label="直接派发">{visible.map(k=><option key={k} value={k}>直接交给{roles[k][0]} Agent</option>)}</optgroup>
          <optgroup label="其他工作流"><option value="team">团队协作 · 固定五阶段只读</option></optgroup>
        </select></label>
        <button className="link" onClick={()=>go(role)}>角色对话<ArrowUpRight/></button>
      </div>
      <div className="desk-scope"><span>工作目录</span><code>{folder}</code></div>
      {children}
    </section>
  </>
}
