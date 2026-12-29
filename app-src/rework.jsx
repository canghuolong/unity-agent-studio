import React,{useEffect,useRef,useState} from 'react'
import {ArrowUpRight,GitCompareArrows,History,RotateCcw,Send} from 'lucide-react'
import {rpc} from './bridge'
import {ReviewMedia} from './review-media'
import {DeliverySummary,FinalVersions} from './delivery'
import {stopSounds} from './sound'
import {DraftStatus,openDraft,useDraft} from './drafts'
import {accessChoices,architectureWriters,nameOf,reworkInputs} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {architectureImpact} from '../plugins/unity-agent-studio/lib/architecture-impact.mjs'
import {outputFor} from '../plugins/unity-agent-studio/lib/goals.mjs'
import {GoalSummary} from './goal'

const labels={read:'只读项目',write:'项目写入',full:'完全权限',isolated:'独立目录'}
const kind={keep:'保留',revise:'修改',retest:'复验'}
const stamp=r=>'第 '+r.edition+' 版'+(r.kind==='recheck'?' · 重新汇总':'')+' · '+new Date(r.created).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
const grant=data=>({
  branch:data.project?.git?.branch,parallel:data.parallelFullAccess,contextToken:data.context?.token,
  revisions:Object.fromEntries(Object.entries(data.agents).map(([k,v])=>[k,v.revision]))
})

export function GoalScope({goal}){
  if(!goal)return null
  return <div className="rv-scope">
    <div><strong>原始要求</strong>　{goal.original}</div>
    {goal.targets.length>10?<details>
      <summary>核对 {goal.targets.length} 项范围及 {goal.tests.length} 项必测要求</summary>
      <GoalSummary goal={goal}/>
    </details>:<GoalSummary goal={goal}/>}
  </div>
}

function Comparison({path,items,current,go,sourceTask,revise}){
  const list=items.filter(i=>i.status==='done')
  const [pair,pick]=useState(()=>{
    const others=list.filter(t=>t.id!==current)
    const original=sourceTask&&others.findLast(t=>t.tasks.some(r=>r.role==='audio'&&r.id===sourceTask))
    return [original?.id||others.at(-1)?.id,current]
  })
  const [details,put]=useState([]),[error,fail]=useState('')
  useEffect(()=>{
    if(!pair[0])return
    let active=true
    Promise.all(pair.map(id=>rpc('detail',{path,id}))).then(tasks=>{if(active)put(tasks)})
      .catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false;stopSounds()}
  },[pair,path])
  if(list.length<2)return <p>当前只有一次交付。完成返工或重新汇总后可在这里对比。</p>
  return <div className="rw-compare">
    {error&&<p role="alert" className="warning">{error}</p>}
    {pair.map((id,index)=>{
      const record=list.find(t=>t.id===id),task=details[index],other=details[1-index]
      return <div className="rw-version" key={index}>
        <div className="rw-line">
          <select aria-label={index?'右侧版本':'左侧版本'} className="wf-select" value={id}
            onChange={e=>{put([]);fail('');pick(pair.map((v,i)=>i===index?e.target.value:v))}}>
            {list.map(r=><option key={r.id} value={r.id} disabled={r.id===pair[1-index]}>{stamp(r)} · {r.id.slice(0,5)}</option>)}
          </select>
          <button type="button" className="link" onClick={()=>go('lead',id)}>查看<ArrowUpRight/></button>
        </div>
        {!task&&!error&&<small>正在读取交付…</small>}
        {task&&<>
          {task.outcome&&<strong className="rv-outcome">{task.outcome}</strong>}
          <ReviewMedia task={task} key={task.id} compareWith={other} revise={revise}/>
          {record.tasks.map(row=>{
            const same=other?.dispatch.tasks.some(r=>r.id===row.id)
            return <div key={row.role} className="rw-summary">
              <div className="rw-line"><strong>{nameOf(row.role)} Agent</strong>
                <small>{same?'交付相同':row.status==='done'?kind[row.action]||'初次交付':'未交付'}</small>
                {row.status==='done'&&row.role!=='audio'&&<button type="button" className="link" onClick={()=>revise(task,row.role)}>仅改{ nameOf(row.role) }</button>}
                <button type="button" className="link" onClick={()=>go(row.role,row.id)}>原任务<ArrowUpRight/></button></div>
              {row.feedback&&<p>{row.feedback}</p>}
              <p>{task.outcome&&'运行结束时的主控建议 · '}{task.dispatch.tasks.find(r=>r.role===row.role)?.evidence}</p>
            </div>
          })}
          <details><summary>{task.outcome&&'运行结束时的'}完整汇总</summary><p>{task.result}</p></details>
        </>}
      </div>
    })}
  </div>
}

