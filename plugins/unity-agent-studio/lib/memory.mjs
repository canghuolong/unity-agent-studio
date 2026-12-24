import {randomUUID} from 'node:crypto'
import {nameOf} from './dispatch.mjs'

// Local, deterministic extraction. Never treat unreviewed model output or a
// file attachment as a reusable instruction. Save references, not file bytes.
const line=s=>String(s??'').replace(/[\x00-\x1f\x7f-\x9f\s]+/g,' ').trim()
const short=(s,max)=>s.length>max?s.slice(0,max-1).replace(/[\ud800-\udbff]$/,'')+'…':s
const allowed=t=>t?.status==='done'&&t.path&&['read','write','full'].includes(t.profile?.access)
const defaults={autoExtract:true,recall:false,autoPropose:false,revision:0}
const invalid='来源验收已变化或失效，请先复验'
const stale='记忆已变更或不存在，请刷新后重试'
const same=(a,b)=>a.toLowerCase()===b.toLowerCase()
const generic=new Set(['交付结果符合任务要求','试听音效，确认音色、时长与触发场景符合要求'])
function extractFacts(task,r){
  const conclusions=r.items.map((value,i)=>{
    const label=line(r.criteria[i].label)
    if(!value.evidence)return label+' · 通过'
    return (generic.has(label)?'':label+' · ')+line(value.evidence)
  })
  const title=short(line(task.prompt)||nameOf(task.role)+'经验',72)
  const proof=r.files.map(f=>(f.summary?'测试通过 '+f.summary.passed+'/'+f.summary.total:
    f.editor?.frame?'运行帧 '+f.editor.frame:'截图')+' '+f.sha256.slice(0,12))
  const facts=['人工验收 v'+r.version+' · '+conclusions.length+' 项通过',...proof]
  if(r.automated.sounds.length)facts.push(r.automated.sounds.length+' 份 WAV')
  if(r.tracked.length)facts.push('已跟踪 '+r.tracked.length+' 个文件')
  return {title,body:short(conclusions.join('\n'),1800),evidence:short(facts.join(' · ')+'\n'+conclusions.join('\n'),1150)}
}

// Chinese bigrams and exact identifier words. Common task verbs alone
// should not retrieve unrelated evidence. Rank titles above body matches.
const stop=new Set('项目 任务 制作 一下 实现 进行 需要 当前 确认 通过 验收 工作 分析 检查 使用 修改 本次 内容 完成 提供 验证 结果 请为 重新 测试 方案 生成 添加 支持 开发 默认 unity agent game assets the for and with'.split(' '))
function terms(text){
  const words=new Set()
  for(const s of text.toLowerCase().match(/[\p{Script=Han}]+|[a-z][a-z0-9_]+/gu)||[]){
    if(/^[a-z]/.test(s)){if(!stop.has(s))words.add(s);continue}
    for(let i=0;i<s.length-1;i++){
      const word=s.slice(i,i+2)
      if(!stop.has(word))words.add(word)
    }
  }
  return words
}
function score(row,keys,text){
  const titles=terms(row.title),bodies=terms(row.body)
  const hits=[]
  let points=0
  for(const key of keys){
    if(titles.has(key)){points+=4;hits.push(key)}
    else if(bodies.has(key)){points++;hits.push(key)}
  }
  const phrases=[]
  for(const hit of hits){
    const previous=phrases.at(-1),joined=previous+hit.slice(1)
    if(previous?.endsWith(hit[0])&&text.includes(joined)&&(row.title.includes(joined)||row.body.includes(joined)))
      phrases[phrases.length-1]=joined
    else phrases.push(hit)
  }
  return {points,reason:'匹配 '+phrases.slice(0,4).map(s=>short(s,22)).join('、')}
}

