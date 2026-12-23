// The inbox is a view of the current project's records. Never persist a
// second task status or return model output / attachments with a list row.
const kinds=['reply','plan','review']
const defaults=['code','art','audio']
const pageSize=6

export function createDesk(db,detail){
  const rows=db.prepare(`SELECT id,created,json_extract(body,'$.status') status,
    json_extract(body,'$.parent') parent,json_extract(body,'$.question.id') question,
    json_extract(body,'$.verdict') verdict,json_extract(body,'$.previousId') previous,
    coalesce(json_extract(body,'$.dispatch.seriesId'),json_extract(body,'$.dispatch.originId'),id) series,
    coalesce(json_extract(body,'$.dispatch.edition'),1) edition
    FROM tasks WHERE project=? ORDER BY created DESC,rowid DESC`)
  const read=db.prepare("SELECT value FROM prefs WHERE key='desk.pins:' || ?")
  const write=db.prepare("INSERT OR REPLACE INTO prefs VALUES ('desk.pins:' || ?,?)")
  const version=db.prepare('PRAGMA data_version')
  let cache,revision=0
  function changed(t){
    if(!cache||cache.path!==t.path)return
    // Ordinary streaming log updates cannot change what needs attention.
    if(['running','queued'].includes(t.status)&&!t.question&&!cache.waiting.has(t.id))return
    cache=null
  }
  function index(path){
    const external=version.get().data_version
    if(cache?.path===path&&cache.external===external)return cache
    const reply=[],plan=[],latest=new Map(),continued=new Set()
    for(const r of rows.iterate(path)){
      if(r.status==='running'&&r.question)reply.push(r.id)
      if(r.parent)continue
      if(r.status==='review')plan.push(r.id)
      if(r.status!=='done')continue
      if(r.previous)continued.add(r.previous)
      // A late recheck of an old edition must not replace a newer edition.
      if(!latest.has(r.series)||latest.get(r.series).edition<r.edition)latest.set(r.series,r)
    }
    const review=[...latest.values()].filter(r=>(r.verdict??'pending')==='pending'&&!continued.has(r.id))
      .sort((a,b)=>b.created-a.created).map(r=>r.id)
    const groups={reply,plan,review}
    const counts=Object.fromEntries(kinds.map(k=>[k,groups[k].length]))
    cache={path,external,revision:++revision,groups,counts,waiting:new Set([...reply,...plan])}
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
    return {counts,revision,pins:pins(path,profiles)}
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
    const {groups,revision}=index(path)
    const items=[]
    let total=0
    for(const category of kind?[kind]:kinds){
      const group=groups[category],start=Math.max(0,offset-total)
      total+=group.length
      for(const id of group.slice(start,start+pageSize-items.length)){
        const t=detail(id)
        const pair=category==='review'&&audioPair(t)
        items.push({id,kind:category,...(pair&&{pair}),role:t.role,created:t.created,prompt:t.prompt.slice(0,140),
          ...(t.dispatch?.approvedAt&&{edition:t.dispatch.edition||1}),
          ...(category==='reply'&&{question:t.question.items[0].question.slice(0,180)})})
      }
    }
    return {items,total,pageSize,revision}
  }
  return {changed,summary,pin,list}
}
