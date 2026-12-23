import React,{useState as use} from 'react'
import {ArrowUpRight,Check,ChevronRight,ClipboardList,GitFork,Plus,Save,Send,TriangleAlert,X} from 'lucide-react'
import {accessChoices,checkedTasks,nameOf,workers} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {promptTargets,taskLimit} from '../plugins/unity-agent-studio/lib/parallel.mjs'
import {rpc} from './bridge'
import {ParallelBar} from './parallel'

const accessNames={full:'完全权限',write:'项目写入',read:'只读项目',isolated:'独立目录'}
const statusNames={running:'执行中',queued:'排队中',done:'已交付',failed:'执行失败',stopped:'已停止'}
const decisions={pass:'建议通过',fail:'需修改',insufficient:'证据不足'}
const accessLabel=(v,path)=>v==='read'&&!path?'独立目录':accessNames[v]
const initial=(row,agents)=>{
  const access=accessChoices(agents[row.role].access)[0]
  return {task:'',criterion:'',dependsOn:[],access,...(row.role==='audio'&&{renderAudio:true}),...row}
}
function overlap(rows,data){
  if(!data.parallelFullAccess)return ''
  const targets=new Map()
  for(const row of rows.filter(r=>r.access==='full')){
    for(const [key,path] of promptTargets(row.task,data.path||data.scratch)){
      const other=targets.get(key)
      if(other)return nameOf(other)+'和'+nameOf(row.role)+' Agent 都涉及 '+path
      targets.set(key,row.role)
    }
  }
  return ''
}

export function PendingPlans({plans,go}){
  if(!plans.length)return null
  return <div className="dp-pending">{plans.map(plan=>
    <button key={plan.id} onClick={()=>go('lead',plan.id)}>
      <ClipboardList/><strong>审核清单</strong><span>{plan.prompt}</span><ChevronRight/>
    </button>)}</div>
}

function Assignment({row,others,agents,project,path,patch,remove,Icon}){
  const {role,task,access,criterion,dependsOn}=row
  const name=nameOf(role),profile=agents[role]
  const choices=accessChoices(profile.access)
  return <section className="dp-assignment">
    <div className="dp-row">
      <Icon role={role} size={16}/><strong>{name} Agent</strong>
      <small>{profile.model||'默认模型'} · 配置 v{profile.revision}</small>
      <select className="wf-select" aria-label={name+'本次权限'} value={access} onChange={e=>patch({access:e.target.value})}>
        {!choices.includes(access)&&<option disabled value={access}>请重选权限</option>}
        {choices.map(item=><option key={item} value={item} disabled={item==='write'&&(!project?.git?.writable||!project?.forceText)}>{accessLabel(item,path)}</option>)}
      </select>
      <button className="icon" title={'移除'+name} aria-label={'移除'+name} onClick={remove}><X/></button>
    </div>
    <div className="dp-fields">
      <label>任务内容<textarea rows={2} placeholder="明确交付物和涉及的文件" aria-label={name+'任务内容'} value={task} maxLength={2000} onChange={e=>patch({task:e.target.value})}/></label>
      <label>验收标准<input placeholder="一条可核验的标准" aria-label={name+'验收标准'} value={criterion} maxLength={160} onChange={e=>patch({criterion:e.target.value})}/></label>
    </div>
    <div className="dp-deps">
      {others.length>0&&<><span>等待交付</span>{others.map(({role:r})=>
        <label key={r}><input type="checkbox" aria-label={name+'等待'+nameOf(r)} checked={dependsOn.includes(r)}
          onChange={e=>patch({dependsOn:e.target.checked?[...dependsOn,r]:dependsOn.filter(k=>k!==r)})}/>{nameOf(r)}</label>)}
        {!dependsOn.length&&<small>可独立执行</small>}</>}
      {role==='audio'&&<label className="dp-wave"><input type="checkbox" checked={row.renderAudio} onChange={e=>patch({renderAudio:e.target.checked})}/>生成 WAV</label>}
    </div>
  </section>
}