function QuickChange({source,task,data,rows,patch,mode,change,blocked,history}){
  const row=rows.find(r=>r.role===source.role)
  const original=task.dispatch.tasks.find(r=>r.role===source.role)
  const test=rows.find(r=>r.role==='test')
  const allowTest=test&&data.agents.test&&row.role!=='test'&&!original.dependsOn.includes('test')
  const target=nameOf(row.role)
  const file=source.clip,variant=String.fromCharCode(65+source.clipIndex)
  const format=file?'精修 WAV':original.criterion
  const access=r=>!task.path&&r.access==='read'?'独立目录':labels[r.access]
  const retest=task.dispatch.tasks.find(r=>r.role==='test')
  const base='第 '+source.edition+' 版 · '+target+(file?' '+variant:' Agent')
  const preview=mode==='preview'
  function retained(row){
    const final=history.selection?.picks.find(p=>p.taskId===row.sourceId)
    return final?'选定的第 '+final.edition+' 版 · '+final.name:'沿用第 '+(task.dispatch.edition||1)+' 版'
  }
  return <>
    <div className="rw-source">
      <div className="rw-line"><strong>{base}</strong><span>{access(row)}</span></div>
      {file&&<small>{file.name} · {file.spec.durationMs} ms{file.refinement?' · 已精修':''}</small>}
      <p>{file?'保留原时长，按要求调整尾音增益或泛音。原 WAV 留在历史版本中。':original.criterion}</p>
    </div>
    {preview?<div className="rw-checklist">
      <h3>第 {(task.dispatch.edition||1)+1} 版返工清单</h3>
      {rows.map(r=><div className="rw-check" key={r.role}>
        <div className="rw-line">
          <strong>{kind[r.action]} · {nameOf(r.role)} Agent</strong>
          <small>{r.action==='keep'?retained(r):access(r)}</small>
        </div>
        {r.action!=='keep'&&<><small>{r.action==='retest'?'等待修改完成 · 验证结果':format}</small><p>{r.feedback}</p></>}
      </div>)}
      <div className="rw-line"><strong>主控汇总</strong><small>只读 · 交给你验收</small></div>
    </div>:<>
      <label className="rw-note">修改要求<textarea autoFocus rows={3} maxLength={1600} value={row.feedback}
        placeholder={file?'例如，保留起音，尾音再空灵一点。':'这次想改什么？'} onChange={e=>patch(row.role,{feedback:e.target.value})}/></label>
      <div className="rw-line">
        {allowTest&&<label className="dp-share"><input type="checkbox" checked={test.action==='retest'}
          onChange={e=>patch('test',e.target.checked?{action:'retest',feedback:('复验本轮'+target+'修改，并报告结果。'+retest.criterion).slice(0,1600)}:{action:'keep',feedback:''})}/>修改后让测试 Agent 复验</label>}
        <button type="button" className="link" onClick={()=>change('advanced')}>逐项设置</button>
      </div>
      {blocked&&<p className="warning">其他成员未完成交付或当前角色不可用，请逐项核对处理方式。</p>}
      <small>{history.selection?'其他交付优先沿用已选定文件。':'其他交付沿用第 '+(task.dispatch.edition||1)+' 版。'}预览不会启动任务。</small>
    </>}
  </>
}

