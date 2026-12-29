import {randomUUID} from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {accessChoices,reworkInputs} from './dispatch.mjs'
import {digest} from './evidence.mjs'

const only=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).every(k=>keys.includes(k))
const text=(s,max)=>typeof s==='string'&&s.length<=max&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)
const changed='草稿已在其他窗口更新或移除，请重新加载。'
const outdated='交付、项目资料或权限已变更，请重新核对草稿。'

// Only editable producer fields. A recommendation, role configuration or
// permission must always be derived again from the active project.
function checkProducer(value){
  const identifier=s=>s===undefined||typeof s==='string'&&/^[a-z0-9-]{0,48}$/.test(s)
  const fields=['path','current','target','range','reason','rollback']
  if(!only(value,['goal','mode','scene','specialty','tuning'])||
    value.goal!==undefined&&!text(value.goal,4600)||
    value.mode!==undefined&&!['auto','quick','standard','full'].includes(value.mode)||
    !identifier(value.scene)||!identifier(value.specialty)||
    value.tuning!==undefined&&(!only(value.tuning,fields)||Object.values(value.tuning).some(x=>!text(x,240))))
    throw Error('制作人草稿的字段或长度无效')
}

function checkReview(value,record){
  if(!only(value,['version','items'])||value.version!==record.version)throw Error('验收记录已变更，请重新核对')
  if(!Array.isArray(value.items)||value.items.length!==record.length||
    value.items.some(i=>!only(i,['status','evidence'])||!['','pass','fail','insufficient'].includes(i.status)||!text(i.evidence,800)))
    throw Error('验收草稿的结论或证据无效')
}

function checkRework(value,root,editions,agents){
  const {latestId,items}=editions.versions(root.id)
  if(latestId!==root.id)throw Error('已有更新的交付，请在最新版本返工')
  if(!only(value,['mode','rows','useMemory','quick','architectureReview'])||!['linked','advanced','edit','preview'].includes(value.mode)||
    value.architectureReview!==undefined&&typeof value.architectureReview!=='boolean'||
    typeof value.useMemory!=='boolean'||!Array.isArray(value.rows)||value.rows.length!==root.dispatch.tasks.length)
    throw Error('返工草稿格式无效')
  for(const [i,row] of root.dispatch.tasks.entries()){
    const r=value.rows[i],audio=row.role==='audio'
    const keys=['role','sourceId','action','feedback','access']
    if(audio)keys.push('renderAudio','clipIndex','refineOnly')
    if(!only(r,keys)||r.role!==row.role||typeof r.sourceId!=='string'||!['keep','revise','retest'].includes(r.action)||
      !text(r.feedback,1600))throw Error('返工草稿的角色或意见无效')
    const agent=agents[r.role]
    if(!accessChoices(agent?.access).includes(r.access)||(!agent&&r.action!=='keep'))throw Error('请重新核对角色权限')
    const {child}=editions.resolveSource(root,items,row,r.sourceId)
    if(r.action==='keep'&&child.status!=='done')throw Error('只能保留已完成的交付')
    if(audio){
      if(typeof r.renderAudio!=='boolean'||typeof r.refineOnly!=='boolean'||typeof r.clipIndex!=='string'||
        (r.clipIndex!==''&&(!/^[0-9]$/.test(r.clipIndex)||!child.audio?.[Number(r.clipIndex)]))||
        (r.refineOnly&&(!r.renderAudio||r.clipIndex===''||r.action!=='revise')))throw Error('请重新核对音效版本和合成方式')
    }
  }
  if(['edit','preview'].includes(value.mode)){
    const q=value.quick
    if(!only(q,['role','edition']))throw Error('请核对快捷修改来源')
    const r=value.rows.find(r=>r.role===q.role&&r.action==='revise')
    if(!r||!items.some(t=>t.edition===q.edition&&t.tasks.some(a=>a.role===q.role&&a.id===r.sourceId&&a.status==='done'))||
      (r.role==='audio'&&!r.refineOnly))throw Error('快捷修改来源已变化')
  }else if(value.quick!==undefined)throw Error('意外的快捷修改来源')
}