export function PlanEditor({task,data,draft,edit,refresh,parallel,Icon}){
  const {dispatch}=task
  const {agents,project,path}=data
  const [working,lock]=use(''),[error,fail]=use(''),[saved,mark]=use(false),[cancel,confirmCancel]=use(false)
  // A refresh from another window must never silently turn a visible
  // read-only assignment into a full access assignment.
  const current={agents,branch:project?.git?.branch,token:data.context?.token}
  const [checked,keep]=use(()=>draft?.checked||current)
  const rows=draft?.rows||dispatch.tasks.map(row=>initial(row,checked.agents))
  const outdated=current.branch!==checked.branch||current.token!==checked.token||
    ['lead',...rows.map(row=>row.role)].some(role=>agents[role].revision!==checked.agents[role].revision)
  function recheck(){
    const updated=rows.map(row=>{
      const choices=accessChoices(agents[row.role].access)
      return choices.includes(row.access)?row:{...row,access:choices.includes('read')?'read':'isolated'}
    })
    keep(current)
    edit({version:dispatch.version,rows:updated,checked:current})
    mark(false);fail('')
  }
  const missing=workers.filter(role=>!rows.some(r=>r.role===role))
  const stale=draft&&draft.version!==dispatch.version
  const conflict=overlap(rows,data)
  const full=rows.some(r=>r.access==='full')
  const writing=rows.some(r=>r.access==='write')
  const leadBusy=parallel.active.some(t=>t.role==='lead'||t.team)
  const change=next=>{
    fail('');mark(false);confirmCancel(false)
    edit({version:draft?.version??dispatch.version,rows:next,checked})
  }
  let problem=''
  try{checkedTasks(rows,agents)}catch(e){problem=e.message}
  const blocked=outdated?'':problem||data.issue||(!data.codex.available?'Codex 暂不可用':'')||
    (writing&&(!project?.git.writable||!project.forceText)?'普通写入不可用，请选择只读或检查分支、工作区和 Force Text。':'')||
    (leadBusy?'主控忙，请等当前主控任务结束后派发。':'')
  async function action(name){
    if(working||stale||outdated&&name==='approve')return
    lock(name);fail('');mark(false)
    try{
      const request={id:task.id,path,version:dispatch.version,tasks:rows}
      if(name==='approve')Object.assign(request,{approved:true,branch:project?.git?.branch,parallel:data.parallelFullAccess,
        contextToken:data.context?.token,revisions:Object.fromEntries(Object.entries(agents).map(([key,p])=>[key,p.revision]))})
      await rpc('dispatch.'+name,request)
      await refresh()
      edit(null)
      mark(name==='save')
    }catch(e){fail(e.message)}finally{lock('')}
  }
  return <div className="dp-panel">
    <section className="card dp-heading">
      <div className="dp-row"><GitFork/><h2>审核派发清单</h2><span className="status review"><i/>待审核</span></div>
      <h3>{task.prompt}</h3>
      <p>{dispatch.summary||dispatch.notice}</p>
      {!!dispatch.criteria.length&&<div className="dp-original">整体验收 · {dispatch.criteria.join(' / ')}</div>}
      <ParallelBar data={data} {...parallel} live sending={!!working}/>
      <small>最多 {taskLimit} 个角色并行。未勾选前置任务即可独立执行。普通写入独占工作区。{!data.parallelFullAccess&&'完全权限任务将依次执行。'}</small>
    </section>
    <fieldset disabled={!!working||stale} className="card dp-editor">
      {rows.map(row=><Assignment key={row.role} {...{row,agents,project,path,Icon}} others={rows.filter(r=>r!==row)}
        patch={fields=>change(rows.map(r=>r===row?{...r,...fields}:r))}
        remove={()=>change(rows.filter(r=>r!==row).map(r=>({...r,dependsOn:r.dependsOn.filter(k=>k!==row.role)})))}/>)}
      {!!missing.length&&<div className="dp-add"><small>添加角色</small>{missing.map(role=>
        <button className="option" key={role} aria-label={'添加'+nameOf(role)} onClick={()=>change([...rows,initial({role},agents)])}><Plus/>{nameOf(role)}</button>)}</div>}
    </fieldset>
    <section className="card dp-confirm">
      <div className="dp-row"><strong>{rows.length} 个任务 · 主控只读汇总</strong><small>预计再调用 Codex {rows.length+1} 次</small></div>
      <p>每个角色按自身配置读取适用知识。前置交付将分享给依赖它的角色，主控收到各项结果并给出验收建议。最终由你确认。</p>
      {full&&!data.fullAccessUsed&&<p className="am-risk">首次使用完全权限 · 可访问工作目录外的文件、执行命令和联网。</p>}
      {full&&project?.git?.reason&&<p className="am-risk">{project.git.reason}。完全权限仍可派发，请保留已有改动。</p>}
      {conflict&&<p className="am-risk" role="status"><TriangleAlert/> 文件冲突提醒 · {conflict}。可继续派发或添加依赖。</p>}
      {outdated&&!stale&&<div role="alert" className="notice warning">角色、分支或知识库有更新，请复查。已有只读选择会保留。
        <button className="link" disabled={!!working} onClick={recheck}>核对最新设置</button></div>}
      {blocked&&<p role="alert" className="warning">{blocked}</p>}
      {stale&&<div className="notice warning">清单已在别处更新。<button className="link" onClick={()=>edit(null)}>改用已保存版本</button></div>}
      {error&&<p role="alert" className="warning">{error} <button className="link" onClick={refresh}>重新载入</button></p>}
      {saved&&<p className="dp-ok" role="status"><Check/> 草稿已保存，尚未派发。</p>}
      <div className="dp-actions">
        {cancel?<><button className="stop" disabled={!!working} onClick={()=>action('cancel')}>确认放弃</button>
          <button className="link" onClick={()=>confirmCancel(false)}>继续审核</button></>:
          <button className="link" disabled={!!working||stale} onClick={()=>confirmCancel(true)}>放弃清单</button>}
        <button className="outline" disabled={!!working||!!problem||!!stale} onClick={()=>action('save')}><Save/>保存草稿</button>
        <button className="primary" disabled={!!working||!!blocked||parallel.saving||!!stale||outdated} onClick={()=>action('approve')}>
          <Send/>{working==='approve'?'派发中…':'一键派发'}</button>
      </div>
    </section>
  </div>
}