const pausedForArchitecture=task=>!!task.architectureRisk||task.dispatch.tasks.some(r=>
  r.architecturePaused||r.role==='architect'&&r.blocked)
function architecturePlan(task,rows){
  const paused=pausedForArchitecture(task)
  const requests=rows.map((row,i)=>({...task.dispatch.tasks[i],...row}))
  const existing=requests.find(r=>r.role==='architect')
  const writers=task.goal?.kind==='implementation'||requests.some(r=>r.action!=='keep'&&['write','full'].includes(r.access))
    ?architectureWriters(requests,task.goal):[]
  const impact=writers.length&&architectureImpact({goal:task.goal,rows:requests})
  const required=paused||!!writers.length&&(!!existing||['review','required'].includes(impact.level))
  return {paused,existing,writers,impact,required}
}
// Persist exactly the role and dependencies that the user will approve.
// Adding a new member is represented by a flag, never an arbitrary task row.
function includeReview(task,form){
  const {existing,required,writers}=architecturePlan(task,form.rows)
  if(required){
    form.architectureReview=true
    if(existing)form.rows=form.rows.map(r=>r.role!=='architect'?r:{...r,action:'revise',access:'read',
      feedback:r.action==='revise'?r.feedback:r.feedback||'结合本轮需求与风险依据重新检查架构方案，明确能否实施。'})
  }else if(!writers.length)delete form.architectureReview
  return form
}

function initialRework({task,data,history,draft,source,linked}){
  const paused=pausedForArchitecture(task)
  const rows=task.dispatch.tasks.map((row,i)=>{
    const role=row.role,agent=data.agents[role],retry=row.status!=='done'||row.architecturePaused||
      paused&&(role==='architect'||role===task.architectureRisk?.role)
    const item=draft?.items?.[i],suggest=item?.status&&item.status!=='pass'
    const chosen=history.selection?.picks.find(p=>p.role===role)
    const full=!retry&&agent?.access==='full'&&row.kind==='implementation'&&row.access==='full'&&
      task.goal?.targets.some(t=>t.role===role&&t.action!=='preserve')
    const r={role,action:'keep',sourceId:paused?row.id:chosen?.taskId||row.id,feedback:'',
      access:agent?.access==='isolated'?'isolated':full?'full':'read',
      ...(role==='audio'&&{renderAudio:true,clipIndex:String(chosen?.clipIndex??''),refineOnly:false})}
    if(paused&&!retry)return r
    if(linked&&!paused){
      const next=linked.find(s=>s.role===role)
      if(next)Object.assign(r,{action:next.action,feedback:next.feedback})
    }else if(source&&!paused){
      if(source.role===role)Object.assign(r,{action:'revise',sourceId:source.id,
        ...(role==='audio'&&{clipIndex:String(source.clipIndex),refineOnly:true})})
    }else if(retry||suggest&&agent){
      r.action=role==='test'?'retest':'revise'
      r.feedback=retry?(row.feedback||'继续完成未交付项，保留已有成果，并核对验收标准。'+row.criterion).slice(0,1600):item.evidence||''
      if(retry&&role==='audio')r.renderAudio=!!row.renderAudio
    }
    return r
  })
  return includeReview(task,{mode:paused?'advanced':source?'edit':linked?'linked':'advanced',rows,useMemory:!!data.memorySettings?.recall,
    ...(source&&!paused&&{quick:{role:source.role,edition:source.edition}})})
}

