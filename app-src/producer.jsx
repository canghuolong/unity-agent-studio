import React,{useState,useEffect,useRef} from 'react'
import {Sparkles,ArrowRight,ArrowUpRight,SlidersHorizontal,Swords,WandSparkles,PanelsTopLeft,Gem,
  Scale,Signpost,MessagesSquare,Gauge,Boxes,Gamepad2,Bug,LockKeyhole,Check,Search,Route,UserRound} from 'lucide-react'
import {nameOf,dependencyLevels} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {rpc} from './bridge'
import {matchSpecialties,specialties} from './specialties.mjs'
import {modes,scenes,recommend} from './producer.mjs'
import {kindLabels} from './goal'
import {TuningCard} from './tuning'
import {openDraft,useDraft,DraftStatus} from './drafts'
import {SkillSuggestions} from './library'

const icons={combat:Swords,skill:WandSparkles,motion:PanelsTopLeft,pickup:Gem,balance:Scale,tutorial:Signpost,
  experience:MessagesSquare,performance:Gauge,resources:Boxes,prototype:Gamepad2,regression:Bug,tuning:SlidersHorizontal}
const placeholder='例如，优化近战攻击的打击感，重击需要更明显的反馈'

const loading={subscribe:()=>()=>{},read:()=>loading}
export function useProducerDraft(path){
  const [loaded,setLoaded]=useState(null),[attempt,retry]=useState(0)
  useEffect(()=>{
    if(path==null)return
    let active=true
    openDraft({path},'producer').then(editor=>{
      if(active)setLoaded({path,editor})
    },e=>{if(active)setLoaded({path,error:e.message})})
    return ()=>{active=false}
  },[path,attempt])
  const current=loaded?.path===path?loaded:null
  const editor=current?.editor
  const state=useDraft(editor||loading)
  if(!editor)return {waiting:current?.error?
    <p className="warning" role="alert">{current.error} <button className="link" onClick={()=>retry(n=>n+1)}>重新读取制作人草稿</button></p>:
    <small>正在读取制作人草稿…</small>}
  return {value:state.value||{},update:value=>editor.write(Object.keys(value).length?value:null),
    status:disabled=><DraftStatus producer {...{editor,state,disabled}} discard={editor.discard}/>,
    problem:state.error,clearing:state.clearing,flush:editor.flush}
}

export function ProducerEntry({value,update,open,status,problem,clearing}){
  return <><section className="card pr-entry" aria-label="制作人快捷入口">
    <button className="pr-brand" onClick={open}><Sparkles/>智能制作人</button>
    <textarea rows={1} value={value.goal||''} disabled={clearing} aria-label="描述游戏需求" placeholder={placeholder} maxLength={4600}
      onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing){e.preventDefault();open()}}}
      onChange={e=>update({...value,goal:e.target.value})}/>
    <button className="primary" onClick={open}>预览方案<ArrowRight/></button>
  </section>{problem&&status(clearing)}</>
}

function DirectionPicker({person,selected,pick}){
  const [query,search]=useState(''),[all,expand]=useState(false)
  const found=matchSpecialties(query)
  const choices=query.trim()||all?found:[person,...found.filter(s=>s.role===person.role&&s!==person)]
  return <div className="pr-block">
    <div className="between"><h3>专业方向</h3>
      {!query.trim()&&<button className="link" onClick={()=>expand(!all)}>{all?'收起':'全部 '+specialties.length+' 个方向'}</button>}
    </div>
    <div className="pr-search"><Search/><input type="search" value={query} aria-label="搜索专业方向"
      placeholder="输入职责或关键词，例如命中停顿、掉落、镜头" onChange={e=>search(e.target.value)}/></div>
    <div className="pr-directions">{choices.map(item=>
      <button key={item.id} title={item.brief} aria-label={item.name} aria-pressed={item===person}
        onClick={()=>{pick(item.id);search('');expand(false)}}>{item.name}<small>{nameOf(item.role)}</small></button>)}
      {!choices.length&&<small>没有匹配的方向，换一个职责或关键词试试。</small>}
    </div>
    {selected&&<button className="link" onClick={()=>pick('')}>恢复推荐方向</button>}
  </div>
}

