import React,{useLayoutEffect,useRef,useState} from 'react'
import {Archive,ArchiveRestore,ClipboardCheck,ClipboardMinus,LoaderCircle,Trash2,TriangleAlert} from 'lucide-react'
import {rpc} from './bridge'

const selectable=t=>['done','failed','stopped'].includes(t.status)
const pending=t=>t.status==='done'&&(!t.verdict||t.verdict==='pending')
const skipped=t=>t.status==='done'&&t.verdict==='skipped'

function DeleteTasks({preview,roles,Sheet,busy,cancel,confirm}){
  const [checked,check]=useState(false)
  const {items,ids,memories,candidates}=preview
  const chosen=items.filter(t=>ids.includes(t.id)),related=items.filter(t=>!ids.includes(t.id))
  const extras=['验收记录','附件','草稿']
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

export function useTaskActions({data,items=[],scope,changed,roles,Sheet}){
  const [ids,select]=useState([]),[preview,show]=useState(null)
  const [busy,lock]=useState(false),[error,fail]=useState('')
  const [notice,report]=useState('')
  React.useEffect(()=>{
    if(!notice)return
    const timer=setTimeout(()=>report(''),3500)
    return ()=>clearTimeout(timer)
  },[notice])
  const running=useRef(false),generation=useRef(0)
  const page=JSON.stringify([data.path,scope,items.map(t=>[t.id,t.status,t.verdict,t.archived])])
  // Invalidate an in-flight preview when the user changes page or a poll changes the rows.
  useLayoutEffect(()=>{
    select([]);show(null);fail('')
    return ()=>{generation.current++}
  },[page])
  const available=items.filter(selectable),chosen=available.filter(t=>ids.includes(t.id))
  const count=chosen.length,all=count>0&&count===available.length,frozen=busy||!!preview
  const rows=count?chosen:available
  const restore=rows.length>0&&rows.every(t=>t.archived),unskip=rows.length>0&&rows.every(skipped)
  const canReview=unskip||rows.every(pending)
  function choose(next){select(next);fail('');report('')}
  function cancel(){if(!running.current)show(null)}
  async function run(operation,confirmation){
    if(!count||running.current)return
    running.current=true;lock(true);fail('')
    const seq=generation.current
    try{
      const result=await rpc('tasks.manage',{path:data.path,ids,operation,
        ...(confirmation&&{token:confirmation.token,confirmed:true})})
      if(operation==='delete'&&!confirmation){
        if(seq!==generation.current)return
        if(!result.token||!ids.every(id=>result.items.some(t=>t.id===id)))throw Error('删除范围已变化，请刷新后重试。')
        show({...result,ids})
        return
      }
      if(seq===generation.current){
        show(null);select([])
        const label={skip:'已标记为无需验收',unskip:'已恢复验收',archive:'已归档',restore:'已取消归档',delete:'已删除'}
        report(result.ids.length+' 项任务'+label[operation])
      }
      await changed({ids:result.ids,operation})
    }catch(e){
      if(seq===generation.current){show(null);fail(e.message)}
    }finally{running.current=false;lock(false)}
  }
  function checkbox(t){
    return <label className="task-select-row" title={selectable(t)?undefined:'只能选择已完成、已失败或已停止的任务'}>
      <input type="checkbox" aria-label={'选择任务 '+t.prompt} disabled={frozen||!selectable(t)} checked={ids.includes(t.id)}
        onChange={e=>choose(e.target.checked?[...ids,t.id]:ids.filter(id=>id!==t.id))}/>
    </label>
  }
  const bar=<>
    {notice&&<div className="task-notice" role="status">{notice}</div>}
    {items.length>0&&<div className="task-actions" role="group" aria-label="批量管理任务" aria-busy={busy}>
      <label>
        <input type="checkbox" checked={all} disabled={frozen||!available.length}
          ref={el=>{if(el)el.indeterminate=!!count&&!all}}
          onChange={e=>choose(e.target.checked?available.map(t=>t.id):[])}/>
        全选本页
      </label>
      <small aria-live="polite">已选 {count} 项</small>
      <div className="task-actions-buttons">
        {busy&&!preview&&<LoaderCircle className="spin"/>}
        <button disabled={frozen||!count||!canReview} onClick={()=>run(unskip?'unskip':'skip')}
          title={unskip?'重新列为待验收':'移出待验收，保留任务记录，不会标为验收通过'}>
          {unskip?<ClipboardCheck/>:<ClipboardMinus/>}{unskip?'恢复验收':'无需验收'}
        </button>
        <button disabled={frozen||!count||(!restore&&chosen.some(t=>t.archived))} onClick={()=>run(restore?'restore':'archive')}>
          {restore?<ArchiveRestore/>:<Archive/>}{restore?'取消归档':'归档'}
        </button>
        <button className="task-actions-remove" disabled={frozen||!count} onClick={()=>run('delete')}><Trash2/>删除</button>
      </div>
      {!!count&&!canReview&&<small className="task-actions-note">仅勾选待验收任务可设为无需验收。仅勾选无需验收的任务可恢复验收。</small>}
      {error&&<div role="alert" className="notice warning task-actions-note">{error}</div>}
    </div>}
    {preview&&<DeleteTasks {...{preview,roles,Sheet,busy,cancel}} confirm={()=>run('delete',preview)}/>}
  </>
  return {bar,checkbox}
}