function ReworkForm(props){
  const {task,data,history,go,editor,close,source,advanced,reload}=props
  const [approved]=useState(()=>grant(data))
  const [initial]=useState(()=>initialRework(props))
  const progress=useDraft(editor)
  const saved=progress.value
  const form=saved||initial
  const {rows,useMemory}=form
  const {paused,existing,writers,impact,required}=architecturePlan(task,rows)
  const adding=form.architectureReview&&!existing
  const linked=form.mode==='linked'
  const mode=linked||advanced?'advanced':form.mode
  const recovery=task.status!=='done'
  const [busy,lock]=useState(false),[error,fail]=useState('')
  const stale=JSON.stringify(approved)!==JSON.stringify(grant(data))
  const selected=rows.filter(r=>r.action!=='keep')
  const needAccess=paused&&selected.some(r=>r.access==='read'&&writers.includes(r.role)&&
    task.goal?.targets?.some(t=>t.role===r.role&&t.action!=='preserve'))
  const recombine=rows.some((r,i)=>r.sourceId!==task.dispatch.tasks[i].id)
  const earlier=history.items.filter(r=>r.status==='done'||r.id===task.id)
  const current=history.latestId===task.id
  useEffect(()=>{
    // A generated list already contains meaningful work. Merely inspecting
    // the blank manual editor must never create a new inbox item.
    if(current&&!editor.read().value&&(props.linked||recovery))editor.write(initial)
  },[editor])
  if(!current)return <div className="rw-line"><p>已有更新的版本，旧版仍可查看和对比。</p>
    <button className="primary" onClick={()=>go('lead',history.latestId)}>前往最新版</button></div>
  const blocked=rows.some((r,i)=>r.action==='keep'?r.sourceId===task.dispatch.tasks[i].id&&task.dispatch.tasks[i].status!=='done':!data.agents[r.role])
  const disabled=busy||stale||progress.stale||progress.clearing||!!progress.error||blocked||
    required&&!form.architectureReview||needAccess||
    (!selected.length&&!recombine&&!recovery)||selected.some(r=>!r.feedback.trim())
  function update(patch,options){
    const next={...form,...(advanced&&form.quick&&{mode:'advanced'}),...patch}
    if(!['edit','preview'].includes(next.mode))delete next.quick
    editor.write(includeReview(task,next),options)
    fail('')
  }
  function patch(role,next){
    update({rows:rows.map(r=>{
      if(r.role!==role)return r
      const changed={...r,...next}
      if(role!=='audio'){delete changed.clipIndex;delete changed.refineOnly}
      return changed
    })})
  }
  async function recheck(){
    // Reopening never replays an old grant. When settings change, default to
    // the least privileged current option and require a fresh approval.
    const safe=rows.map(r=>({...r,access:data.agents[r.role]?.access==='isolated'?'isolated':'read'}))
    update({rows:safe},{recheck:true})
    await editor.flush()
  }
  async function submit(){
    if(disabled||mode==='edit')return
    lock(true);fail('')
    try{
      if(advanced&&form.quick)update({mode:'advanced'})
      const draftRevision=saved?await editor.flush():undefined
      const {id}=await rpc('dispatch.rework',{...approved,path:task.path,id:task.id,version:task.dispatch.version,
        approved:true,tasks:reworkInputs(rows),useMemory,deliveryVersion:history.deliveryVersion,draftRevision,
        ...(form.architectureReview&&{architectureReview:true})})
      go('lead',id)
    }catch(e){fail(e.message);lock(false)}
  }
  return <div className="rw-form">
    {task.goal?.kind==='implementation'&&<div className="rw-source">
      <strong>{task.outcome||'本轮沿用原始目标'}</strong>
      <GoalScope goal={task.goal}/>
      <p>返工后请核对变更指纹。复验意见无法代替当前版本的必测结果。</p>
    </div>}
    <DraftStatus editor={editor} state={progress} disabled={busy} recheck={recheck} reload={reload}
      discard={async()=>{await editor.discard();close()}}/>
    {props.existing&&<small>已恢复之前的返工草稿。要改用新来源，请先核对并放弃此草稿，再重新选择。</small>}
    <fieldset disabled={busy||progress.stale||progress.clearing}>
    {(paused||writers.length>0)&&<div className="rw-source">
      {paused&&<>
        <strong>架构风险待复评</strong>
        <p>{task.architectureRisk?.reason||'前置架构方案尚未通过。'}</p>
        {task.architectureRisk?.evidence&&<p>{task.architectureRisk.evidence}</p>}
        {task.architectureReview?.summary&&<p>主控建议　{task.architectureReview.summary}</p>}
      </>}
      {existing?<strong>架构师将重新评估 · 只读</strong>:
        <label className="dp-share"><input type="checkbox" checked={!!form.architectureReview}
          disabled={required||mode==='preview'} onChange={e=>update({architectureReview:e.target.checked})}/>
          新增架构师 · 只读评估</label>}
      {impact&&['required','review'].includes(impact.level)&&<p>{impact.reason}</p>}
      {required&&!form.architectureReview&&<button type="button" className="link" onClick={()=>update({architectureReview:true})}>纳入本轮架构复评</button>}
      {form.architectureReview&&writers.length>0&&<p>{writers.map(nameOf).join('、')}等待架构师通过后再执行。保留项不会重复运行。</p>}
      {needAccess&&<p className="warning">恢复任务不会沿用上次的写入权限，请在下方核对实施角色的本轮权限。</p>}
    </div>}
    {mode!=='advanced'?<QuickChange {...{source,task,data,rows,patch,mode,blocked,history}} change={mode=>update({mode})}/>:<>
    {recovery?<div className="dl-advice">保留已完成的交付。核对未交付成员、权限和已写入的文件，审核后生成新版本。</div>:
      linked?<div className="dl-advice">{selected.length?'已带入关联返工建议。复验会等待修改完成。':'已带入选定的历史交付，默认只运行主控汇总。'}请确认处理方式、权限和要求。</div>:
      <p>只执行选中的成员。保留项沿用历史交付，复验项等待本轮修改完成。新版本由主控汇总后交给你验收。</p>}
    {rows.map((r,i)=>{
      const row=task.dispatch.tasks[i],role=r.role,title=nameOf(role)
      const sources=[...new Map(earlier.flatMap(v=>v.tasks.filter(a=>a.role===role&&a.status==='done').map(a=>[a.id,v]))).entries()]
      const selectedSource=sources.find(([id])=>id===r.sourceId)
      const chosen=history.selection?.picks.find(p=>p.role===role)
      return <div className={'rw-item'+(r.action==='keep'?'':' active')} key={role}>
        <div className="rw-line">
          <strong>{title} Agent</strong>
          <select className="wf-select" aria-label={title+'处理方式'} value={r.action}
            disabled={paused||role==='architect'&&required}
            onChange={e=>patch(role,{action:e.target.value,refineOnly:false})}>
            <option value="keep" disabled={!selectedSource}>保留交付</option>
            <option value="revise" disabled={!data.agents[role]}>要求修改</option>
            {role!=='architect'&&<option value="retest" disabled={!data.agents[role]}>修改后复验</option>}
          </select>
          {!paused&&role!=='architect'&&(sources.length>1||sources.length===1&&sources[0][0]!==row.id)&&<select className="wf-select" aria-label={title+'交付来源'} value={r.sourceId}
            onChange={e=>patch(role,{sourceId:e.target.value,clipIndex:'',refineOnly:false})}>
            {!sources.some(([id])=>id===row.id)&&<option value={row.id}>本轮未交付</option>}
            {sources.map(([id,v])=><option key={id} value={id}>第 {v.edition} 版 · {id.slice(0,6)}</option>)}
          </select>}
          {r.action!=='keep'&&<select className="wf-select" aria-label={title+'本轮权限'} value={r.access}
            disabled={role==='architect'||!!outputFor(task.goal,role)&&r.access==='read'} onChange={e=>patch(role,{access:e.target.value})}>
            {accessChoices(data.agents[role]?.access).map(k=><option key={k} value={k}>{!task.path&&k==='read'?'独立目录':labels[k]}</option>)}
          </select>}
        </div>
        {linked&&r.action==='keep'?<details className="dl-criterion"><summary>原验收标准</summary><p>{row.criterion}</p></details>:<p>{row.criterion}</p>}
        {chosen&&<small className="dl-retained">{chosen.taskId!==r.sourceId?'已更换来源，原选定':r.action==='keep'?'沿用选定':'修改前选定'} · 第 {chosen.edition} 版 · {chosen.name} · {chosen.sha256.slice(0,10)}</small>}
        {!data.agents[role]&&<p className="warning">已归档。返工或复验前请先在 Agent 管理中恢复此角色。</p>}
        {r.action!=='keep'&&<>
          {role==='audio'&&<div className="rw-line">
            <select className="wf-select" aria-label="基于音效版本" value={r.clipIndex} onChange={e=>patch(role,{clipIndex:e.target.value,refineOnly:false})}>
              <option value="">参考全部音效</option>
              {Array.from({length:selectedSource?.[1].clipCount||0},(_,n)=><option value={n} key={n}>基于音效 {String.fromCharCode(n+65)}</option>)}
            </select>
            <label className="dp-share"><input type="checkbox" checked={r.renderAudio} onChange={e=>patch(role,{renderAudio:e.target.checked,refineOnly:false})}/>合成 WAV</label>
            {r.action==='revise'&&r.renderAudio&&r.clipIndex!==''&&<>
              <label className="dp-share"><input type="checkbox" checked={!!r.refineOnly}
                onChange={e=>patch(role,{refineOnly:e.target.checked})}/>只精修所选 WAV</label>
              {r.refineOnly&&<small>保留原时长，按指定时间调整尾音增益或泛音。原件保留供对比。</small>}
            </>}
          </div>}
          <textarea rows={linked?4:2} aria-label={title+(r.action==='retest'?'复验要求':'修改意见')} value={r.feedback} maxLength={1600}
            placeholder={r.action==='retest'?'修改完成后，需要验证什么？':'请说明保留什么、修改什么，以及如何判断完成。'}
            onChange={e=>patch(role,{feedback:e.target.value})}/>
        </>}
      </div>
    })}
    </>}
    {task.path&&<label className="dp-share"><input type="checkbox" checked={useMemory} disabled={busy||mode==='preview'} onChange={e=>update({useMemory:e.target.checked})}/>返工和汇总按角色带入相关记忆</label>}
    </fieldset>
    {selected.some(r=>r.access==='full')&&<p className="warning">完全权限的角色可联网并读写工作目录外的文件。{data.parallelFullAccess?'并行已开启，请避免修改相同文件。':''}</p>}
    {(error||stale)&&<p role="alert" className="warning">{stale?'项目资料、权限或并行设置已变更，请关闭后重新核对。':error}</p>}
    <div className={'rw-line'+(linked?' dl-footer':'')}>
      <small>保留 {rows.length-selected.length} 项 · 重跑 {selected.length} 项{adding?' · 新增架构复评 1 项':''} · 主控汇总 1 次</small>
      {mode==='preview'&&<button className="link" disabled={busy||progress.stale} onClick={()=>update({mode:'edit'})}>返回修改</button>}
      {mode==='edit'?<button className="primary" disabled={disabled} onClick={()=>update({mode:'preview'})}>预览返工清单</button>:
        <button className="primary" disabled={disabled} onClick={submit}><Send/>{busy?'正在派发…':recovery?selected.length?'确认恢复执行':'仅重新汇总':!selected.length&&recombine?'汇总所选版本':'一键返工'}</button>}
    </div>
  </div>
}