function Preview({plan,Icon,data}){
  const {workflow,person,reason,criteria,calls,active,architecture}=plan
  const independent=!data.path||data.agents?.[person?.role||'lead']?.access==='isolated'
  const mode=modes.find(([key])=>key===active)[1]
  return <>
    <div className="between pr-kicker"><h3><Route/>执行方案</h3><span>{mode}</span></div>
    <div aria-live="polite">
      <h2>{workflow?.name||person?.name||'主控拆解'}</h2>
      <p>{reason}</p>
      {architecture&&<p className="dp-info">{architecture.reason}。{architecture.level==='required'?'程序等待架构师通过方案后再实施。':
        workflow?'请在审核清单时核对并补齐架构依赖。':'主控会判断是否需要架构师。'}</p>}
      <p>交付类型 · {kindLabels[plan.kind]}{plan.kind==='implementation'&&
        (person?'。在新任务中核对写入权限，填写目标文件和必测项。':'。派发前请确认实施人、写入权限、目标文件和必测项。')}</p>
    </div>
    {workflow?<div className="pr-stages">{dependencyLevels(workflow.tasks).map((level,i)=>
      <div key={i}><small>{i+1}</small>{level.map(({role})=>
        <span className="pr-member" key={role}><Icon role={role} size={16}/>{nameOf(role)}</span>)}</div>)}
      <div><small><Check/></small><span className="pr-member"><Icon role="lead" size={16}/>主控汇总</span></div>
    </div>:<div className="pr-assignee">
      <Icon role={person?.role||'lead'}/><strong>{nameOf(person?.role||'lead')} Agent</strong>
      <span><LockKeyhole/>{independent?'独立目录':'只读'}</span>
    </div>}
    {person&&<p className="pr-brief">{plan.brief}</p>}
    <div className="pr-checks"><strong>验收要点</strong>
      {workflow?workflow.tasks.map(({role,criterion})=><p key={role}><b>{nameOf(role)}</b>{criterion}</p>):
        criteria.map(c=><p key={c}><Check/>{c}</p>)}
    </div>
    <div className="pr-cost">
      <strong>预计调用 Codex {calls?calls+' 次':architecture?.level==='required'?'4–9 次':'3–9 次'}</strong>
      <small>{workflow?'生成清单 0 次，审核派发后每位成员 1 次，主控汇总 1 次。':
        person?'只填入草稿，确认发送后运行一次。':'主控拆解和汇总各 1 次，普通成员最多 6 位，需要架构师时再加 1 次。'}</small>
    </div>
  </>
}