export function DispatchProgress({task,all,go,Icon}){
  const {phase,tasks,approvedAt}=task.dispatch
  if(!approvedAt)return <p>{phase==='planning'?'正在只读拆解，审核后才会派发。':'清单尚未派发。'}</p>
  const done=tasks.filter(r=>r.status==='done').length
  return <div className="dp-progress">
    <div className="dp-row">
      <h3>{phase==='complete'?'主控验收建议':phase==='summarizing'?'主控正在汇总':'派发进度'}</h3>
      <small>{done} / {tasks.length} 已交付</small>
    </div>
    {task.dispatch.conclusion&&<div className="dp-summary">{task.dispatch.conclusion}</div>}
    {tasks.map(row=>{
      const name=nameOf(row.role),brief=all.find(t=>t.id===row.id)
      return <div key={row.id} className="dp-delivery">
        <div className="dp-row">
          <Icon role={row.role} size={16}/><strong>{name} Agent</strong>
          <small>{accessLabel(row.executedAccess||row.access,task.path)}</small>
          <span className={'dp-state '+(row.decision||row.status)}>{brief?.awaitingReply?'等待回复':decisions[row.decision]||statusNames[row.status]}</span>
          <button className="link" aria-label={'查看'+name+'任务'} onClick={()=>go(row.role,row.id)}>查看任务<ArrowUpRight/></button>
        </div>
        <p>{row.task}</p>
        <small>验收 · {row.criterion}{row.dependsOn.length?'　等待 '+row.dependsOn.map(nameOf).join('、'):''}</small>
        {(brief?.hasConflicts||row.conflicts?.length>0)&&<div className="am-risk">文件冲突提醒 · {row.conflicts?.[0]?.path||'请查看成员工作记录'}</div>}
        {(row.evidence||row.error)&&<div className="dp-note">{row.evidence||row.error}</div>}
      </div>
    })}
  </div>
}