async function originalTake(task,history){
  const edit=task.audio?.[0]?.refinement
  const owner=history.items.find(v=>v.status==='done'&&v.tasks.some(r=>r.role==='audio'&&r.id===edit?.sourceTaskId))
  if(!owner)throw Error('找不到原始交付，请打开版本对比重新选择。')
  const previous=await rpc('detail',{id:owner.id,path:task.path})
  const clip=previous.audio?.[edit.sourceIndex]
  if(!clip||previous.audioSource!==edit.sourceTaskId||clip.sha256!==edit.sourceSha256)
    throw Error('音效来源已变化，请重新核对原版。')
  return {id:previous.audioSource,role:'audio',edition:owner.edition,clip,clipIndex:edit.sourceIndex}
}

function EditionMedia({task,record,revise,start}){
  const [all,toggle]=useState(false)
  const picks=record.delivery?.confirmed?record.delivery.picks:[]
  const sound=picks.find(p=>p.role==='audio')
  const effect=picks.find(p=>p.role==='art'&&(p.kind==='html'||/\.html?$/i.test(p.name)))
  const different=sound&&(sound.taskId!==task.audioSource||task.audio?.length>1)||
    effect&&(effect.taskId!==task.dispatch.tasks.find(r=>r.role==='art')?.id||
      record.delivery.options.filter(p=>p.taskId===effect.taskId&&p.kind==='html').length>1)
  return <>
    {different&&<div className="dl-line dl-switch">
      <small>{all?'正在预览本次全部交付':'预览选定文件 · '+[effect,sound].filter(Boolean).map(p=>p.name).join('、')}</small>
      <button className="link" onClick={()=>{stopSounds();toggle(!all)}}>{all?'预览已选版本':'查看本次全部交付'}</button>
    </div>}
    <ReviewMedia key={String(all)} task={task} revise={revise} selectedEffect={all?null:effect} selectedAudio={all?null:sound}
      reviseSelected={clip=>start({id:sound.taskId,role:'audio',edition:sound.edition,clip,clipIndex:sound.clipIndex})}/>
  </>
}

