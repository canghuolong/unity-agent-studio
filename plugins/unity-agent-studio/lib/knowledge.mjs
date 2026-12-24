import { randomUUID } from 'node:crypto'
import { proposalTool, validInput } from './studio-tools.mjs'

import {customName} from './role-id.mjs'
export const roleIds=['lead','design','code','art','audio','test','review']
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
  return Object.fromEntries(Object.entries(input).map(([k,v])=>[k,v.trim()]))
}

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
  const finish=db.prepare('UPDATE knowledge_inbox SET status=?,note=?,reviewed=? WHERE project=? AND id=?')
  function add(task,input) {
    if(!task.path||task.status!=='done'||!roleOK(task.role))throw Error('请先选择已完成的项目任务')
    const value=clean(input)
    const previous=byTask.all(task.path,task.id)
    if(previous.some(r=>JSON.parse(r.body).title===value.title))throw Error('同一任务的候选标题重复')
    if(previous.length>=5||pending.get(task.path).n>=60)throw Error('候选过多，请先审核已有条目')
    const id=randomUUID()
    insert.run(id,task.path,task.id,task.role,Date.now(),JSON.stringify(value))
    return {id,status:'pending'}
  }
  function review(path,p) {
    const item=typeof p.id==='string'&&pick.get(path,p.id)
    if(!item)throw Error('当前项目没有该待审核候选，请刷新')
    const now=Date.now(), note=p.note??''
    if(typeof note!=='string'||note.length>500)throw Error('审核说明最多 500 字')
    if(p.decision==='reject'){
      finish.run('rejected',note.trim(),now,path,p.id)
      return {id:p.id,status:'rejected'}
    }
    if(p.decision!=='approve')throw Error('请明确选择批准或驳回')
    const current=documents.get(path)
    if(current.revision!==p.revision||current.token!==p.token)throw Error('知识库已变更，请重新加载后再审核')
    const original=JSON.parse(item.body)
    const {title,body,evidence}=clean({title:p.title??original.title,body:p.body??original.body,evidence:original.evidence})
    const entry={id:item.id,title,body,enabled:true,...scopeOf(p.roles??[item.role]),
      origin:{taskId:item.taskId,role:item.role,evidence,approvedAt:now}}
    // Project file first. On I/O failure the candidate stays pending.
    const existing=current.entries.find(e=>e.id===item.id)
    if(existing&&existing.origin?.taskId!==item.taskId)throw Error('候选与现有知识条目 ID 冲突')
    const saved=existing?current:documents.save(path,{...current,entries:[...current.entries,entry]})
    finish.run('approved',note.trim(),now,path,p.id)
    return saved
  }
  const status=db.prepare('SELECT status FROM knowledge_inbox WHERE project=? AND id=?')
  const withdraw=db.prepare("DELETE FROM knowledge_inbox WHERE project=? AND id=? AND status='pending'")
  return {
    status:(path,id)=>status.get(path,id)?.status,
    withdraw:(path,id)=>withdraw.run(path,id),
    count:path=>path?pending.get(path).n:0,
    list:path=>({items:rows.all(path).map(({body,sourceDeleted,...row})=>({
      ...row,...JSON.parse(body),...(sourceDeleted&&{sourceDeleted:true})
    }))}),
    add,review,clean
  }
}
