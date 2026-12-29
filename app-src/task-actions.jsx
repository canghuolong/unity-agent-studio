import React,{useLayoutEffect,useRef,useState} from 'react'
import {Archive,ArchiveRestore,ClipboardCheck,ClipboardMinus,LoaderCircle,Trash2,TriangleAlert} from 'lucide-react'
import {rpc} from './bridge'

const selectable=t=>!t.verifying&&['done','failed','stopped'].includes(t.status)
const pending=t=>t.status==='done'&&(!t.verdict||t.verdict==='pending')
const skipped=t=>t.status==='done'&&t.verdict==='skipped'

function DeleteTasks({preview,roles,Sheet,busy,cancel,confirm}){
  const [checked,check]=useState(false)
  const {items,ids,memories,candidates}=preview
  const chosen=items.filter(t=>ids.has(t.id)),related=items.filter(t=>!ids.has(t.id))
  const extras=['验收记录','附件','草稿']
  if(preview.corrections)extras.push(preview.corrections+' 轮补测或纠错记录')
  if(memories)extras.push(memories+' 条项目记忆')
  if(candidates)extras.push(candidates+' 条待审核知识候选')
  function group(title,rows){
    return rows.length>0&&<section>
      <h3>{title} · {rows.length} 项</h3>
      <ul>{rows.map(t=><li key={t.id}>
        <small>{roles[t.role]?.[0]||t.role} Agent · {new Date(t.created).toLocaleString('zh-CN')}{t.archived?' · 已归档':''}</small>
        <div>{t.prompt}</div>
      </li>)}</ul>
    </section>
  }
  return <Sheet title="删除任务" onClose={cancel}>
    <div className="task-delete">
      <strong><TriangleAlert/>将永久删除 {items.length} 项任务，无法恢复。</strong>
      {!!related.length&&<p>已选 {chosen.length} 项，另有 {related.length} 项关联任务会一并删除。请核对下方两组记录。</p>}
      <div className="task-delete-list" tabIndex={0} aria-label="将删除的任务">
        {group('已选任务',chosen)}
        {group('一并删除的关联任务',related)}
      </div>
      <p>同时删除这些任务的{extras.join('、')}。项目文件和已批准的知识会保留。</p>
      <label><input type="checkbox" checked={checked} disabled={busy} onChange={e=>check(e.target.checked)}/>
        我已核对删除范围，知晓删除后无法恢复</label>
      <div className="right">
        <button autoFocus disabled={busy} onClick={cancel}>取消</button>
        <button className="task-delete-confirm" disabled={busy||!checked} onClick={confirm}>
          {busy?<LoaderCircle className="spin"/>:<Trash2/>}确认删除
        </button>
      </div>
    </div>
  </Sheet>
}