// Human work in progress is never part of a task, model handoff or verdict.
// Keep a revision even after deletion so a delayed first save cannot resurrect it.
export function createDrafts(db,{detail,editions,acceptance,settings,changedDesk}){
  db.exec('CREATE TABLE IF NOT EXISTS task_drafts(project TEXT,task TEXT,kind TEXT,revision TEXT NOT NULL,'+
    'updated INTEGER NOT NULL,basis TEXT,body TEXT,PRIMARY KEY(project,task,kind))')
  const read=db.prepare('SELECT revision,updated,basis,body FROM task_drafts WHERE project=? AND task=? AND kind=?')
  const insert=db.prepare('INSERT OR IGNORE INTO task_drafts VALUES(?,?,?,?,?,?,?)')
  const update=db.prepare('UPDATE task_drafts SET revision=?,updated=?,basis=?,body=? WHERE project=? AND task=? AND kind=? AND revision=?')
  const key=(t,kind)=>[t.path,t.id,kind]
  const lookup=(t,kind)=>read.get(...key(t,kind))||{revision:''}
  function context(t,kind,architectureReview=false){
    if(t.status!=='done'&&(kind!=='rework'||!['stopped','failed'].includes(t.status)))throw Error('任务尚未完成')
    const record=acceptance.checklist(t)
    if(kind==='review')return {record,basis:String(record.version)}
    if(t.role!=='lead'||!t.dispatch?.approvedAt||!t.dispatch.tasks?.length)throw Error('请选择已审核的主控派发')
    const {agents,...scope}=settings()
    const roles=['lead',...t.dispatch.tasks.map(r=>r.role)]
    if(architectureReview&&!roles.includes('architect'))roles.push('architect')
    const revisions=roles.map(k=>[k,agents[k]?.revision,agents[k]?.access])
    return {agents,basis:digest(JSON.stringify([t.dispatch.version,record.version,revisions,scope]))}
  }
  function store(t,kind,revision,value,basis){
    const ids=key(t,kind),next=randomUUID(),updated=Date.now()
    const args=[next,updated,basis,value?JSON.stringify(value):null]
    const result=revision===''?insert.run(...ids,...args):update.run(...args,...ids,revision)
    if(!result.changes)throw Error(changed)
    if(kind!=='producer')changedDesk(t)
    return {revision:next,updated,stale:false,basis}
  }
  function dispatch(action,p){
    const {kind,id,revision,value}=p
    const producer=kind==='producer'
    const keys=producer?['path','kind']:['path','id','kind']
    if(action!=='draft.get')keys.push('revision')
    if(action==='draft.save')keys.push('basis','value','recheck')
    if(!['review','rework','producer'].includes(kind)||!only(p,keys))throw Error('草稿请求无效')
    const t=producer?{path:p.path,id:''}:detail(id),current=lookup(t,kind)
    const previous=current.body?JSON.parse(current.body):null
    const {record,basis,agents}=producer?{basis:'1'}:context(t,kind,previous?.architectureReview)
    const stale=!!current.body&&basis!==current.basis
    if(action==='draft.get')return {basis,stale,revision:current.revision,updated:current.updated,value:previous}
    if(revision!==current.revision)throw Error(changed)
    if(action==='draft.discard')return store(t,kind,revision,null,previous?.architectureReview?context(t,kind).basis:basis)
    if(p.basis!==basis||stale&&p.recheck!==true)throw Error(outdated)
    if(producer){if(value!==null)checkProducer(value)}
    else if(kind==='review')checkReview(value,record)
    else checkRework(value,t,editions,agents)
    const next=kind==='rework'&&!!value.architectureReview!==!!previous?.architectureReview
      ?context(t,kind,value.architectureReview).basis:basis
    return store(t,kind,revision,value,next)
  }
  function check(t,kind,p){
    const current=lookup(t,kind)
    // A caller without an open draft can still approve a newly prepared list.
    if(!current.body&&p.draftRevision===undefined)return
    if(!current.body||p.draftRevision!==current.revision)throw Error(changed)
    const value=JSON.parse(current.body)
    if(context(t,kind,value.architectureReview).basis!==current.basis)throw Error(outdated)
    const match=kind==='review'?isDeepStrictEqual(value.items,p.items):
      value.mode!=='edit'&&!!value.architectureReview===!!p.architectureReview&&
      value.useMemory===p.useMemory&&isDeepStrictEqual(reworkInputs(value.rows),p.tasks)
    if(!match)throw Error('提交内容与草稿不一致，请重新核对')
    return current
  }
  // Called inside the same SAVEPOINT as the verdict or new batch.
  function consume(t,kind,p){
    const current=check(t,kind,p)
    if(current)store(t,kind,current.revision,null,null)
  }
  return {dispatch,check,consume}
}
