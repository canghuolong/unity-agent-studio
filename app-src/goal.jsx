import React,{useState} from 'react'
import {Plus,X} from 'lucide-react'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {validateGoal} from '../plugins/unity-agent-studio/lib/goals.mjs'

export const kindLabels={implementation:'实际实施',report:'方案或咨询',verification:'验证或审查'}
export const actionLabels={add:'新增',modify:'修改',delete:'删除',preserve:'保留'}
export const modeLabels={editmode:'EditMode',playmode:'PlayMode'}
const choices=labels=>Object.entries(labels).map(([key,text])=><option key={key} value={key}>{text}</option>)
export function GoalType({label,value,change}){
  return <select className="wf-select" aria-label={label} value={value} onChange={e=>change(e.target.value)}>{choices(kindLabels)}</select>
}

// Keep incomplete rows and line breaks while editing. Only normalize the
// values for the shared validator and RPC, never discard a target silently.
export function cleanGoal(goal){
  return {...goal,criteria:goal.criteria.map(v=>v.trim()).filter(Boolean),
    targets:goal.targets.map(t=>({...t,path:t.path.trim()})),
    tests:goal.tests.map(t=>({...t,filter:t.filter.trim()}))}
}
export function goalIssue(goal,rows){
  if(goal.criteria.length>10||goal.criteria.some(c=>c.length>180))return '整体验收标准最多 10 条，每条 1 至 180 字'
  if(new Set(goal.criteria).size!==goal.criteria.length)return '请删除重复验收标准'
  try{
    validateGoal(goal,rows)
    return ''
  }catch(e){return e.message}
}
export function GoalSummary({goal}){
  return <div className="dp-goal-summary">
    <strong>交付类型 · {kindLabels[goal.kind]}</strong>
    {goal.criteria.map((c,i)=><div key={i}>验收 · {c}</div>)}
    {goal.targets.map(({role,action,path,absent},i)=><div key={i}>责任人 {nameOf(role)} · {actionLabels[action]} <code>{path}</code>
      {absent&&<> · 清除 <code>{absent}</code></>}</div>)}
    {goal.tests.map(({mode,filter},i)=><div key={i}>必测 · {modeLabels[mode]} · {filter||'全部测试'}</div>)}
  </div>
}

export function GoalFields({goal,change,roles,locked=[],planning=false}){
  const {kind,targets,tests}=goal
  const patch=fields=>change({...goal,...fields})
  const edit=(key,index,fields)=>patch({[key]:goal[key].map((row,i)=>i===index?{...row,...fields}:row)})
  const remove=(key,index)=>patch({[key]:goal[key].filter((_,i)=>i!==index)})
  const development=kind==='implementation'
  const criteria=goal.criteria.slice(locked.length)
  return <div className="dp-goal">
    <div className="dp-row"><strong>交付类型</strong><GoalType label="交付类型" value={kind} change={kind=>patch({kind})}/></div>
    <small>{development
      ?planning?'主控只读拆解，成员按各自批准的权限执行。可在派发前补全范围和必测项。':'请指定负责实际改动的角色、允许的路径和必测项。选择实施不会自动授予权限。'
      :'按交付内容核对报告或验证结果，无法据此证明已修改项目。'}</small>
    {locked.map(c=><small key={c}>原验收条件 · {c}</small>)}
    <label>{locked.length?'补充验收标准':'整体验收标准'}
      <textarea aria-label="整体验收标准" rows={2} placeholder="每行一条可核对的结果" value={criteria.join('\n')}
        onChange={e=>patch({criteria:[...locked,...e.target.value.split('\n')]})}/>
    </label>
    {(development||targets.length>0)&&<>
      <div className="dp-row"><strong>目标文件与保留范围</strong>
        <button className="option" disabled={!development||!roles.length||targets.length>=256}
          onClick={()=>patch({targets:[...targets,{role:roles[0],action:'modify',path:''}]})}><Plus/>添加目标</button></div>
      <small>填写 Unity 相对路径。仓库根目录的工具或文档需明确指定，例如 repo:Tools/Check.cs。入口和注册文件请单独列出。</small>
      {targets.map((t,i)=><div className="dp-goal-item" key={i}>
        <div className="dp-row">
          <select className="wf-select" aria-label={'责任人 '+(i+1)} value={t.role} onChange={e=>edit('targets',i,{role:e.target.value})}>
            {!roles.includes(t.role)&&<option value={t.role} disabled>请重选责任人</option>}
            {roles.map(role=><option key={role} value={role}>{nameOf(role)}</option>)}
          </select>
          <select className="wf-select" aria-label={'变更方式 '+(i+1)} value={t.action}
            onChange={e=>edit('targets',i,{action:e.target.value,absent:undefined})}>{choices(actionLabels)}</select>
          <button className="icon" aria-label={'移除目标 '+(i+1)} onClick={()=>remove('targets',i)}><X/></button>
        </div>
        <input aria-label={'目标路径 '+(i+1)} placeholder="Assets/… 或 repo:Tools/…" maxLength={360} value={t.path}
          onChange={e=>edit('targets',i,{path:e.target.value})}/>
        {t.action==='modify'&&<label className="dp-absent">清除文本
          <input aria-label={'清除文本 '+(i+1)} maxLength={180} placeholder="可选 · 注册名或原文" value={t.absent||''}
            onChange={e=>edit('targets',i,{absent:e.target.value||undefined})}/></label>}
      </div>)}
    </>}
    {(development||tests.length>0)&&<>
      <div className="dp-row"><strong>Unity 必测项</strong>
        <button className="option" disabled={tests.length>=10} onClick={()=>patch({tests:[...tests,{mode:'editmode',filter:''}]})}><Plus/>添加必测项</button></div>
      <small>每项指定一种模式，筛选留空表示完整运行该模式。验收时需单独授权实测。</small>
      {tests.map((item,i)=><div className="dp-goal-item dp-row" key={i}>
        <select className="wf-select" aria-label={'测试模式 '+(i+1)} value={item.mode}
          onChange={e=>edit('tests',i,{mode:e.target.value})}>{choices(modeLabels)}</select>
        <input aria-label={'筛选范围 '+(i+1)} value={item.filter} placeholder="测试名筛选" maxLength={160} onChange={e=>edit('tests',i,{filter:e.target.value})}/>
        <button className="icon" aria-label={'移除必测项 '+(i+1)} onClick={()=>remove('tests',i)}><X/></button>
      </div>)}
    </>}
  </div>
}

export function GoalSetup({Sheet,initial,roles,planning,continuing,close,apply}){
  const [goal,change]=useState(initial)
  const locked=continuing?.criteria||[]
  return <Sheet title="交付要求" onClose={close}>
    {continuing?<div className="dp-goal">
      <small>继续实施会保留原始要求、责任人、文件范围和必测项。如需更改范围，请新建任务。</small>
      <strong>原始要求 · {continuing.original}</strong>
      <GoalSummary goal={continuing}/>
      <label>补充验收标准
        <textarea rows={2} value={goal.criteria.slice(locked.length).join('\n')} placeholder="每行一条可核对的结果"
          onChange={e=>change({...goal,criteria:[...locked,...e.target.value.split('\n')]})}/>
      </label>
    </div>:<GoalFields {...{goal,change,roles,planning}}/>}
    <div className="right"><button onClick={close}>取消</button>
      <button className="primary" onClick={()=>apply(cleanGoal(goal))}>应用交付要求</button></div>
  </Sheet>
}
