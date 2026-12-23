import React from 'react'
import {TriangleAlert,Info} from 'lucide-react'
import {promptTargets,schedulingIssue,taskLimit} from '../plugins/unity-agent-studio/lib/parallel.mjs'

function advice({data,roles,active,role,request,draft}){
  if(!active.length||(!draft.trim()&&active.some(t=>t.role===role)))return ''
  const issue=schedulingIssue(active,request,data.parallelFullAccess)
  if(issue)return issue
  const writers=(data.parallelRuns||[]).filter(r=>r.role!==role)
  if(!writers.length)return ''
  const names=writers.map(r=>roles[r.role][0]).join('、')
  if(!request.fullAccess)return names+' Agent 正在写入，读取的内容可能发生变化。'
  const targets=promptTargets(draft,data.path||data.scratch)
  for(const peer of writers){
    const shared=peer.files.find(file=>targets.has(file.toLowerCase()))
    if(shared)return '可能同时修改 '+shared+' · '+roles[peer.role][0]+' Agent 也涉及此文件。可直接发送。'
  }
  return '将与'+names+' Agent 并行写入。请尽量分开修改范围，避免覆盖同一文件。'
}

export function ParallelBar({saving,sending,change,...props}){
  const {data,active}=props
  const enabled=!!data.parallelFullAccess
  const note=props.live?'':advice(props)
  const scope=data.path?'本项目':'独立空间'
  return <>
    <div className="parallel-bar">
      <button type="button" role="switch" aria-label="允许完全权限并行" aria-checked={enabled} disabled={saving||sending}
        title={scope+'内允许不同角色的完全权限和只读任务并行。文件冲突只提醒，停用后已有任务会继续执行。'}
        onClick={()=>change(!enabled)}><i/>完全权限并行</button>
      <span>{saving?'保存中…':scope}</span>
      <span className="parallel-count">{active.some(t=>t.team)?'团队协作中':active.some(t=>t.writable&&!t.fullAccess)?'普通写入中':active.filter(t=>t.dispatchPhase!=='executing').length+' / '+taskLimit+' 运行中'}</span>
    </div>
    {note&&<div role="status" className="notice am-advice am-risk"><Info/><span>{note}</span></div>}
  </>
}

export function FileWarnings({task,roles}){
  if(!task?.conflicts?.length)return null
  return <div className="notice am-risk parallel-warning" role="status">
    <TriangleAlert/><div><strong>文件冲突提醒</strong> · 多个角色可能修改同一文件，请核对改动。
    {task.conflicts.map(({role,path})=><div key={role+':'+path}>{roles[role][0]} Agent · <code>{path}</code></div>)}
    </div>
  </div>
}
