import {createHash,randomUUID} from 'node:crypto'

// Follow references backwards. A newer turn can go away on its own, but its
// source must not disappear while the turn is still readable. Owned children
// and paired reviews form a unit. Retained deliveries keep their old owner.
function deletionScope(rows,ids){
  const dependents=new Map()
  function link(source,id){
    if(!source||source===id)return
    if(!dependents.has(source))dependents.set(source,new Set())
    dependents.get(source).add(id)
  }
  for(const {id,body,review,draft} of rows){
    const t=JSON.parse(body),plan=t.dispatch
    for(const other of [t.parent,t.peer?.id]){
      if(!other)continue
      link(other,id)
      link(id,other)
    }
    for(const source of [t.previousId,t.conversationId,t.audioSource,plan?.seriesId,
      plan?.originId,plan?.previousBatchId,plan?.recheckOf])link(source,id)
    for(const clip of t.audio||[])link(clip.refinement?.sourceTaskId,id)
    for(const row of plan?.tasks||[]){
      link(row.id,id)
      link(row.sourceParent,id)
    }
    if(draft)for(const row of JSON.parse(draft).rows||[])link(row.sourceId,id)
    if(!review)continue
    const acceptance=JSON.parse(review)
    function selected(selection){
      link(selection?.from,id)
      for(const pick of selection?.picks||[])link(pick.taskId,id)
    }
    selected(acceptance.selection)
    for(const selection of acceptance.selectionHistory||[])selected(selection)
    for(const past of acceptance.history||[]){
      selected(past.selection)
      for(const run of past.tests||[])link(run.taskId,id)
    }
  }
  const scope=new Set(ids)
  // Set iteration also visits newly discovered dependents, once per task.
  for(const id of scope)for(const next of dependents.get(id)||[])scope.add(next)
  return [...scope]
}

export function createTaskDeletion(db){
  const previews=new Map()
  const references=db.prepare(`SELECT t.id,t.body,a.body review,d.body draft FROM tasks t
    LEFT JOIN acceptance a ON a.task=t.id
    LEFT JOIN task_drafts d ON d.project=t.project AND d.task=t.id AND d.kind='rework'
    WHERE t.project=? ORDER BY t.rowid`)
  const selected=' IN (SELECT value FROM json_each(?))'
  const erase=db.prepare('DELETE FROM tasks WHERE id'+selected+' AND project=?')
  const visits=db.prepare('DELETE FROM task_visits WHERE task'+selected+' AND project=?')
  // The project document and past knowledge decisions are independent of
  // the source. Only pending proposals should be withdrawn with the task.
  const records=['acceptance','review_files','sounds','implementation_runs','task_drafts',
    'project_memory','knowledge_inbox'].map(table=>{
    const scoped=['task_drafts','project_memory','knowledge_inbox'].includes(table)
    const where=table+' WHERE task'+selected+(scoped?' AND project=?':'')+
      (table==='knowledge_inbox'?" AND status='pending'":'')
    return {table,scoped,read:db.prepare('SELECT * FROM '+where+' ORDER BY rowid'),
      clear:db.prepare('DELETE FROM '+where)}
  })
  // The caller holds BEGIN IMMEDIATE through validation and all deletes.
  return function remove(path,ids,{token,confirmed},assertIdle){
    const preview=token===undefined&&confirmed===undefined
    const ticket=previews.get(token)
    if(!preview){
      if(confirmed!==true||!ticket||ticket.expires<=Date.now())throw Error('请重新预览并确认删除任务')
      previews.delete(token)
    }
    const scope=deletionScope(references.iterate(path),ids)
    const hash=createHash('sha256').update(JSON.stringify([path,ids,scope]))
    const items=scope.map(id=>{
      const task=assertIdle(id)
      if(task.path!==path||task.id!==id)throw Error('当前项目没有这项任务')
      hash.update(JSON.stringify(task))
      return {id,role:task.role,prompt:task.prompt.slice(0,140),created:task.created,archived:!!task.archived}
    })
    const keys=JSON.stringify(scope)
    let memories=0,candidates=0
    for(const {table,scoped,read} of records){
      hash.update(table)
      for(const row of read.iterate(...(scoped?[keys,path]:[keys]))){
        if(table==='project_memory'&&row.content!==null)memories++
        if(table==='knowledge_inbox')candidates++
        const bytes=table==='review_files'?row.content:row.wav
        if(bytes){
          hash.update(bytes)
          delete row.content
          delete row.wav
        }
        hash.update(JSON.stringify(row))
      }
    }
    const fingerprint=hash.digest('hex')
    if(preview){
      if(previews.size>=32)previews.delete(previews.keys().next().value)
      const token=randomUUID()
      previews.set(token,{fingerprint,expires:Date.now()+5*60_000})
      return {token,items,memories,candidates}
    }
    if(ticket.fingerprint!==fingerprint)throw Error('任务或关联资料已变更，请重新预览并确认删除')
    for(const {scoped,clear} of records)clear.run(...(scoped?[keys,path]:[keys]))
    visits.run(keys,path)
    if(erase.run(keys,path).changes!==scope.length)throw Error('任务已变更，请刷新后重试')
    return {ids:scope}
  }
}