const empty={chosen:new Map()}
export function useTaskActions({data,items=[],scope,across,total,changed,roles,Sheet}){
  const [{chosen,snapshot},select]=useState(empty),[preview,show]=useState(null)
  const [busy,lock]=useState(false),[error,fail]=useState('')
  const [notice,report]=useState('')
  React.useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>report(''),3500)
    return ()=>clearTimeout(timer)
  },[notice])
  const running=useRef(false),generation=useRef(0)
  const revision=data.desk.revision
  // Page changes keep the selection. Filter and data changes invalidate even
  // an in-flight select-all or deletion preview.
  useLayoutEffect(()=>{
    select(empty);show(null);fail('')
    return ()=>{generation.current++}
  },[data.path,scope,revision])
  const available=items.filter(selectable),onPage=available.filter(t=>chosen.has(t.id)).length
  const count=chosen.size,all=onPage>0&&onPage===available.length,frozen=busy||!!preview
  const rows=count?[...chosen.values()]:available
  const restore=rows.length>0&&rows.every(t=>t.archived),unskip=rows.length>0&&rows.every(skipped)
  const canReview=unskip||rows.every(pending)
  const other=count&&!canReview?rows.filter(t=>!pending(t)):[]
  function choose(next){select(next);fail('');report('')}
  function toggle(tasks,checked){
    const next=new Map(chosen)
    for(const t of tasks){
      if(checked)next.set(t.id,t)
      else next.delete(t.id)
    }
    choose(next.size?{chosen:next,snapshot}:empty)
  }
  function cancel(){if(!running.current)show(null)}
  async function run(operation,confirmation){
    if((!count&&operation!=='select')||running.current)return
    running.current=true;lock(true);fail('')
    const seq=generation.current
    try{
      if(operation==='select'){
        const result=await rpc('tasks.selection',{path:data.path,revision,...across})
        if(seq!==generation.current)return
        if(!result.items.length)throw Error('当前筛选下没有可批量操作的任务。')
        choose({chosen:new Map(result.items.map(t=>[t.id,t])),snapshot:result})
        return
      }
      const ids=[...chosen.keys()]
      const except=snapshot?.items.filter(t=>!chosen.has(t.id)).map(t=>t.id)
      const target=snapshot&&except.length+count===snapshot.items.length&&except.length<count
        ?{selection:snapshot.selection,except}:{ids,revision}
      const result=await rpc('tasks.manage',{path:data.path,...target,operation,
        ...(confirmation&&{token:confirmation.token,confirmed:true})})
      if(operation==='delete'&&!confirmation){
        if(seq!==generation.current)return
        const affected=new Set(result.items.map(t=>t.id))
        if(!result.token||!ids.every(id=>affected.has(id)))throw Error('删除范围已变化，请刷新后重试。')
        show({...result,ids:chosen})
        return
      }
      if(seq===generation.current){
        show(null);select(empty)
        const label={skip:'已标记为无需验收',unskip:'已恢复验收',archive:'已归档',restore:'已取消归档',delete:'已删除'}
        report(result.ids.length+' 项任务'+label[operation])
      }
      await changed({ids:result.ids,operation})
    }catch(e){
      if(seq===generation.current){show(null);fail(e.message)}
    }finally{running.current=false;lock(false)}
  }
  function checkbox(t){
    return <label className="task-select-row" title={t.verifying?'请等待质量检查结束后再选择':selectable(t)?undefined:'只能选择已完成、已失败或已停止的任务'}>
      <input type="checkbox" aria-label={'选择任务 '+t.prompt} disabled={frozen||!selectable(t)} checked={chosen.has(t.id)}
        onChange={e=>toggle([t],e.target.checked)}/>
    </label>
  }
  const bar=<>
    {notice&&<div className="task-notice" role="status">{notice}</div>}
    {items.length>0&&<div className="task-actions" role="group" aria-label="批量管理任务" aria-busy={busy}>
      <label>
        <input type="checkbox" checked={all} disabled={frozen||!available.length}
          ref={el=>{if(el)el.indeterminate=!!onPage&&!all}}
          onChange={e=>toggle(available,e.target.checked)}/>
        全选本页
      </label>
      {across&&count!==snapshot?.items.length&&<button className="link" aria-label="跨页全选" disabled={frozen}
        title="选中当前筛选下所有页面中可操作的任务" onClick={()=>run('select')}>跨页全选{total?' '+total+' 项':''}</button>}
      <small aria-live="polite">已选 {count} 项{count>onPage?'（跨页）':''}</small>
      {!!count&&across&&<button className="link" disabled={frozen} onClick={()=>choose(empty)}>清空选择</button>}
      <div className="task-actions-buttons">
        {busy&&!preview&&<LoaderCircle className="spin"/>}
        <button disabled={frozen||!count||!canReview} onClick={()=>run(unskip?'unskip':'skip')}
          title={unskip?'重新列为待验收':'移出待验收，保留任务记录，不会标为验收通过'}>
          {unskip?<ClipboardCheck/>:<ClipboardMinus/>}{unskip?'恢复验收':'无需验收'}
        </button>
        <button disabled={frozen||!count||(!restore&&rows.some(t=>t.archived))} onClick={()=>run(restore?'restore':'archive')}>
          {restore?<ArchiveRestore/>:<Archive/>}{restore?'取消归档':'归档'}
        </button>
        <button className="task-actions-remove" disabled={frozen||!count} onClick={()=>run('delete')}><Trash2/>删除</button>
      </div>
      {other.length>0&&<small className="task-actions-note">仅待验收任务可设为无需验收。
        {other.length<count?<button className="link" disabled={frozen} onClick={()=>toggle(other,false)}>仅保留待验收的 {count-other.length} 项</button>
          :'仅勾选无需验收的任务可恢复验收。'}
      </small>}
      {error&&<div role="alert" className="notice warning task-actions-note">{error}</div>}
    </div>}
    {preview&&<DeleteTasks {...{preview,roles,Sheet,busy,cancel}} confirm={()=>run('delete',preview)}/>}
  </>
  return {bar,checkbox}
}
