import React,{useState as use} from 'react'
import {ArrowUpRight,Check,GitFork,Plus,RefreshCw,Save,Send,TriangleAlert,X} from 'lucide-react'
import {accessChoices,architectureDependenciesIssue,canAddWorker,checkedTasks,nameOf,withArchitect,workerIds} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {architectureImpact} from '../plugins/unity-agent-studio/lib/architecture-impact.mjs'
import {shouldRequireArchitect} from '../plugins/unity-agent-studio/lib/architecture.mjs'
import {assignment,draftGoal,outputFor,suggestOutputs,validateOriginal} from '../plugins/unity-agent-studio/lib/goals.mjs'
import {GoalFields,GoalSummary,GoalType,cleanGoal,goalIssue,kindLabels} from './goal'
import {promptTargets,taskLimit} from '../plugins/unity-agent-studio/lib/parallel.mjs'
import {rpc} from './bridge'
import {prepareVisual} from './review'
import {DependencyGraph,SaveWorkflow} from './workflows'
import {ParallelBar} from './parallel'

const accessNames={full:'完全权限',write:'项目写入',read:'只读项目',isolated:'独立目录'}
const statusNames={running:'执行中',queued:'排队中',done:'已交付',failed:'执行失败',stopped:'已停止'}
const decisions={pass:'建议通过',fail:'需修改',insufficient:'证据不足'}
const assessment={pass:'可实施',blocked:'有阻塞',insufficient:'依据不足'}
const accessLabel=(v,path)=>v==='read'&&!path?'独立目录':accessNames[v]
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

function Overview({rows,path,Icon}){
  return <section className="card dp-overview" aria-label="成员和交付">
    {rows.map(row=><article className="dp-brief" key={row.role}>
      <div className="dp-row">
        <Icon role={row.role} size={16}/><strong>{nameOf(row.role)} Agent</strong>
        <small>{kindLabels[row.kind]}</small>
        <small>{row.dependsOn.length?'等待'+row.dependsOn.map(nameOf).join('、'):'可独立执行'}</small>
        {row.role==='audio'&&<small>{row.renderAudio?'生成 WAV':'不合成 WAV'}</small>}
        <b className={['write','full'].includes(row.access)?'am-risk':''}>{accessLabel(row.access,path)}</b>
      </div>
      <p>{row.task}</p>
      <small>验收 · {row.criterion}</small>
    </article>)}
  </section>
}

