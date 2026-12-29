import React,{useEffect,useId,useState} from 'react'
import {ArrowRight,Check,GitFork,Library,RefreshCw,Save,Trash2} from 'lucide-react'
import {dependencyLevels,nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {gameWorkflows} from '../plugins/unity-agent-studio/lib/game-workflows.mjs'
import {rpc} from './bridge'
import {previewWorkflow} from './producer.mjs'

const states={queued:'排队中',running:'执行中',done:'已交付',failed:'失败',stopped:'已停止',
  pass:'建议通过',fail:'需修改',insufficient:'证据不足',waiting:'等你回复',keep:'沿用交付',paused:'因架构风险暂停'}
const target='{{目标}}'
const width=158,height=66,gap=54,pitch=78
function route(a,b){
  const x=a.x+width,y=a.y+height/2,end=b.y+height/2
  if(b.col>a.col+1){
    const lane=10+4*a.col
    return 'M'+x+' '+y+' H'+(x+14)+' Q'+(x+22)+' '+y+' '+(x+22)+' '+(y-10)+' V'+(lane+8)+
      ' Q'+(x+22)+' '+lane+' '+(x+30)+' '+lane+' H'+(b.x-30)+' Q'+(b.x-22)+' '+lane+' '+(b.x-22)+' '+(lane+8)+
      ' V'+(end-9)+' Q'+(b.x-22)+' '+end+' '+(b.x-14)+' '+end+' H'+(b.x-3)
  }
  return 'M'+x+' '+y+' C'+(x+gap*.52)+' '+y+' '+(b.x-gap*.52)+' '+end+' '+(b.x-3)+' '+end
}
export function DependencyGraph({rows,Icon,go,all=[],select,tools}){
  const marker='edge-'+useId().replace(/[^a-z0-9_-]/gi,'')
  const [focus,highlight]=useState('')
  let levels
  try{levels=dependencyLevels(rows)}catch(e){return <p role="alert" className="notice warning wg-invalid">{e.message}，请调整下方勾选项。</p>}
  if(!levels.length)return <p className="muted">添加成员后会在这里显示任务依赖。</p>
  const largest=Math.max(...levels.map(items=>items.length))
  const nodes=levels.flatMap((items,col)=>items.map((r,i)=>({
    r,col,x:10+col*(width+gap),y:26+pitch*(i+(largest-items.length)/2)
  })))
  const edges=nodes.flatMap(b=>b.r.dependsOn.map(id=>({a:nodes.find(n=>n.r.role===id),b})))
  const w=levels.length*(width+gap)-gap+20,h=pitch*largest+28
  return <section className="wg-graph" aria-label="任务依赖图">
    <div className="wg-line"><GitFork/><strong>任务依赖</strong><small>{rows.length} 个成员 · {levels.length} 个层级</small>{tools}</div>
    <div className="wg-scroll" tabIndex={0} aria-label="任务图，窄屏可横向滚动">
      <div className="wg-canvas" style={{width:w,height:h}}>
        <svg aria-hidden="true" width={w} height={h} viewBox={'0 0 '+w+' '+h}>
          <defs><marker id={marker} markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto"><path d="M0,0 L6,3 L0,6 z" fill="var(--icon)"/></marker></defs>
          {edges.map(({a,b})=><path key={a.r.role+':'+b.r.role} d={route(a,b)} fill="none" strokeWidth={1.6}
            stroke={focus===a.r.role||focus===b.r.role?'var(--purple)':'var(--icon)'} markerEnd={'url(#'+marker+')'}/>)}
        </svg>
        {nodes.map(({x,y,r})=>{
          const state=r.architecturePaused?'paused':all.find(t=>t.id===r.id)?.awaitingReply?'waiting':r.action==='keep'?'keep':r.decision||r.status
          const name=nameOf(r.role),deps=r.dependsOn.map(nameOf).join('、')
          const status=states[state]||(deps?(deps.length>5?'等待 '+r.dependsOn.length+' 项':'等待 '+deps):'可独立执行')
          const active=!!(go&&r.id||select)
          return <button type="button" className={'wg-node '+(state||'')} disabled={!active} key={r.role}
            title={name+' · '+r.task+' · '+r.criterion+(deps?' · 等待 '+deps:'')} style={{left:x,top:y,width,height}}
            onMouseEnter={()=>highlight(r.role)} onMouseLeave={()=>highlight('')} onFocus={()=>highlight(r.role)} onBlur={()=>highlight('')}
            aria-label={go&&r.id?'查看'+name+'交付':select?'编辑'+name+'任务':name+' · '+status}
            onClick={()=>go&&r.id?go(r.role,r.id):select?.(r.role)}>
            <Icon role={r.role} size={16}/><span><strong>{name}</strong><small>{status}</small></span>
          </button>
        })}
      </div>
    </div>
    <small><span className="wg-hint">左右滑动查看全图。</span>{edges.length?'箭头从前置任务指向依赖它的成员。':'这些任务没有前置依赖。'}{go?'点击成员查看记录。':select?'点击成员编辑任务。':''}</small>
  </section>
}

export function SaveWorkflow({task,rows,Sheet,disabled}){
  const [open,show]=useState(false),[name,edit]=useState(''),[busy,lock]=useState(false),[error,fail]=useState(''),[saved,mark]=useState('')
  const [replace,toggle]=useState(true)
  const source=task.dispatch.workflow
  // Older plans only recorded the id, revision and name.
  const canUpdate=source&&!(source.builtin??gameWorkflows.some(item=>item.id===source.id))
  const canReplace=!!task.prompt&&rows.some(r=>r.task.includes(task.prompt)||r.criterion.includes(task.prompt))
  async function save(update){
    lock(true);fail('')
    try{
      const text=s=>replace&&canReplace?s.replaceAll(task.prompt,target):s
      const tasks=rows.map(({role,task,criterion,dependsOn})=>({role,task:text(task),criterion:text(criterion),dependsOn}))
      await rpc('workflow.save',{path:task.path,name,tasks,...(update?{id:source.id,revision:source.revision}:{})})
      mark(name);show(false)
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  if(!task.path)return null
  return <>
    {saved&&<small className="wg-ok" role="status"><Check/>已保存模板 · {saved}</small>}
    <button className="link wg-save" type="button" disabled={disabled} onClick={()=>{edit(source?.name||'');mark('');fail('');show(true)}}><Save/>存为模板</button>
    {open&&<Sheet title="保存为项目模板" onClose={()=>show(false)}>
      <div className="wg-form">
        <label>模板名称<input autoFocus maxLength={54} value={name} onChange={e=>edit(e.target.value)} placeholder="例如 拾取特效与音效"/></label>
        <p>仅保存角色、任务、验收标准和依赖。可在任务中用 <code>{target}</code> 标记下一次要替换的内容。请检查文本中是否包含私密信息。</p>
        {canReplace&&<label className="wg-check"><input type="checkbox" checked={replace} onChange={e=>toggle(e.target.checked)}/>将本次目标原文换成占位符</label>}
        {error&&<p role="alert" className="warning">{error}</p>}
        <div className="right">{canUpdate&&<button className="outline" disabled={busy||!name.trim()} onClick={()=>save(true)}>更新原模板</button>}
          <button className="primary" disabled={busy||!name.trim()} onClick={()=>save(false)}>保存模板</button></div>
      </div>
    </Sheet>}
  </>
}

export function Workflows({data,Icon,go,openProject,initial}){
  const {path}=data
  const [list,load]=useState(),[selected,choose]=useState(initial||''),[prompt,edit]=useState('')
  const [error,fail]=useState(''),[busy,lock]=useState(false),[confirm,remove]=useState(false)
  const items=list?[...list.items,...list.examples]:[]
  const current=selected?items.find(item=>item.id===selected):items[0]
  const preview=current&&previewWorkflow(current,prompt.trim())
  const missing=current?.tasks.filter(t=>!data.agents[t.role])||[]
  function select(id){choose(id);remove(false);fail('')}
  async function refresh(){
    lock(true);fail('');remove(false)
    try{load(await rpc('workflow.list',{path}))}catch(e){fail(e.message)}finally{lock(false)}
  }
  useEffect(()=>{if(path)refresh()},[path])
  async function run(deleting=false){
    if(busy||!current)return
    lock(true);fail('')
    const {id,revision}=current
    try{
      if(deleting){
        await rpc('workflow.delete',{path,id,revision})
        select('');await refresh()
      }else{
        const result=await rpc('workflow.apply',{path,id,revision,prompt})
        go('lead',result.id)
      }
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  return <>
    <div className="between title ws-title"><div><h1>工作流模板</h1><p>按项目保存在本机。套用模板后先审核任务，再决定是否派发。</p></div>
      {path&&<button className="outline" disabled={busy} onClick={refresh}><RefreshCw/>刷新</button>}</div>
    {!path?<div className="card empty"><button className="primary" onClick={openProject}>连接 Unity 项目</button></div>:
      <div className="wg-layout">
        <section className="card wg-list">
          <div className="wg-line"><Library/><strong>我的模板</strong><small>{list?.items.length||0}</small></div>
          {list&&!list.items.length&&<p>可以在审核派发清单或查看交付时存为模板。</p>}
          {items.map(item=><React.Fragment key={item.id}>
            {item===list.examples[0]&&<div className="wg-line"><GitFork/><strong>内置示例</strong></div>}
            <button aria-pressed={current?.id===item.id} disabled={busy} onClick={()=>select(item.id)}>
              <strong>{item.name}</strong><small>{item.tasks.map(t=>nameOf(t.role)).join(' · ')}</small></button>
          </React.Fragment>)}
        </section>
        {list&&selected&&!current&&<p role="alert" className="notice warning">所选模板已不可用，请从列表重新选择。</p>}
        {current&&<section className="card wg-detail">
          <div className="wg-line"><h2>{current.name}</h2>
            {list.items.includes(current)&&(confirm?<><button className="link" onClick={()=>remove(false)}>取消</button>
              <button className="stop" disabled={busy} onClick={()=>run(true)}>确认删除</button></>:<button className="link wg-save" onClick={()=>remove(true)}><Trash2/>删除模板</button>)}</div>
          <DependencyGraph rows={preview.tasks} Icon={Icon}/>
          <div className="wg-form">
            <label>本次目标<input placeholder="例如 制作冰蓝色水晶拾取反馈" value={prompt} maxLength={300} onChange={e=>edit(e.target.value)}/></label>
            {preview.architecture&&<div className="dp-info" role="status">{preview.architecture.reason}。
              {preview.warning?<span className="warning">{preview.warning}，请在清单中调整。</span>:
                <>{preview.architecture.level==='required'?'先由架构师评估。':'审核清单时请核对并补齐架构依赖。'}
                  含架构评估和主控汇总预计调用 Codex {preview.tasks.length+1} 次。</>}
            </div>}
            {missing.length>0&&<p className="warning">请先恢复已归档角色 · {missing.map(r=>nameOf(r.role)).join('、')}</p>}
            <div className="wg-line"><small>生成清单不调用模型，默认只读或独立目录。</small>
              <button className="primary" disabled={busy||!!missing.length||!prompt.trim()} onClick={()=>run()}>生成待审核清单<ArrowRight/></button></div>
          </div>
          <ol>{preview.tasks.map(r=><li key={r.role}><strong>{nameOf(r.role)}</strong> · {r.task.replaceAll(target,()=>prompt.trim()||target)}
            <small>验收 · {r.criterion.replaceAll(target,()=>prompt.trim()||target)}</small></li>)}</ol>
        </section>}
      </div>}
    {error&&<div role="alert" className="notice warning">{error}</div>}
  </>
}
