import { randomUUID } from 'node:crypto'
import { proposalTool, validInput } from './studio-tools.mjs'
import {normalizeSources} from './markdown.mjs'
import {digest} from './evidence.mjs'
import {outputFor} from './goals.mjs'

import {customName} from './role-id.mjs'
export const roleIds=['lead','design','architect','code','art','audio','test','review']
const roleOK=role=>roleIds.includes(role)||!!customName(role)
export function scopeOf(values) {
  if(values===undefined)return {}
  if(!Array.isArray(values)||!values.every(roleOK)||new Set(values).size!==values.length)
    throw Error('知识条目适用角色无效')
  return values.length?{roles:[...values]}:{}
}
export function originOf(origin) {
  if(origin===undefined)return {}
  const {taskId,role,evidence,approvedAt}=origin||{}
  if(typeof taskId!=='string'||!/^[a-zA-Z0-9_-]{1,80}$/.test(taskId)||!roleOK(role)||
    !Number.isSafeInteger(approvedAt)||approvedAt<1||!validInput(proposalTool,{title:'x',body:'x',evidence}))
    throw Error('知识来源或证据无效')
  return {origin:{taskId,role,evidence,approvedAt}}
}
export function selectKnowledge(context,ids,participants) {
  if(ids===undefined)return context
  if(!context||!Array.isArray(ids)||new Set(ids).size!==ids.length||ids.length>40||
    !ids.every(id=>context.entries.some(e=>e.id===id&&(!e.roles||e.roles.some(r=>participants.includes(r))))))
    throw Error('所选知识不可用，请检查角色范围和启用状态')
  return {...context,entries:context.entries.filter(e=>ids.includes(e.id))}
}
export function forRole(context,role) {
  if(!context)return null
  return {...context,entries:context.entries.filter(e=>!e.roles||e.roles.includes(role))
    .map(({id,title,body,refs})=>({id,title,body,refs}))}
}
function clean(input){
  if(!validInput(proposalTool,input))throw Error('候选需填写有效的标题、正文和验证证据')
  const {title,body,evidence}=input,sources=normalizeSources(input.sources)
  return {title:title.trim(),body:body.trim(),evidence:evidence.trim(),...(sources.length&&{sources})}
}
const sameTitle=(a,b)=>a.normalize('NFKC').trim().toLowerCase()===b.normalize('NFKC').trim().toLowerCase()
const signature=value=>digest(JSON.stringify(value))
const entrySignature=(entry,expanded)=>signature([entry,expanded?.refs])