async function restoredSource(form,path){
  if(!form?.quick)return null
  const {role,edition}=form.quick
  const row=form.rows.find(r=>r.role===role)
  const input={role,edition,id:row.sourceId}
  if(role==='audio'){
    const child=await rpc('detail',{id:row.sourceId,path})
    input.clipIndex=Number(row.clipIndex)
    input.clip=child.audio?.[input.clipIndex]
    if(!input.clip)throw Error('找不到草稿选定的 WAV，请重新核对。')
  }
  return input
}

export function Editions({shortcut,consume,task,data,go,Sheet,draft,mediaRevision,review}){
  const [open,show]=useState(shortcut==='compare'?'版本对比':shortcut==='source'?'修改交付':shortcut==='draft'?'审核返工':'')
  const [loaded,put]=useState(null),[error,fail]=useState(''),[tick,refresh]=useState(0)
  const [requested,select]=useState(shortcut==='source'?'original':null)
  const [pending,mark]=useState(false)
  const editor=useRef(null)
  const recovery=task.status!=='done'
  useEffect(()=>{consume?.('')},[consume])
  useEffect(()=>{
    if(open)return
    let active=true
    openDraft(task,'rework').then(e=>{if(active)mark(!!e.read().value)}).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[open,task.id])
  useEffect(()=>{
    if(!open)return
    let active=true
    stopSounds()
    async function load(){
      const path=task.path
      const history=await rpc('dispatch.versions',{id:task.id,path})
      if(!active)return
      const linked=['关联返工建议','组合汇总清单'].includes(open)
      if(linked&&history.latestId===task.id&&
        (history.deliveryVersion!==review.record.version||!review.record.delivery?.confirmed))
        throw Error('最终版本或验收记录已变更，请关闭后重新核对。')
      if(['最终版本与关联检查','版本对比'].includes(open)){
        put({history})
        return
      }
      // Editing an old take retains the other roles from the latest batch.
      const latest=history.items.find(item=>item.id===history.latestId)
      const root=requested&&latest?.status==='done'&&latest.id!==task.id
        ?await rpc('detail',{id:latest.id,path}):task
      const store=await openDraft(root,'rework')
      const value=store.read().value
      if(open==='审核返工'&&!value)throw Error('这份草稿已经处理或移除，请返回工作台刷新。')
      const source=value?await restoredSource(value,path):requested==='original'?await originalTake(task,history):requested
      if(active){
        editor.current=store
        put({history,task:root,source,editor:store,existing:!!value&&(!!requested||linked&&value.mode!=='linked'),advanced:open==='定向返工',
          linked:linked?review.record.delivery.suggestions:null})
      }
    }
    load().catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[open,task.id,task.path,requested,tick])
  function reset(){editor.current=null;put(null);fail('');select(null)}
  async function close(){
    const store=editor.current
    if(store){
      if(store.read().error||store.read().clearing)return
      try{await store.flush()}catch{return}
      if(editor.current!==store)return
    }
    reset();show('')
  }
  async function reload(){
    await editor.current.reload()
    put(null);refresh(n=>n+1)
  }
  function linked(){reset();show(review.record.delivery.suggestions.length?'关联返工建议':'组合汇总清单')}
  function revise(from,role,clipIndex){
    const row=from.dispatch.tasks.find(r=>r.role===role)
    const clip=from.audio?.[clipIndex]
    if(row?.status!=='done'||(role==='audio'&&(!clip||row.id!==from.audioSource)))return
    start({role,id:row.id,edition:from.dispatch.edition||1,clip,clipIndex})
  }
  function start(input){
    reset();select(input);show('修改交付')
  }
  return <>
    {recovery?<div className="rw-bar rw-recover">
      <small>{pausedForArchitecture(task)?'架构风险待复评':'本轮已中断'} · 已交付 {task.dispatch.tasks.filter(r=>r.status==='done'&&!r.architecturePaused).length} / {task.dispatch.tasks.length} 项。恢复前需审核清单。</small>
      <button className="outline" onClick={()=>show(pending?'审核返工':'恢复任务')}><RotateCcw/>{pending?'继续审核返工':'恢复任务'}</button>
    </div>:<>
      <div className="rw-bar">
        <strong><History/> 第 {task.dispatch.edition||1} 版{task.dispatch.recheckOf?' · 重新汇总':''}</strong>
        <button className="link" onClick={()=>show('版本对比')}><GitCompareArrows/>版本对比</button>
        {pending&&<button className="link" onClick={()=>show('审核返工')}>继续审核返工</button>}
        <button className="outline" onClick={()=>show('定向返工')}><RotateCcw/>定向返工</button>
      </div>
      <DeliverySummary record={review.record} open={()=>show('最终版本与关联检查')} linked={linked}/>
      <EditionMedia task={task} key={mediaRevision+'-'+(review.record.selection?.hash||'')+'-'+review.record.delivery?.confirmed}
        record={review.record} revise={revise} start={start}/>
    </>}
    {!open&&error&&<p className="warning" role="alert">{error}</p>}
    {open&&<Sheet title={open} onClose={close}>
      {error?<p role="alert" className="warning">{error}</p>:!loaded?<p>正在核对版本…</p>:
       open==='最终版本与关联检查'?<FinalVersions key={review.record.version} {...review} task={task} history={loaded.history} go={go} linked={linked}/>:
       open==='版本对比'?<Comparison path={task.path} items={loaded.history.items} current={task.id} go={go} revise={revise}
          sourceTask={task.audio?.find(c=>c.refinement?.sourceTaskId&&c.refinement.sourceTaskId!==task.audioSource)?.refinement.sourceTaskId}/>:
       <ReworkForm {...loaded} {...{data,go,draft,close,reload}}/>}
    </Sheet>}
  </>
}
