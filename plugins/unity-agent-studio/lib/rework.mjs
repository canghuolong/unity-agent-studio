import {checkedTasks,nameOf} from './dispatch.mjs'
import {conversationHistory} from './conversation.mjs'

const validText=s=>typeof s==='string'&&s.trim()&&s.length<=1600&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)
const seriesOf=t=>t.dispatch.seriesId||t.dispatch.originId||t.id
const only=(obj,allowed)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(key=>allowed.includes(key))
function checkBatch(root){
  const plan=root.dispatch
  const finished=root.status==='done'&&plan?.phase==='complete'
  const interrupted=['failed','stopped'].includes(root.status)&&plan?.phase===root.status
  if(root.role!=='lead'||(!finished&&!interrupted)||!plan?.approvedAt||!plan.tasks?.length)
    throw Error('请选择已完成或已中断的主控派发')
}

// Ownership is always resolved from approved server records. A retained
// worker keeps its original task ID, parent, attachments, verdict and WAVs.
export function memberOf(root,row,detail){
  const child=detail(row.id)
  const parent=row.sourceParent||root.dispatch.originId||root.id
  if(!child.dispatched||child.parent!==parent||child.role!==row.role||child.status!==row.status||
    !['done','stopped','failed'].includes(child.status))throw Error('原派发成员或交付状态不匹配')
  if(row.sourceParent){
    const owner=detail(parent)
    if(!owner.dispatch?.approvedAt||seriesOf(owner)!==seriesOf(root)||
       !owner.dispatch.tasks.some(r=>r.role===row.role&&r.id===child.id&&!r.sourceParent))
      throw Error('无法核对历史交付来源')
  }
  return child
}