// These records are local to a project AND to this installation. Only an
// explicit approval promotes a proposal to the versioned project document.
export function createInbox(db,documents) {
  db.exec("CREATE TABLE IF NOT EXISTS knowledge_inbox (id TEXT PRIMARY KEY, project TEXT, task TEXT, role TEXT,"+
    "created INTEGER, status TEXT, body TEXT, note TEXT, reviewed INTEGER);"+
    "CREATE INDEX IF NOT EXISTS knowledge_by_project ON knowledge_inbox(project,status,created DESC)")
  const insert=db.prepare("INSERT INTO knowledge_inbox VALUES(?,?,?,?,?,'pending',?,'',NULL)")
  const columns="id,task taskId,role,created,status,body,note,reviewed"
  const pending=db.prepare("SELECT count(*) n FROM knowledge_inbox WHERE project=? AND status='pending'")
  const byTask=db.prepare("SELECT body FROM knowledge_inbox WHERE project=? AND task=? AND status='pending'")
  const rows=db.prepare(`SELECT ${columns},
    NOT EXISTS(SELECT 1 FROM tasks t WHERE t.id=k.task AND t.project=k.project) sourceDeleted
    FROM knowledge_inbox k WHERE project=? ORDER BY status='pending' DESC,created DESC,rowid DESC LIMIT 100`)
  const pick=db.prepare('SELECT '+columns+" FROM knowledge_inbox WHERE project=? AND id=? AND status='pending'")
  const finish=db.prepare('UPDATE knowledge_inbox SET status=?,note=?,reviewed=?,body=? WHERE project=? AND id=?')
  function prepare(path,input,delivery){
    const value=clean(input)
    if(value.sources)value.sourceHash=signature(documents.preview(path,value.sources).items)
    if(delivery&&documents.get(path).entries.some(e=>sameTitle(e.title,value.title)))
      throw Error('知识库已有同名条目，请查重后再提交')
    return value
  }
  function add(task,input) {
    if(!task.path||task.status!=='done'||!roleOK(task.role))throw Error('请先选择已完成的项目任务')
    const delivery=!!outputFor(task.goal,task.role)
    const {sourceHash,...fields}=input
    const value=prepare(task.path,fields,delivery)
    if(sourceHash&&sourceHash!==value.sourceHash)throw Error('引用已变化，请重新核对候选来源')
    const previous=byTask.all(task.path,task.id)
    if(previous.some(r=>sameTitle(JSON.parse(r.body).title,value.title)))throw Error('同一任务的候选标题重复')
    if(previous.length>=5||pending.get(task.path).n>=60)throw Error('候选过多，请先审核已有条目')
    const id=randomUUID()
    insert.run(id,task.path,task.id,task.role,Date.now(),JSON.stringify({...value,...(delivery&&{delivery})}))
    return {id,status:'pending'}
  }
  function review(path,p) {
    const item=typeof p.id==='string'&&pick.get(path,p.id)
    if(!item)throw Error('当前项目没有该待审核候选，请刷新')
    const now=Date.now(), note=p.note??''
    if(typeof note!=='string'||note.length>500)throw Error('审核说明最多 500 字')
    if(p.decision==='reject'){
      finish.run('rejected',note.trim(),now,item.body,path,p.id)
      return {id:p.id,status:'rejected'}
    }
    if(p.decision!=='approve')throw Error('请明确选择批准或驳回')
    const current=documents.get(path)
    if(current.revision!==p.revision||current.token!==p.token)throw Error('知识库已变更，请重新加载后再审核')
    const original=JSON.parse(item.body)
    if(original.sources&&original.sourceHash!==signature(documents.preview(path,original.sources).items))
      throw Error('候选引用的原文已变化，请重新核对并提交候选')
    const {title,body,evidence}=clean({title:p.title??original.title,body:p.body??original.body,evidence:original.evidence})
    if(original.delivery&&current.entries.some(e=>e.id!==item.id&&sameTitle(e.title,title)))
      throw Error('知识库已有同名条目，请先核对重复内容')
    const entry={id:item.id,title,body,enabled:true,...scopeOf(p.roles??[item.role]),...(original.sources&&{sources:original.sources}),
      origin:{taskId:item.taskId,role:item.role,evidence,approvedAt:now}}
    // Project file first. On I/O failure the candidate stays pending.
    const existing=current.entries.find(e=>e.id===item.id)
    if(existing&&existing.origin?.taskId!==item.taskId)throw Error('候选与现有知识条目 ID 冲突')
    const saved=existing?current:documents.save(path,{...current,entries:[...current.entries,entry]})
    if(original.delivery){
      const {doc,result}=documents.snapshot(path)
      const live=doc.entries.find(e=>e.id===item.id),expanded=result.find(e=>e.id===item.id)
      if(doc.token!==saved.token||!live||!expanded||live.origin?.taskId!==item.taskId||live.origin.role!==item.role)
        throw Error('知识条目读回失败，请核对入库结果后再审核')
      original.approvedHash=entrySignature(live,expanded)
    }
    finish.run('approved',note.trim(),now,JSON.stringify(original),path,p.id)
    return saved
  }
  const status=db.prepare('SELECT status FROM knowledge_inbox WHERE project=? AND id=?')
  const withdraw=db.prepare("DELETE FROM knowledge_inbox WHERE project=? AND id=? AND status='pending'")
  const receipt=db.prepare('SELECT status,body FROM knowledge_inbox WHERE project=? AND task=? AND role=? AND id=?')
  // Bind the pre-existing document (including disabled and role-scoped
  // entries) without copying its text into the task or the model prompt.
  function baseline(path){
    const {doc,result}=documents.snapshot(path)
    return {rules:signature(doc.rules),entries:doc.entries.map(e=>[e.id,entrySignature(e,result.find(a=>a.id===e.id))])}
  }
  function inspect(task,record,scans){
    const target=outputFor(task.goal,task.role)
    const items=[],gaps=[]
    let stale=false,pending=false
    try{
      const key='knowledge:'+task.path
      const {doc,result}=scans?.get(key)||documents.snapshot(task.path)
      scans?.set(key,{doc,result})
      const {ids,entries,rules}=record
      const hash=e=>entrySignature(e,result.find(a=>a.id===e.id))
      if(signature(doc.rules)!==rules||entries.some(([id,prior])=>{
        const entry=doc.entries.find(e=>e.id===id)
        return !entry||hash(entry)!==prior
      })){
        stale=true
        gaps.push('原有知识、引用或开发规范已变化')
      }
      for(const id of new Set(ids)){
        const row=receipt.get(task.path,task.id,task.role,id)
        if(!row||entries.some(([old])=>old===id))throw Error()
        const {title,delivery,approvedHash,sources}=JSON.parse(row.body)
        if(!delivery)throw Error()
        const entry=doc.entries.find(e=>e.id===id)
        const item={id,title,status:row.status,...(sources&&{sources})}
        items.push(item)
        if(row.status==='approved'){
          if(!entry?.enabled||entry.origin?.taskId!==task.id||entry.origin.role!==task.role||
              !approvedHash||hash(entry)!==approvedHash){
            stale=true
            item.status='stale'
            gaps.push('已入库条目或引用已变化 · '+id)
          }else item.title=entry.title
        }else if(row.status==='rejected')gaps.push('知识候选已驳回 · '+title)
        else if(row.status!=='pending'||entry)throw Error()
        else if(target.type==='knowledge')pending=true
      }
      if(items.length<target.minimum)gaps.push('知识候选交付不足，至少 '+target.minimum+' 条，实际提交 '+items.length+' 条')
    }catch{gaps.push('缺少本轮知识交付记录或无法核实原有知识库')}
    const blocked=!!gaps.length
    if(pending)gaps.push('知识候选待审核，批准后才能计入已入库条目')
    const outcome=stale?'需复验 · 知识或引用已变化':blocked?gaps[0]:pending?'已提交知识候选 · 待审核':
      target.type==='knowledge'?'已入库 '+items.length+' 条 · 读回一致':'已提交知识候选 '+items.length+' 条'
    return {...target,taskId:task.id,items,gaps,stale,pending,blocked,outcome}
  }
  return {
    status:(path,id)=>status.get(path,id)?.status,
    withdraw:(path,id)=>withdraw.run(path,id),
    count:path=>path?pending.get(path).n:0,
    list:path=>({items:rows.all(path).map(({body,sourceDeleted,...row})=>{
      const {title,body:text,evidence,sources}=JSON.parse(body)
      return {...row,title,body:text,evidence,...(sources&&{sources}),...(sourceDeleted&&{sourceDeleted:true})}
    })}),
    add,review,clean,prepare,baseline,inspect
  }
}