export function Producer({value,update,data,go,Icon,prepare,status,clearing,flush,problem,library,inventory,roles,manageSkill}){
  const {goal='',mode='auto',scene='',specialty='',tuning={}}=value
  const plan=recommend(value,!!data.path)
  const [busy,lock]=useState(false),[error,fail]=useState(''),[conflict,block]=useState(false)
  const active=useRef(true)
  useEffect(()=>()=>{active.current=false},[])
  const change=patch=>{update({...value,...patch});fail('');block(false)}
  const card=scene==='tuning'
  async function apply(){
    if(plan.error||busy||problem)return
    lock(true);fail('')
    try{
      // Recheck even a clean form. Another window may have changed or
      // discarded it since our last acknowledged edit.
      update(value)
      try{await flush()}catch{return}
      if(!active.current)return
      if(!plan.workflow){
        if(!prepare(plan))block(true)
        else update({})
        return
      }
      const {id,revision}=plan.workflow
      const task=await rpc('workflow.apply',{path:data.path,id,revision,prompt:plan.prompt})
      if(active.current){update({});go('lead',task.id)}
    }catch(e){if(active.current)fail(e.message)}
    finally{if(active.current)lock(false)}
  }
  return <>
    <div className="between title pr-title">
      <div><h1><Sparkles/>智能制作人</h1><p>先在本机匹配场景与职责，预览不调用模型。</p></div>
      <button className="link" onClick={()=>go('home')}>返回工作台<ArrowUpRight/></button>
    </div>
    <div className="pr-layout">
      <fieldset disabled={busy||clearing} className="card pr-form">
        <div className="pr-block">
          <div className="between"><label htmlFor="pr-goal">制作目标{card&&<small> · 可选</small>}</label>
            <div className="row"><button className="link" onClick={()=>library('prompts')}>提示词库</button>
              {goal.trim()&&<button className="link" onClick={()=>library('saveGoal')}>存为提示词</button>}
              <small>{goal.length} / 4600</small></div></div>
          <textarea id="pr-goal" aria-label="制作目标" value={goal} rows={3} maxLength={4600} placeholder={placeholder}
            onChange={e=>change({goal:e.target.value})}/>
          {status(busy||clearing)}
          <div className="pr-modes" role="group" aria-label="工作模式">{modes.map(([key,label])=>
            <button key={key} aria-pressed={mode===key} onClick={()=>change({mode:key,specialty:''})}>{label}</button>)}</div>
          <small>{modes.find(([key])=>key===mode)[2]}</small>
        </div>
        <div className="pr-block">
          <div className="between"><h3>游戏场景</h3>
            {scene?<button className="link" onClick={()=>change({scene:'',specialty:''})}>恢复自动匹配</button>:
              <small>{plan.matches?.length>1?'匹配多个场景，可手动指定':plan.scene?'匹配到「'+plan.scene.label+'」':'可手动指定'}</small>}
          </div>
          <div className="pr-scenes">{scenes.map(({id,label})=>{
            const Symbol=icons[id]
            return <button key={id} aria-pressed={scene===id} className={!scene&&plan.matches?.some(m=>m.id===id)?'pr-match':''}
              onClick={()=>change({scene:scene===id?'':id,specialty:''})}><Symbol/>{label}</button>
          })}</div>
        </div>
        {card&&<div className="pr-block"><h3>参数调整卡</h3><TuningCard value={tuning} onChange={next=>change({tuning:next})}/></div>}
        {plan.person&&!card&&<DirectionPicker person={plan.person} selected={specialty} pick={id=>change({mode:'quick',specialty:id})}/>}
        <SkillSuggestions {...{inventory,plan,goal,roles,manageSkill}}/>
        {!plan.person&&!plan.architecture&&<button className="link pr-single" onClick={()=>change({mode:'quick'})}><UserRound/>改用快速模式，指定专业方向</button>}
      </fieldset>
      <section className="card pr-preview" aria-label="执行方案">
        {(!goal.trim()&&!card&&!scene&&!specialty&&mode==='auto')?
          <div className="pr-empty"><Route/><h2>预览分工与验收</h2><p>输入目标或选择一个场景。这里会显示推荐角色、验收要点和预计调用次数。</p>
            <button className="link" onClick={()=>change({goal:'优化近战攻击的打击感，区分普通命中和重击。'})}>试试打击感示例<ArrowRight/></button></div>:
          <>
            <Preview {...{plan,Icon,data}}/>
            {plan.error&&<small className="pr-needed">{plan.error}</small>}
            {error&&<p role="alert" className="warning">{error}</p>}
            {conflict?<div role="alert"><p>该角色已有草稿。制作目标已保留，请先处理未发送的内容，或在「知识与验收」重置并应用本次设置。</p>
              <button className="link" onClick={()=>go('create',plan.route)}>查看原草稿<ArrowRight/></button></div>:
              <button disabled={busy||clearing||!!problem||!!plan.error} className="primary pr-apply" onClick={apply}>
                {busy?'正在生成…':plan.workflow?'生成待审核清单':'填入新任务'}<ArrowRight/></button>}
          </>}
      </section>
    </div>
  </>
}