export function createVersions(db,detail){
  const list=db.prepare(`SELECT id,created,json_extract(body,'$.status') status,
    json_extract(body,'$.verdict') verdict,json_extract(body,'$.dispatch.edition') edition,
    json_array_length(body,'$.audio') clipCount,
    json_extract(body,'$.dispatch.recheckOf') recheckOf,json_extract(body,'$.dispatch.tasks') tasks
    FROM tasks WHERE project=? AND json_extract(body,'$.role')='lead'
    AND json_extract(body,'$.dispatch.approvedAt') IS NOT NULL
    AND COALESCE(json_extract(body,'$.dispatch.seriesId'),json_extract(body,'$.dispatch.originId'),id)=?
    ORDER BY created,rowid`)
  function versions(id){
    const root=detail(id)
    checkBatch(root)
    const seriesId=seriesOf(root)
    const items=list.all(root.path,seriesId).map(r=>({
      id:r.id,created:r.created,edition:r.edition||1,clipCount:r.clipCount||0,status:r.status,verdict:r.verdict||'pending',
      kind:r.recheckOf?'recheck':r.edition>1?'rework':'original',
      tasks:JSON.parse(r.tasks).map(({id,role,status,action,feedback,clipIndex})=>({id,role,status,action,feedback,clipIndex}))
    }))
    let latest
    for(const item of items)if(!latest||item.edition>=latest.edition)latest=item
    return {seriesId,latestId:latest?.id,items}
  }
  // Drafts and approvals must resolve sources against the same series and role.
  function resolveSource(prior,items,row,sourceId=row.id){
    const {role}=row
    const from=sourceId===row.id?prior:items.find(t=>t.status==='done'&&t.tasks.some(r=>r.role===role&&r.id===sourceId&&r.status==='done'))
    if(!from)throw Error('所选版本不属于本次派发或角色')
    const root=from===prior?prior:detail(from.id)
    const source=root.dispatch.tasks.find(r=>r.role===role&&r.id===sourceId)
    return {source,child:memberOf(root,source,detail)}
  }
  function prepare(p,profiles){
    if(!only(p,['id','path','version','approved','tasks','revisions','parallel','branch','contextToken','useMemory','deliveryVersion','draftRevision'])||p.approved!==true)
      throw Error('请明确审核本次返工安排')
    const prior=detail(p.id),{seriesId,latestId,items}=versions(p.id)
    if(latestId!==p.id)throw Error('已有更新的交付，请在最新版本返工')
    if(p.version!==prior.dispatch.version)throw Error('派发版本已变更，请重新审核')
    const original=prior.dispatch.tasks
    if(!Array.isArray(p.tasks)||p.tasks.length!==original.length||!p.tasks.length||
      new Set(p.tasks.map(r=>r?.role)).size!==original.length)throw Error('请逐项指定保留、返工或复验')
    const workers=new Map(),retained=new Map()
    const changes=p.tasks.filter(r=>r?.action==='revise').map(r=>r.role)
    const rows=original.map(row=>{
      const input=p.tasks.find(r=>r?.role===row.role)
      if(!input||!['keep','revise','retest'].includes(input.action))throw Error('返工角色或操作无效')
      const {role,task,criterion,dependsOn}=row
      const {source,child}=resolveSource(prior,items,row,input.sourceId)
      if(input.action==='keep'){
        if(!only(input,['role','action','sourceId'])||child.status!=='done')throw Error('只能保留已完成的原始交付，未交付项请返工')
        retained.set(role,child)
        const {decision,evidence,feedback,clipIndex,...keep}=source
        return {...keep,action:'keep',sourceParent:child.parent}
      }
      const keys=['role','action','sourceId','feedback','access']
      if(role==='audio')keys.push('renderAudio','clipIndex','refineOnly')
      if(!only(input,keys)||!validText(input.feedback))throw Error(nameOf(role)+'需要 1 至 1600 字的修改意见或复验要求')
      const history=conversationHistory(child.id,role,detail,!!p.path&&profiles[role]?.access==='isolated')
      const feedback=input.feedback.trim(),clip=input.clipIndex
      if(clip!==undefined&&(!Number.isSafeInteger(clip)||clip<0||!child.audio?.[clip]))throw Error('所选音效版本不存在')
      const refine=input.refineOnly
      if(refine!==undefined&&(typeof refine!=='boolean'||(refine&&(!input.renderAudio||clip===undefined||input.action!=='revise'))))
        throw Error('请为音效修改选定一个原始 WAV 并启用合成')
      const prompt=[task,clip===undefined?'':'以音效 '+String.fromCharCode(65+clip)+'（'+child.audio[clip].name+'，'+role+'.wav.'+(clip+1)+'）为基础。',
        refine?'只精修所选原 WAV。原任务中的合成方式改为调用 studio_refine_sfx，直接交付精修附件。':'',
        (input.action==='retest'?'复验要求':'本轮修改意见')+'　'+feedback].filter(Boolean).join('\n')
      workers.set(role,{history,previous:{row:source,child},prompt})
      const deps=input.action==='retest'?[...new Set([...dependsOn,...changes.filter(r=>r!==role)])]:[...dependsOn]
      return {role,task,criterion,...(row.kind&&{kind:row.kind}),dependsOn:deps,action:input.action,access:input.access,feedback,
        ...(clip!==undefined&&{clipIndex:clip}),...(refine&&{refineOnly:true}),...(role==='audio'&&{renderAudio:input.renderAudio})}
    })
    if(prior.status==='done'&&!workers.size&&!rows.some((r,i)=>r.id!==original[i].id))throw Error('请选择历史交付，或至少选择一个角色返工或复验')
    // Retained rows are finished inputs and need no new capability grants.
    const graph=rows.map(r=>r.action==='keep'?{role:r.role,task:r.task,criterion:r.criterion,dependsOn:[]}:
      {role:r.role,task:r.task,criterion:r.criterion,dependsOn:r.dependsOn})
    checkedTasks(graph,undefined,original.map(row=>row.role))
    const fresh=rows.filter(r=>workers.has(r.role)).map(r=>({
      role:r.role,task:r.task,criterion:r.criterion,dependsOn:r.dependsOn.filter(k=>workers.has(k)),access:r.access,
      ...(r.role==='audio'&&{renderAudio:r.renderAudio})
    }))
    if(fresh.length)checkedTasks(fresh,profiles)
    return {prior,rows,workers,retained,seriesId,edition:(prior.dispatch.edition||1)+1,goal:detail(seriesId).prompt}
  }
  return {versions,prepare,resolveSource}
}