function Assignment({row,others,agents,project,path,patch,remove,Icon,output}){
  const {role,task,access,criterion,dependsOn}=row
  const name=nameOf(role),profile=agents[role]||{model:'已归档',revision:'—',access:'read'}
  const choices=accessChoices(profile.access)
  return <section className="dp-assignment">
    <div className="dp-row">
      <Icon role={role} size={16}/><strong>{name} Agent</strong>
      <small>{profile.model||'默认模型'} · 配置 v{profile.revision}</small>
      <GoalType label={name+'职责'} value={row.kind} disabled={role==='architect'} change={kind=>patch({kind})}/>
      <select className="wf-select" aria-label={name+'本次权限'} value={access} disabled={!!output||role==='architect'} onChange={e=>patch({access:e.target.value})}>
        {!choices.includes(access)&&<option disabled value={access}>请重选权限</option>}
        {choices.map(item=><option key={item} value={item} disabled={item==='write'&&(!project?.git?.writable||!project?.forceText)}>{accessLabel(item,path)}</option>)}
      </select>
      <button className="icon" title={'移除'+name} aria-label={'移除'+name} onClick={remove}><X/></button>
    </div>
    <div className="dp-fields">
      <label>任务内容<textarea id={'assignment-'+role} rows={2} placeholder="明确交付物和范围" aria-label={name+'任务内容'} value={task} maxLength={2000} onChange={e=>patch({task:e.target.value})}/></label>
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

export function PlanEditor({Sheet,task,data,draft,edit,refresh,parallel,Icon}){
  const {dispatch}=task
  const {agents,project,path}=data
  const [editing,expand]=use(()=>!!draft||!dispatch.tasks.length||!!dispatch.notice)
  const [memory,recall]=use(!!data.memorySettings?.recall)
  const [working,lock]=use(''),[error,fail]=use(''),[saved,mark]=use(false),[cancel,confirmCancel]=use(false)
  // A refresh from another window must never silently turn a visible
  // read-only assignment into a full access assignment.
  const current={agents,branch:project?.git?.branch,token:data.context?.token}
  const [checked,keep]=use(()=>draft?.checked||current)
  const goal=draft?.goal||suggestOutputs(task.goal||draftGoal({prompt:task.prompt,criteria:dispatch.criteria,rows:dispatch.tasks}),dispatch.tasks)
  const reviewed=cleanGoal(goal)
  const rows=draft?.rows||dispatch.tasks.map(row=>assignment(row,checked.agents,goal,!!dispatch.workflow))
  const outdated=current.branch!==checked.branch||current.token!==checked.token||
    ['lead',...rows.map(row=>row.role)].some(role=>agents[role]?.revision!==checked.agents[role]?.revision)
  function recheck(){
    const updated=rows.map(row=>{
      const choices=accessChoices(agents[row.role]?.access)
      return choices.includes(row.access)?row:{...row,access:choices.includes('read')?'read':'isolated'}
    })
    keep(current)
    edit({version:dispatch.version,rows:updated,goal,checked:current})
    mark(false);fail('')
  }
  const missing=workerIds(agents).filter(role=>canAddWorker(rows,role))
  const stale=draft&&draft.version!==dispatch.version
  const conflict=overlap(rows,data)
  const full=rows.some(r=>r.access==='full')
  const writing=rows.some(r=>r.access==='write')
  const leadBusy=parallel.active.some(t=>t.role==='lead'||t.team)
  const change=(next,updated=goal)=>{
    fail('');mark(false);confirmCancel(false)
    // Re-evaluate when responsibilities change. Keep the currently visible
    // access as the ceiling so adding a target never upgrades read access.
    const matched=next.map(row=>{
      const prior=rows.find(r=>r.role===row.role)
      if(!prior||prior.kind===row.kind&&goal.kind===updated.kind&&goal.targets===updated.targets&&goal.outputs===updated.outputs)return row
      return assignment(row,checked.agents,updated)
    })
    edit({version:draft?.version??dispatch.version,rows:matched,goal:updated,checked})
  }
  const impact=architectureImpact({prompt:task.prompt,goal:reviewed,rows})
  const needsDesign=shouldRequireArchitect(task,reviewed,rows)||
    reviewed.kind==='implementation'&&rows.some(r=>r.role==='code')&&
    (task.architectureImpact?.level==='required'||impact.level==='required'||dispatch.workflow&&impact.level==='review')
  const designIssue=needsDesign?architectureDependenciesIssue(rows,reviewed):''
  const reason=impact.level==='required'||impact.level==='review'?impact.reason:task.architectureImpact?.reason
  function repairDependencies(){
    try{
      const updated=withArchitect(rows,reason,reviewed)
      change(updated.map(row=>row.role==='architect'?assignment(row,checked.agents,reviewed):row))
    }catch(e){fail(e.message)}
  }
  let problem=''
  try{checkedTasks(rows,agents);validateOriginal(reviewed,dispatch.required)}catch(e){problem=e.message}
  const blocked=outdated?'':problem||designIssue||goalIssue(reviewed,rows)||(!path&&goal.outputs?.length?'知识交付需要连接项目。':'')||data.issue||(!data.codex.available?'Codex 暂不可用':'')||
    (writing&&(!project?.git.writable||!project.forceText)?'普通写入不可用，请选择只读或检查分支、工作区和 Force Text。':'')||
    (leadBusy?'主控忙，请等当前主控任务结束后派发。':'')
  async function action(name){
    if(working||stale||(outdated||blocked)&&name==='approve')return
    lock(name);fail('');mark(false)
    try{
      const request={id:task.id,path,version:dispatch.version,tasks:rows,goal:reviewed}
      if(name==='approve')Object.assign(request,{approved:true,useMemory:memory,branch:project?.git?.branch,parallel:data.parallelFullAccess,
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
      <h3>{goal.original}</h3>
      {task.prompt!==goal.original&&<p>本轮补充 · {task.prompt}</p>}
      <p>{dispatch.summary}</p>
      {dispatch.notice&&<p className="warning">{dispatch.notice}</p>}
      {needsDesign&&<div className="dp-architecture" role="status">
        <strong>先由架构师评估</strong>
        <span>{reason||'这次实施需要核对架构方案'}。通过后，程序将在批准范围内继续。</span>
        {designIssue&&<button className="outline" disabled={!!working||!!stale||outdated} onClick={repairDependencies}>补齐架构依赖</button>}
      </div>}
      {!editing&&<GoalSummary goal={reviewed}/>}
      <ParallelBar data={data} {...parallel} live sending={!!working}/>
      <small>最多 {taskLimit} 个角色并行。普通写入独占工作区。{!data.parallelFullAccess&&'完全权限任务将依次执行。'}</small>
    </section>
    <div className="between dp-mode">
      <h3>{editing?'调整成员、权限和依赖':'成员和交付'}</h3>
      <button className="outline" onClick={()=>expand(!editing)} disabled={!!working}>{editing?'预览清单':'编辑清单'}</button>
    </div>
    {!editing?<Overview {...{rows,path,Icon}}/>:<>
    <fieldset className="card dp-heading" disabled={!!working||stale}>
      <GoalFields goal={goal} roles={rows.map(r=>r.role)} locked={dispatch.criteria} change={updated=>change(rows,updated)}/>
    </fieldset>
    <DependencyGraph rows={rows} Icon={Icon} select={role=>document.getElementById('assignment-'+role)?.focus()}
      tools={<SaveWorkflow task={task} rows={rows} Sheet={Sheet} disabled={!!working||!!problem||!!stale}/>}/>
    <fieldset disabled={!!working||stale} className="card dp-editor">
      {rows.map(row=><Assignment key={row.role} {...{row,agents,project,path,Icon}} output={outputFor(goal,row.role)} others={rows.filter(r=>r!==row)}
        patch={fields=>change(rows.map(r=>r===row?{...r,...fields}:r))}
        remove={()=>change(rows.filter(r=>r!==row).map(r=>({...r,dependsOn:r.dependsOn.filter(k=>k!==row.role)})))}/>)}
      {!!missing.length&&<div className="dp-add"><small>添加角色</small>{missing.map(role=>
        <button className="option" key={role} aria-label={'添加'+nameOf(role)} onClick={()=>change([...rows,assignment({role},agents,goal,!!dispatch.workflow)])}><Plus/>{nameOf(role)}</button>)}</div>}
    </fieldset>
    </>}
    <section className="card dp-confirm">
      <div className="dp-row"><strong>{rows.length} 个任务 · 主控只读汇总</strong><small>预计再调用 Codex {rows.length+1} 次</small></div>
      <p>每个角色按自身配置读取适用知识。主控和直接依赖的角色可读取交付全文、WAV 与已共享的证据。连接项目的角色还可核对未变更的已跟踪源码。最终由你确认。</p>
      {path&&<label className="wf-tick"><input type="checkbox" checked={memory} disabled={!!working} onChange={e=>recall(e.target.checked)}/>本次按角色带入相关记忆 · 每人最多 3 条，独立目录除外</label>}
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

export function DeliveryManifest({task}){
  const manifest=task.handoff
  if(!manifest)return null
  const {items,warnings}=manifest
  return <details className="dp-manifest">
    <summary>交付资料 · {items.length} 份{warnings.length?' · '+warnings.length+' 项异常':''}</summary>
    <small>全文和附图直接随任务发送。其余资料由当前 Agent 分段读取。点击文件名可查看校验值。</small>
    {warnings.map((w,i)=><p className="warning" key={i}>{w}</p>)}
    {items.map(item=><details key={item.id}>
      <summary><span>{item.id} · {item.name}</span><small>{item.chars?item.chars.toLocaleString()+' 字':Math.ceil(item.bytes/1024)+' KiB'}
        {' · '}{item.inline?'已附全文':item.inResult?'随全文提供':item.image?'已附图':'按需读取'}{item.reads?' · 已读 '+item.reads+' 段':''}</small></summary>
      <code>SHA-256 {item.sha256}</code>
    </details>)}
  </details>
}

function Recheck({task,data,Sheet,go,close}){
  const [useMemory,remember]=use(!!data.memorySettings?.recall)
  const [files,keep]=use([]),[includeEvidence,include]=use(false),[busy,lock]=use(false),[error,fail]=use('')
  const [selection]=use(()=>({revision:data.agents.lead.revision,contextToken:data.context?.token}))
  const stale=selection.revision!==data.agents.lead.revision||selection.contextToken!==data.context?.token
  const size=reports=>new TextEncoder().encode(JSON.stringify(reports)).length
  async function choose(e){
    const picked=Array.from(e.target.files)
    e.target.value=''
    if(!picked.length||busy)return
    fail('');lock(true)
    try{
      const next=[...files]
      if(next.length+picked.length>16)throw Error('最多补充 16 份材料')
      for(const file of picked){
        const name=file.name
        if(next.some(f=>f.name===name))throw Error('已选择同名材料，请先移除旧文件')
        if(/\.(png|jpe?g)$/i.test(name)){
          const {base64}=await prepareVisual(file)
          next.push({name,base64})
        }else{
          if(!/\.(txt|json|md)$/i.test(name)||file.size>228*1024)throw Error('请选择 228 KiB 内的 JSON、TXT、Markdown 或截图')
          const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer())
          if(!text.trim()||text.includes('\0'))throw Error('所选材料必须为非空 UTF-8 文本')
          next.push({name,text})
        }
        if(size(next)>228*1024)throw Error('材料合计超出 228 KiB，请减少文件或缩小截图')
      }
      keep(next)
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  async function submit(){
    if(busy||stale)return
    fail('');lock(true)
    try{
      const {id}=await rpc('dispatch.resummarize',{...selection,id:task.id,path:task.path,version:task.dispatch.version,
        confirmed:true,includeEvidence,useMemory,reports:files})
      go('lead',id)
    }catch(e){fail(e.message);lock(false)}
  }
  return <Sheet title="重新汇总验收" onClose={close}>
    <div className="dp-recheck">
      <div className="dp-info">只读主控 · 调用 Codex 1 次 · 沿用 {task.dispatch.tasks.length} 个成员任务</div>
      <p>将交付全文、原有 WAV、已共享证据和本次补充材料交给主控。不会重跑成员或覆盖原验收记录，新汇总由你单独验收。</p>
      {task.path&&data.agents.lead.access!=='isolated'&&<label className="dp-share"><input type="checkbox" checked={useMemory} disabled={busy} onChange={e=>remember(e.target.checked)}/>本次汇总带入主控相关记忆</label>}
      <label className="dp-share"><input type="checkbox" checked={includeEvidence} disabled={busy} onChange={e=>include(e.target.checked)}/>
        同时发送本次主控和成员任务中仅供人工查看的截图与测试 XML</label>
      <div className="dp-row">
        <label className="wf-upload"><Plus/>补充验证材料
          <input type="file" aria-label="补充验证材料" multiple accept=".json,.md,.txt,image/png,image/jpeg" disabled={busy} onChange={choose}/>
        </label>
        <small>{files.length} / 16 份 · {files.length?Math.ceil(size(files)/1024):0} / 228 KiB</small>
      </div>
      <small>可选 JSON、TXT、Markdown 或截图。大图会压缩。材料仅用于本轮，发送前请检查隐私信息。</small>
      {files.map(f=><div key={f.name} className="dp-row dp-input">
        <span>{f.name}</span>
        <button disabled={busy} className="icon" aria-label={'移除 '+f.name} onClick={()=>keep(files.filter(v=>v!==f))}><X/></button>
      </div>)}
      {(error||stale)&&<p className="warning" role="alert">{stale?'配置或项目资料已更新，请关闭后重新核对。':error}</p>}
      <div className="dp-actions">
        <button className="link" disabled={busy} onClick={close}>取消</button>
        <button className="primary" disabled={busy||stale} onClick={submit}><RefreshCw/>确认重新汇总</button>
      </div>
    </div>
  </Sheet>
}

export function DispatchProgress({task,all,go,Icon,data,Sheet}){
  const [recheck,open]=use(false)
  const {phase,tasks,approvedAt}=task.dispatch
  if(!approvedAt)return <p>{phase==='planning'?'正在只读拆解，审核后才会派发。':'清单尚未派发。'}</p>
  const done=tasks.filter(r=>r.status==='done'&&!r.architecturePaused).length
  const risk=task.architectureRisk,review=task.architectureReview
  const paused=tasks.filter(row=>row.architecturePaused).map(row=>nameOf(row.role))
  return <div className="dp-progress">
    <div className="dp-row">
      <h3>{phase==='complete'?(task.outcome?'运行结束时的主控建议':'主控验收建议'):phase==='summarizing'?'主控正在汇总':'派发进度'}</h3>
      <small>{done} / {tasks.length} 已交付</small>
      {data&&phase==='complete'&&<button className="link" onClick={()=>open(true)}><RefreshCw size={14}/>重新汇总</button>}
    </div>
    {task.dispatch.recheckOf&&<div className="dp-row"><small>本次仅重新汇总，成员未重新执行。</small>
      <button className="link" onClick={()=>go('lead',task.dispatch.recheckOf)}>查看原汇总<ArrowUpRight/></button></div>}
    {recheck&&<Recheck {...{task,data,Sheet,go}} close={()=>open(false)}/>}
    {risk?<div className="dp-architecture" role="status">
      {(task.architectureRisks||[risk]).map(item=><React.Fragment key={item.taskId||item.role}>
        <strong>{nameOf(item.role)}上报架构风险</strong>
        <span>{item.reason}</span>
        {item.evidence&&<span>依据 · {item.evidence}</span>}
        {!!item.affected?.length&&<span>影响范围 · {item.affected.map(value=>nameOf(value)||value).join('、')}</span>}
      </React.Fragment>)}
      {!!paused.length&&<span>暂停任务 · {paused.join('、')}</span>}
      {review?.summary&&<span>主控复评 · {review.summary}</span>}
      {review?.id&&<button className="link" onClick={()=>go('lead',review.id)}>查看主控复评<ArrowUpRight/></button>}
    </div>:task.architectureImpact?.reason&&tasks.some(row=>row.role==='architect')&&
      <div className="dp-info">架构评估 · {task.architectureImpact.reason}</div>}
    <DependencyGraph rows={tasks} Icon={Icon} go={go} all={all} tools={data&&<SaveWorkflow task={task} rows={tasks} Sheet={Sheet}/>}/>
    <DeliveryManifest task={task}/>
    {task.dispatch.conclusion&&<div className="dp-summary">
      {task.outcome&&<strong>汇总记录 · 补充证据后的结论请查看任务验收。{'\n'}</strong>}
      {task.dispatch.conclusion}
    </div>}
    {tasks.map(row=>{
      const name=nameOf(row.role),brief=all.find(t=>t.id===row.id)
      return <div key={row.id} className="dp-delivery">
        <div className="dp-row">
          <Icon role={row.role} size={16}/><strong>{name} Agent</strong>
          <small>{accessLabel(row.executedAccess||row.access,task.path)}</small>
          <span className={'dp-state '+(row.architecturePaused?'paused':row.decision||row.status)}>{row.architecturePaused?'因架构风险暂停':brief?.awaitingReply?'等待回复':decisions[row.decision]||statusNames[row.status]}</span>
          <button className="link" aria-label={'查看'+name+'任务'} onClick={()=>go(row.role,row.id)}>查看任务<ArrowUpRight/></button>
        </div>
        <p>{row.task}</p>
        {row.architecture&&<div className={row.architecture.decision==='pass'?'dp-ok':'warning'}>
          架构结论 · {assessment[row.architecture.decision]||'依据不足'}　{row.architecture.reason}
        </div>}
        {brief?.outcome&&<div className="dp-info">当前结论 · {brief.outcome}</div>}
        <small>验收 · {row.criterion}{row.dependsOn.length?'　等待 '+row.dependsOn.map(nameOf).join('、'):''}</small>
        {(brief?.hasConflicts||row.conflicts?.length>0)&&<div className="am-risk">文件冲突提醒 · {row.conflicts?.[0]?.path||'请查看成员工作记录'}</div>}
        {(row.evidence||row.error)&&<div className="dp-note">{row.evidence||row.error}</div>}
      </div>
    })}
  </div>
}
