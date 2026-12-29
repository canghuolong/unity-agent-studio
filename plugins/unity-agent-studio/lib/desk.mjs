import {randomInt} from 'node:crypto'

// The inbox is a view of the current project's records. Never persist a
// second task status or return model output / attachments with a list row.
const kinds=['reply','plan','review']
const defaults=['code','art','audio']
const pageSize=6

export function createDesk(db,detail,currentVerification,locked=()=>false){
  db.exec('CREATE TABLE IF NOT EXISTS task_visits(project TEXT PRIMARY KEY,task TEXT NOT NULL,tab INTEGER NOT NULL)')
  const remember=db.prepare('INSERT OR REPLACE INTO task_visits VALUES(?,?,?)')
  const last=db.prepare(`SELECT t.id,v.tab,json_extract(t.body,'$.role') role,
    json_extract(t.body,'$.status') status,substr(json_extract(t.body,'$.prompt'),1,90) prompt
    FROM task_visits v JOIN tasks t ON v.task=t.id AND v.project=t.project WHERE v.project=?
    AND NOT coalesce(json_extract(t.body,'$.archived'),0)`)
  const saved=db.prepare('SELECT task,kind,updated FROM task_drafts WHERE project=? AND body IS NOT NULL ORDER BY updated DESC')
  function visit(p){
    const t=detail(p.id)
    if(Object.keys(p).some(k=>!['id','path','tab'].includes(k))||!Number.isInteger(p.tab)||
       p.tab<0||p.tab>(t.status==='done'?3:2))throw Error('无效的任务位置')
    remember.run(t.path,t.id,p.tab)
    return {id:t.id}
  }
  const rows=db.prepare(`SELECT id,created,json_extract(body,'$.status') status,
    json_extract(body,'$.dispatch.approvedAt') approved,json_extract(body,'$.parent') parent,json_extract(body,'$.question.id') question,
    json_extract(body,'$.verdict') verdict,json_extract(body,'$.previousId') previous,json_extract(body,'$.archived') archived,
    coalesce(json_extract(body,'$.dispatch.seriesId'),json_extract(body,'$.dispatch.originId'),id) series,
    coalesce(json_extract(body,'$.dispatch.edition'),1) edition
    FROM tasks WHERE project=? ORDER BY created DESC,rowid DESC`)
  const read=db.prepare("SELECT value FROM prefs WHERE key='desk.pins:' || ?")
  const write=db.prepare("INSERT OR REPLACE INTO prefs VALUES ('desk.pins:' || ?,?)")
  const version=db.prepare('PRAGMA data_version')
  // A browser can retain explicit IDs and a revision across a service
  // restart. Do not let that snapshot match the first rebuilt index.
  let cache,revision=randomInt(2**47)
  function changed(t){
    if(!cache||cache.path!==t.path)return
    // Ordinary streaming log updates cannot change what needs attention.
    if(['running','queued'].includes(t.status)&&!t.question&&!cache.waiting.has(t.id)&&(!t.dispatch?.approvedAt||cache.batches.has(t.id)))return
    cache=null
  }
  function index(path){
    const external=version.get().data_version,verifying=currentVerification(path)
    if(cache?.path===path&&cache.external===external&&cache.verifying===verifying)return cache
    const reply=[],plan=[],latest=new Map(),continued=new Set(),batches=new Set()
    for(const r of rows.iterate(path)){
      if(r.status==='running'&&r.question)reply.push(r.id)
      if(r.parent)continue
      if(r.status==='review')plan.push(r.id)
      if(r.status!=='done'&&!r.approved)continue
      if(r.approved&&['running','queued'].includes(r.status))batches.add(r.id)
      if(r.status==='done'&&r.previous)continued.add(r.previous)
      // A late recheck of an old edition must not replace a newer edition.
      if(!latest.has(r.series)||latest.get(r.series).edition<r.edition)latest.set(r.series,r)
    }
    // Collapse versions before hiding archived rows so a previous delivery
    // cannot silently become the current one when its successor is archived.
    const current=new Map([...latest.values()].filter(r=>!r.archived).map(r=>[r.id,r]))
    const rework=new Map(),reviewDraft=new Set()
    for(const draft of saved.iterate(path)){
      if(draft.kind==='review')reviewDraft.add(draft.task)
      else if(['done','failed','stopped'].includes(current.get(draft.task)?.status))rework.set(draft.task,draft.updated)
    }
    plan.unshift(...rework.keys())
    const review=[...current.values()].filter(r=>r.status==='done'&&!rework.has(r.id)&&r.verdict!=='skipped'&&
      ((r.verdict??'pending')==='pending'||reviewDraft.has(r.id))&&!continued.has(r.id))
      .sort((a,b)=>b.created-a.created).map(({id,status,verdict})=>({id,status,verdict:verdict||'pending'}))
    const groups={reply,plan,review:review.map(t=>t.id)}
    const counts=Object.fromEntries(kinds.map(k=>[k,groups[k].length]))
    const selectable=review.filter(t=>t.id!==verifying&&!locked(path,t.id))
    cache={path,external,verifying,revision:++revision,groups,selectable,counts,rework,reviewDraft,batches,waiting:new Set([...reply,...plan])}
    return cache
  }
  function pins(path,profiles){
    const raw=read.get(path)?.value
    return (raw?JSON.parse(raw):defaults).filter(k=>profiles.has(k))
  }
  function pin({path,role,pinned},profiles){
    if(typeof role!=='string'||!profiles.has(role)||typeof pinned!=='boolean')throw Error('请选择当前项目可用的角色')
    const ids=new Set(pins(path,profiles))
    if(pinned)ids.add(role)
    else ids.delete(role)
    write.run(path,JSON.stringify([...ids]))
    return {pins:[...ids]}
  }
  function summary(path,profiles){
    const {counts,revision}=index(path)
    return {counts,revision,pins:pins(path,profiles),resume:last.get(path)||null}
  }
  function audioPair(t){
    // Only offer a direct shortcut when there is one unambiguous take.
    // The review screen checks ownership, index and digest before editing.
    if(t.dispatch?.phase!=='complete'||!t.audioSource||t.audio?.length!==1)return
    const clip=t.audio[0],edit=clip.refinement
    if(!edit?.sourceTaskId||edit.sourceTaskId===t.audioSource||!edit.sourceSha256||
      !Number.isSafeInteger(edit.sourceIndex)||edit.sourceIndex<0||edit.sourceIndex>3)return
    return {index:edit.sourceIndex,durationMs:clip.spec.durationMs}
  }
  function list({path,offset=0,kind=''}){
    if((kind!==''&&!kinds.includes(kind))||!Number.isSafeInteger(offset)||offset<0)throw Error('待办查询条件无效')
    const {groups,revision,rework,reviewDraft,verifying,selectable}=index(path)
    const items=[]
    let total=0
    for(const category of kind?[kind]:kinds){
      const group=groups[category],start=Math.max(0,offset-total)
      total+=group.length
      for(const id of group.slice(start,start+pageSize-items.length)){
        const t=detail(id)
        const pair=category==='review'&&audioPair(t)
        items.push({id,kind:category,...(pair&&{pair}),...((id===verifying||locked(path,id))&&{verifying:true}),role:t.role,created:t.created,prompt:t.prompt.slice(0,140),
          ...(category==='review'&&{status:t.status,verdict:t.verdict||'pending'}),
          ...(t.dispatch?.approvedAt&&{edition:t.dispatch.edition||1}),
          ...(rework.has(id)&&{rework:true,updated:rework.get(id)}),...(reviewDraft.has(id)&&{reviewDraft:true}),
          ...(category==='reply'&&{question:t.question.items[0].question.slice(0,180)})})
      }
    }
    return {items,total,pageSize,revision,...(kind==='review'&&{selectable:selectable.length})}
  }
  return {changed,summary,pin,list,visit,revision:path=>index(path).revision,reviews:path=>index(path).selectable}
}
