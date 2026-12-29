import React,{useState} from 'react'
import {Archive,ArchiveRestore,Plus} from 'lucide-react'
import {rpc} from './bridge'
import {customLabel} from '../plugins/unity-agent-studio/lib/role-id.mjs'

export const ProjectRoles=React.createContext({})
export function catalogFor(builtin,custom=[]){
  const roles={...builtin}
  for(const {role,base,name} of custom){
    const [group,icon,,color,suggestion]=builtin[base]
    roles[role]=[customLabel(role)||name,icon,'项目自定义 · '+group+'方向',color,suggestion]
  }
  return roles
}

export function Roster({path,role,allRoles,items,Sheet,disabled,dirty,apply}){
  const [dialog,show]=useState(''),[name,edit]=useState(''),[base,choose]=useState('code')
  const [error,fail]=useState(''),[busy,lock]=useState(false)
  const archived=items.filter(i=>i.archived)
  const current=items.find(i=>i.role===role)
  function open(key){show(key);fail('');edit('');choose('code')}
  async function commit(entry){
    if(busy)return
    lock(true);fail('')
    try{
      const result=entry?await rpc('agent.archive',{path,role:entry.role,archived:!entry.archived,revision:entry.revision}):
        await rpc('agent.create',{path,name:name.trim(),base})
      apply(result,entry&&!entry.archived?'lead':result.role)
      show('')
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  return <div className="ca-actions">
    <button className="outline" disabled={disabled} onClick={()=>open('add')}><Plus/>新建 Agent</button>
    {current&&<button className="link" disabled={disabled||dirty} title={dirty?'请先处理当前草稿':'保留历史和配置'} onClick={()=>open('archive')}><Archive/>归档 Agent</button>}
    {!!archived.length&&<button className="link" disabled={disabled} onClick={()=>open('restore')}><ArchiveRestore/>已归档 · {archived.length}</button>}
    {dialog&&<Sheet title={dialog==='add'?'新建项目 Agent':dialog==='archive'?'归档 Agent':'已归档的 Agent'} onClose={()=>{if(!busy)show('')}}>
      {dialog==='add'?<div className="ca-form">
        <label>Agent 名称<input aria-label="Agent 名称" maxLength={16} placeholder="例如 性能优化" autoFocus value={name} onChange={e=>edit(e.target.value)}/></label>
        <label>基础职责<select aria-label="基础职责" className="wf-select" value={base} onChange={e=>choose(e.target.value)}>
          {['code','design','art','test','review'].map(k=><option key={k} value={k}>{allRoles[k][0]}</option>)}
        </select></label>
        <p>从内置职责开始，默认只读，不继承其他 Agent 的权限或工具。创建后可单独配置提示词、模型和技能。名称创建后固定。</p>
        <div className="right"><button disabled={busy} onClick={()=>show('')}>取消</button>
          <button className="primary" disabled={busy||!name.trim()} onClick={()=>commit()}>创建并配置</button></div>
      </div>:dialog==='archive'?<>
        <p>从项目团队移除「{customLabel(current?.role)}」。历史记录和配置会保留，恢复前不能再派发给它。</p>
        <div className="right"><button onClick={()=>show('')}>取消</button><button className="primary" disabled={busy||!current} onClick={()=>commit(current)}>确认归档</button></div>
      </>:<div className="ca-form">{archived.map(item=><div key={item.role} className="between">
        <strong>{customLabel(item.role)} Agent</strong>
        <button className="outline" aria-label={'恢复'+customLabel(item.role)} disabled={busy} onClick={()=>commit(item)}><ArchiveRestore/>恢复配置</button>
      </div>)}</div>}
      {error&&<div className="notice warning" role="alert">{error}</div>}
    </Sheet>}
  </div>
}