export function projectMemory(db,{detail,review,inbox}){
  db.exec(`CREATE TABLE IF NOT EXISTS project_memory (
    id TEXT PRIMARY KEY, project TEXT NOT NULL, task TEXT NOT NULL, role TEXT NOT NULL,
    version INTEGER NOT NULL, revision INTEGER NOT NULL, enabled INTEGER NOT NULL,
    updated INTEGER NOT NULL, content TEXT, candidate TEXT, UNIQUE(project,task));
    CREATE INDEX IF NOT EXISTS memory_by_project ON project_memory(project,role,updated DESC);`)
  const prefs=db.prepare("SELECT value FROM prefs WHERE key='memory:' || ?")
  const writePrefs=db.prepare("INSERT OR REPLACE INTO prefs VALUES('memory:' || ?,?)")
  const settings=path=>path?{...defaults,...JSON.parse(prefs.get(path)?.value||'{}')}:{...defaults}
  const get=db.prepare('SELECT * FROM project_memory WHERE project=? AND id=?')
  const source=db.prepare('SELECT * FROM project_memory WHERE project=? AND task=?')
  const lookup=db.prepare('SELECT * FROM project_memory WHERE project=? AND candidate=?')
  const persist=db.prepare(`INSERT INTO project_memory VALUES(?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET version=excluded.version,revision=excluded.revision,
      enabled=excluded.enabled,updated=excluded.updated,content=excluded.content,candidate=excluded.candidate`)
  const data=db.prepare(`SELECT * FROM project_memory WHERE project=? AND content IS NOT NULL
    AND (?='' OR role=?) AND instr(lower(content),lower(?))>0 ORDER BY updated DESC,rowid DESC LIMIT 31 OFFSET ?`)
  const candidates=db.prepare(`SELECT * FROM project_memory WHERE project=? AND role=? AND enabled=1
      AND content IS NOT NULL ORDER BY updated DESC,rowid DESC LIMIT 300`)
  const available=db.prepare('SELECT count(*) n FROM project_memory WHERE project=? AND content IS NOT NULL')
  function write(r){
    r.revision++
    r.updated=Date.now()
    persist.run(r.id,r.project,r.task,r.role,r.version,r.revision,+r.enabled,r.updated,r.content,r.candidate??null)
  }
  // Recheck tracked source files, Markdown and child evidence at use time.
  function valid(row){
    try{
      const t=detail(row.task)
      if(!allowed(t)||t.path!==row.project||t.role!==row.role||t.verdict!=='accepted')return false
      const r=review(t)
      return r.version===row.version&&r.verdict==='accepted'
    }catch{return false}
  }
  function view(row){
    const {id,task:taskId,role,updated,version,revision,enabled,content,candidate}=row
    const status=candidate?inbox.status(row.project,candidate):null
    return {id,taskId,role,updated,version,revision,enabled:!!enabled,...JSON.parse(content),
      valid:valid(row),...(status&&{candidate,status})}
  }
  function withdraw(row){
    if(row.candidate&&inbox.status(row.project,row.candidate)==='pending'){
      inbox.withdraw(row.project,row.candidate)
      row.candidate=null
    }
  }
  function propose(row){
    if(!row.enabled||!valid(row))throw Error(invalid)
    if(row.candidate&&['pending','approved'].includes(inbox.status(row.project,row.candidate)))
      throw Error('已经提名或批准，请查看知识审核记录')
    const result=inbox.add(detail(row.task),JSON.parse(row.content))
    row.candidate=result.id
    write(row)
    return result
  }
  function extract(t,r,automatic){
    if(!allowed(t))throw Error('仅支持已连接项目的任务，独立目录任务不能提炼')
    if(r.verdict!=='accepted')throw Error('请先完成任务验收')
    let row=source.get(t.path,t.id)
    if(row?.content&&row.version===r.version)return view(row)
    // A null content row is a tombstone. Only an explicit user action can
    // re-create that source. Never resurrect disabled entries on re-review.
    if(row&&!row.content&&automatic)return null
    if(!row)row={id:randomUUID(),project:t.path,task:t.id,role:t.role,revision:0,enabled:1}
    if(!row.content)row.enabled=1
    withdraw(row)
    const next=extractFacts(t,r)
    // Reconfirming identical evidence must not overwrite a user's wording.
    const previous=r.history.at(-2)
    if(row.content&&row.version===r.version-1&&previous?.verdict==='accepted'&&
       JSON.stringify(previous.items)===JSON.stringify(r.items)){
      const old=JSON.parse(row.content)
      next.title=old.title
      next.body=old.body
    }
    row.version=r.version
    row.content=JSON.stringify(next)
    write(row)
    const result=view(row)
    if(settings(t.path).autoPropose&&row.enabled&&!row.candidate){
      try{propose(row);return view(row)}
      catch(e){result.notice='记忆已保存，未提名 · '+e.message}
    }
    return result
  }
  function onReview(t,r){
    if(!allowed(t))return
    if(r.verdict==='accepted'&&settings(t.path).autoExtract)return extract(t,r,true)
    const row=source.get(t.path,t.id)
    if(row?.content&&row.candidate&&inbox.status(t.path,row.candidate)==='pending'){
      withdraw(row);write(row)
    }
  }
  function match(path,role,prompt){
    const keys=terms(prompt)
    if(!keys.size)return []
    const ranked=candidates.all(path,role).map(r=>{
      const content=JSON.parse(r.content)
      return {r,content,...score(content,keys,prompt)}
    }).filter(item=>item.points>0).sort((a,b)=>b.points-a.points)
    const items=[]
    for(const {r,content,reason} of ranked){
      if(items.some(m=>same(m.title,content.title)&&m.body===short(content.body,630))||!valid(r))continue
      items.push({id:r.id,taskId:r.task,role:r.role,title:content.title,version:r.version,revision:r.revision,reason,body:short(content.body,630)})
      if(items.length===3)break
    }
    return items
  }
  function checkProposal(path,p){
    if(p.decision!=='approve'||typeof p.id!=='string')return
    const row=lookup.get(path,p.id)
    if(row&&(!row.content||!row.enabled||!valid(row)))throw Error(invalid)
  }
  function dispatch(action,p,agents){
    const {path,id,revision,role='',query='',offset=0}=p
    if(!path)throw Error('请先连接项目')
    const config=settings(path)
    if(action==='memory.configure'){
      if(revision!==config.revision)throw Error('记忆设置已更新，请刷新')
      for(const key of Object.keys(p)){
        if(key==='path'||key==='revision')continue
        if(!['recall','autoExtract','autoPropose'].includes(key)||typeof p[key]!=='boolean')throw Error('记忆选项无效')
        config[key]=p[key]
      }
      config.revision++
      writePrefs.run(path,JSON.stringify(config))
      return config
    }
    if(action==='memory.list'){
      if(p.taskId!==undefined){
        if(typeof p.taskId!=='string')throw Error('来源任务编号无效')
        const row=source.get(path,p.taskId)
        return {items:row?.content?[view(row)]:[],settings:config,total:available.get(path).n,more:false}
      }
      if(typeof role!=='string'||typeof query!=='string'||query.length>140||!Number.isSafeInteger(offset)||offset<0)throw Error('检索条件无效')
      const rows=data.all(path,role,role,query.trim(),offset)
      return {items:rows.slice(0,30).map(view),settings:config,total:available.get(path).n,more:rows.length>30}
    }
    if(action==='memory.match'){
      if(typeof role!=='string'||!Object.hasOwn(agents,role)||typeof p.prompt!=='string'||p.prompt.length>6000)throw Error('请选择项目角色并输入任务')
      return {items:agents[role].access==='isolated'?[]:match(path,role,p.prompt)}
    }
    if(action==='memory.extract'){
      const t=detail(id),r=review(t)
      if(p.version!==r.version)throw Error('验收记录已变化，请刷新')
      return extract(t,r,false)
    }
    const row=typeof id==='string'&&get.get(path,id)
    if(!row?.content||row.revision!==revision)throw Error(stale)
    if(action==='memory.propose')return propose(row)
    if(action==='memory.forget'){
      withdraw(row)
      row.content=null
      row.enabled=0
      write(row)
      return {id}
    }
    if(action!=='memory.update'||Object.keys(p).some(k=>!['id','path','revision','enabled','title','body'].includes(k)))
      throw Error('记忆设置无效')
    const content=JSON.parse(row.content)
    if(p.title!==undefined)content.title=p.title
    if(p.body!==undefined)content.body=p.body
    if(typeof content.body!=='string'||content.body.length>1800||p.enabled!==undefined&&typeof p.enabled!=='boolean')throw Error('内容或状态无效')
    const next=JSON.stringify(inbox.clean(content))
    if(next!==row.content||p.enabled===false)withdraw(row)
    row.content=next
    row.enabled=p.enabled??row.enabled
    write(row)
    return view(row)
  }
  function exists(t,version){
    const row=source.get(t.path,t.id)
    return !!row?.content&&row.version===version
  }
  return {settings,onReview,match,checkProposal,dispatch,exists}
}
