import {nameOf} from './dispatch.mjs'
import {createDeliveries} from './delivery.mjs'
import {referenceLabel} from './references.mjs'
import {reviewPreviews} from './preview.mjs'
import {randomUUID} from 'node:crypto'
import {digest,parseAttachment,trackFiles,changedFiles} from './evidence.mjs'
import {implementationLog,assessDevelopment,developmentReport,implementing,reviewedRuns} from './development.mjs'
import {assessRepair} from './correction-repair.mjs'

const labels={pending:'待验收',skipped:'无需验收',accepted:'验收通过',changes:'需修改',insufficient:'证据不足',stale:'需复验',
  pass:'通过',fail:'未通过'}
const validText=(s,n,allowBlank=false)=>typeof s==='string'&&(allowBlank||!!s.trim())&&s.length<=n&&!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s)
export function criteriaFor(input) {
  if(input===undefined)return []
  if(!Array.isArray(input)||input.length>10||!input.every(item=>validText(item,180)&&!/\r|\n/.test(item)))
    throw Error('验收标准最多 10 条，每条 1 至 180 字')
  const clean=input.map(x=>x.trim())
  if(new Set(clean).size!==clean.length)throw Error('请删除重复验收标准')
  return clean
}
const entryHash=({id,title,body,refs})=>digest(JSON.stringify([id,title,body,refs]))
function reviewBasis(t,{material,participants=[t.role],criteria=[],verifyEntries}){
  const knowledge=(material?.entries||[]).map(entry=>({
    id:entry.id,title:entry.title,sources:entry.refs.map(ref=>ref.source),hash:entryHash(entry),
    roles:participants.filter(role=>!entry.roles||entry.roles.includes(role))
  })).filter(e=>e.roles.length)
  const checklist=criteria.map(label=>({label}))
  if(!criteria.length){
    if(t.team||!t.audio?.length)checklist.push({label:'交付结果符合任务要求'})
    if(t.audio?.length)checklist.push({label:'试听音效，确认音色、时长与触发场景符合要求'})
  }
  if(verifyEntries)for(const entry of knowledge)checklist.push({label:'核对「'+entry.title+'」',entryId:entry.id})
  return {criteria:checklist,knowledge}
}
function initial(t,info={}){
  const {material,commands,unity,files=[],legacy=false}=info
  const {tracked,skipped}=trackFiles(t.path,files)
  const unpaired=tracked.filter(f=>f.mate&&(f.hash==='deleted')!==(f.mateHash==='deleted')).map(f=>f.path)
  const automated={resultChars:t.result.length,skipped,commands,unity,unpaired,
    sounds:(t.audio||[]).map(({name,bytes,sha256,rate,peakDb,rmsDb,spec,refinement})=>
      ({name,bytes,sha256,rate,peakDb,rmsDb,spec,...(refinement&&{refinement})}))}
  return {version:0,verdict:'pending',legacy,...reviewBasis(t,info),tracked,
    ...(material&&{rulesHash:digest(material.rules),revision:material.revision}),
    automated,history:[],files:[],items:[]}
}

function snapshot(t,record,documents) {
  const stale=changedFiles(t.path,record.tracked),staleEntries=[]
  if(record.rulesHash){
    try{
      const current=documents.forTask(t.path,{ids:record.knowledge.map(e=>e.id),allowMissing:true})
      if(digest(current.rules)!==record.rulesHash)stale.push('开发规范')
      for(const e of record.knowledge){
        const live=current.entries.find(x=>x.id===e.id)
        if(!live||entryHash(live)!==e.hash||e.roles.some(r=>live.roles&&!live.roles.includes(r))){
          staleEntries.push(e.id)
          stale.push(e.title+' · '+e.id)
        }
      }
    }catch{stale.push('知识库或引用无法读取')}
  }
  return {...record,stale,staleEntries,verdict:stale.length&&record.verdict!=='skipped'?'stale':record.verdict}
}

function evaluate(state,p) {
  if(!Array.isArray(p.items)||p.items.length!==state.criteria.length)throw Error('请逐条核对验收标准')
  const items=p.items.map(item=>{
    if(!['pass','fail','insufficient'].includes(item?.status))throw Error('请为每项选择验收结论')
    const {status,evidence=''}=item
    if(!validText(evidence,800,status==='pass'))
      throw Error('验收依据最多 800 字，未通过或证据不足时必须填写原因')
    return {status,evidence:evidence.trim()}
  })
  const verdict=items.some(e=>e.status==='fail')?'changes':items.some(e=>e.status==='insufficient')?'insufficient':'accepted'
  if(verdict==='accepted'){
    if(p.decision!=='accept')throw Error('请明确确认验收')
    if(state.assessment&&!state.assessment.eligible)
      throw Error([state.assessment.outcome,...state.assessment.gaps].join(' · ').slice(0,1200))
    if(state.dispatchIssues?.length)throw Error('派发任务尚未满足验收条件 · '+state.dispatchIssues.join('，'))
    if(state.stale.length)throw Error('任务依据已变化，请基于最新内容重新执行并复验')
    if(state.automated.unpaired?.length)throw Error('资源与 .meta 不成对，请修复后复验')
    if(!state.assessment&&state.files.some(f=>f.kind==='nunit'&&!f.summary.passedAll))throw Error('测试未全部通过，请补充通过的测试报告后再验收')
  }else if(p.decision!=='return')throw Error('未全部通过，请记录退回意见')
  return {verdict,items}
}

function selectionLines(selection){
  return selection.picks.map(p=>'- '+nameOf(p.role)+' · 第 '+p.edition+' 版 · '+(p.path||p.name)+
    ' · 来源任务 '+p.taskId+' · '+p.source+' · SHA-256 '+p.sha256)
}

function deliveryReport(r){
  const d=r.delivery
  if(!d||!d.options.length&&!r.selection&&!d.warnings.length)return []
  const lines=['','## 最终版本','']
  if(r.selection){
    lines.push('- 选定时间 '+new Date(r.selection.at).toISOString()+' · 组合指纹 '+r.selection.hash,
      ...selectionLines(r.selection))
    if(r.selection.from)lines.push('- 沿用自 '+r.selection.from+'，仅保留未修改的选项')
  }else lines.push('尚未选定最终版本。')
  for(const old of r.selectionHistory||[])lines.push('','### 先前选定 · '+new Date(old.at).toISOString(),...selectionLines(old))
  lines.push('','## 交付关联检查','','- '+d.unity.label+' · '+d.unity.reason)
  for(const warning of d.warnings)lines.push('- 注意 · '+warning)
  if(!r.selection)return lines
  if(d.historical.length)lines.push('- 以下选定项来自历史交付，与原汇总的成员不同 · '+d.historical.map(nameOf).join('、'))
  for(const row of d.checks){
    lines.push('- '+nameOf(row.role)+' · '+row.label+' · '+row.reason)
    const location=f=>f.where+' 第 '+f.line+' 行 · '+f.name+' · '+referenceLabel(f)
    const history=row.findings.filter(f=>f.match==='historical')
    for(const f of row.findings)if(f.match!=='historical')lines.push('  - '+location(f))
    if(history.length)lines.push('  - 历史对照（不计入实际引用）',...history.map(f=>'    - '+location(f)))
  }
  for(const s of d.suggestions)lines.push('- 关联返工建议 · '+nameOf(s.role)+' · '+s.feedback.replaceAll('\n',' '))
  return lines
}

function report(t,r) {
  const conclusion=item=>labels[item.status]+(item.evidence?' · '+item.evidence:'')
  const lines=['# 任务验收报告','','- 任务 ID '+t.id,'- 角色 '+t.role,
    '- 结论 '+labels[r.verdict],'- 生成时间 '+new Date().toISOString(),
    '- 任务 '+t.prompt,'- 交付摘要指纹 SHA-256 '+digest(t.result)]
  if(t.profile?.access)lines.push('- 执行权限 '+({full:'完全权限',write:'工作区写入',read:'只读项目',isolated:'独立目录'}[t.profile.access]||'未知'))
  if(t.peer)lines.push('- 同图独立核对任务 '+t.peer.id)
  if(r.legacy)lines.push('- 历史任务缺少运行时快照')
  lines.push(...developmentReport(r.assessment))
  if(r.stale.length)lines.push('- 需复验的内容 '+r.stale.join('，'))
  if(t.dispatch?.phase==='complete'){
    lines.push('','## 主控派发与验收建议','','- 审核派发时间 '+new Date(t.dispatch.approvedAt).toISOString())
    if(r.assessment)lines.push('- 以下为运行结束时的记录，当前结论见开发验收。')
    if(t.dispatch.recheckOf)lines.push('- 重新汇总自 '+t.dispatch.recheckOf+' · 沿用原成员任务，未重复派发')
    for(const item of t.handoff?.items||[]){
      lines.push('- '+item.id+' · '+item.name+' · '+item.bytes+' 字节 · '+item.sha256+
        (item.inline?' · 已附全文':item.inResult?' · 随全文提供':item.image?' · 已附图':' · 可按需读取')+(item.reads?' · 已读取 '+item.reads+' 段':''))
    }
    lines.push('',t.dispatch.conclusion,'')
    for(const row of t.dispatch.tasks){
      const access={full:'完全权限',write:'项目写入',read:'只读项目',isolated:'独立目录'}[row.executedAccess||row.access]
      lines.push('- '+nameOf(row.role)+' Agent · '+row.id+' · '+({done:'已交付',failed:'失败',stopped:'已停止'}[row.status]||row.status)+' · '+(row.executedAccess?'执行':'清单')+'权限 '+access,
        '  - 任务 '+row.task,'  - 等待 '+(row.dependsOn.map(nameOf).join('、')||'无'),
        '  - 标准 '+row.criterion,'  - 主控建议 '+labels[row.decision]+' · '+row.evidence)
      for(const conflict of row.conflicts||[])lines.push('  - 文件冲突提醒 · '+nameOf(conflict.role)+' Agent · '+conflict.path)
    }
    lines.push('','### 成员运行证据','')
    for(const group of r.deliveries){
      const {commands,files,skipped,sounds}=group
      lines.push('- '+(group.edition?'选定的第 '+group.edition+' 版':'')+nameOf(group.role)+' Agent · 跟踪文件 '+files.length+' 个')
      for(const path of files)lines.push('  - '+path)
      if(skipped)lines.push('  - 未跟踪文件 '+skipped+' 个')
      if(commands)lines.push('  - 本地命令 '+commands.total+' 次，失败或无成功退出码 '+commands.failed+' 次')
      if(sounds)lines.push('  - 音效 '+sounds+' 个')
    }
    for(const issue of r.dispatchIssues)lines.push('- 需处理 '+issue)
  }
  lines.push(...deliveryReport(r),'','## 验收标准','')
  r.criteria.forEach((c,i)=>{
    const outcome=r.items[i]
    lines.push('- '+c.label+(c.entryId?' / '+c.entryId:'')+' · '+(outcome?conclusion(outcome):'尚未核对'))
  })
  lines.push('','## 运行证据','')
  const {commands,unity,sounds,skipped}=r.automated
  lines.push('- 交付文本 '+r.automated.resultChars+' 字')
  if(commands)lines.push('- 本地命令 '+commands.total+' 次，失败或无成功退出码 '+commands.failed+' 次。命令退出码不能单独证明测试通过。')
  if(unity)lines.push('- Unity '+unity.version+' · 最近查询的错误 '+(unity.errors??'未知')+'，警告 '+(unity.warnings??'未知'))
  if(t.audioSource)lines.push('- 音效来源任务 '+t.audioSource)
  for(const f of sounds){
    lines.push('- '+f.name+' · '+f.rate+' Hz · '+f.spec.durationMs+' ms · '+f.peakDb+' dBFS · '+f.sha256)
    const edit=f.refinement
    if(edit)lines.push('  - 精修来源 '+edit.sourceName+' · 原件 SHA-256 '+edit.sourceSha256+
      ' · 前 '+edit.preservedSamples+' 个采样保留 · RMS 变化 '+edit.rmsDeltaDb+' dB')
  }
  for(const f of r.tracked)lines.push('- '+f.path+' · '+f.hash)
  if(r.automated.unpaired?.length)lines.push('- 资源与 .meta 不成对 '+r.automated.unpaired.join('、'))
  if(skipped)lines.push('- 未跟踪的文件 '+skipped+' 个')
  if(r.revision!==undefined)lines.push('- 项目资料 v'+r.revision+' · 开发规范 '+r.rulesHash)
  for(const m of t.memories||[])lines.push('- 项目记忆 '+m.title+' · 来源任务 '+m.taskId+' · 验收 v'+m.version+' · '+m.reason)
  for(const k of r.knowledge)lines.push('- '+k.title+' · '+k.id+' · '+k.hash,...k.sources.map(s=>'  - '+s))
  for(const f of r.files){
    lines.push('- '+(f.summary?'NUnit 通过 '+f.summary.passed+'/'+f.summary.total+'，失败 '+f.summary.failed:'截图')+' · '+f.mime+' · '+f.sha256)
    if(f.editor)lines.push('  - Unity '+f.editor.version+' · '+f.editor.mode+' · '+new Date(f.editor.at).toISOString()+
      (f.editor.frame?' · 运行帧 '+f.editor.frame:' · 运行编号 '+f.editor.runId))
  }
  lines.push('','## 验收记录','')
  if(!r.history.length)lines.push('暂无人工结论。')
  for(const h of r.history) {
    lines.push('- '+new Date(h.at).toISOString()+' · '+labels[h.verdict])
    h.items.forEach((item,i)=>lines.push('  - '+(i+1)+' · '+conclusion(item)))
    if(h.selection)lines.push('  - 当时选定的组合 '+h.selection.hash,...selectionLines(h.selection))
    if(h.fingerprint)lines.push('  - 人工核对时的变更指纹 '+h.fingerprint)
    for(const run of h.tests||[])lines.push('  - 测试 '+run.runId+' · 任务 '+run.taskId+' · '+run.sha256)
    for(const sha of h.attachments)lines.push('  - 附件 '+sha)
  }
  return lines.join('\n').replaceAll('<','&lt;').replaceAll('>','&gt;')+'\n'
}

// Evidence is private to the selected task. The dashboard and model-visible
// status API never receive Markdown text, screenshots, or full test logs.
export function createAcceptance(db,documents,services){
  db.exec('CREATE TABLE IF NOT EXISTS acceptance (task TEXT PRIMARY KEY, body TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS review_files (id TEXT PRIMARY KEY, task TEXT NOT NULL, content BLOB NOT NULL)')
  const delivery=services&&createDeliveries({db,...services})
  const lookup=db.prepare('SELECT body FROM acceptance WHERE task=?')
  const write=db.prepare('INSERT OR REPLACE INTO acceptance VALUES(?,?)')
  const attach=db.prepare('INSERT INTO review_files VALUES(?,?,?)')
  const detach=db.prepare('DELETE FROM review_files WHERE id=? AND task=?')
  const lookupFile=db.prepare('SELECT content FROM review_files WHERE id=? AND task=?')
  const implementation=implementationLog(db,services?.inbox)
  const recordFor=id=>JSON.parse(lookup.get(id)?.body||'null')
  function requireSameReview(t,info){
    const original=recordFor(t.id),next=reviewBasis(t,info)
    if(!original||JSON.stringify(original.criteria)!==JSON.stringify(next.criteria)||
      JSON.stringify(original.knowledge)!==JSON.stringify(next.knowledge))
      throw Error('无法保留原验收清单和项目知识，请核对主控资料权限或使用人工返工。')
  }
  function proofs(taskId,record){
    if(!record)return []
    const current=record.files.filter(f=>f.kind==='nunit').map(f=>{
      const bytes=lookupFile.get(f.id,taskId)?.content
      return {...f,taskId,invalid:!bytes||digest(bytes)!==f.sha256}
    })
    return [...(record.removedTests||[]).map(f=>({...f,taskId,detached:true})),...current]
  }
  function assess(t,state,scans,read=implementation.read){
    const a=assessDevelopment(t,state,{detail:services?.detail,versions:services?.versions,read,recordFor,proofs,scans,inbox:services?.inbox,
      correction:(writer,after)=>assessRepair(db,writer,after)})
    if(!a)return state
    state.assessment=a
    if(state.delivery){
      const {status,total,gaps}=a.tests
      state.delivery.unity=status==='not-required'?
        {status:'not-required',label:'无需 Unity 实测',reason:'按工作台记录和知识库读回结果核对。'}:status==='passed'?
        {status:'recorded',label:'当前版本必测已通过',reason:'已核对同一版本及范围的 '+total+' 项 Unity 测试。资源绑定等条件需人工核实。'}:
        {status:status==='failed'?'failed':'required',label:status==='failed'?'Unity 测试失败':'Unity 必测待验证',
          reason:gaps.join('，')||a.next}
    }
    if(state.verdict!=='skipped'&&(a.stale||!a.eligible&&state.verdict==='accepted'))state.verdict='stale'
    else if(state.verdict==='accepted'&&!a.accepted)state.verdict='pending'
    return state
  }
  function capture(t,info){
    const record=initial(t,info)
    if(implementing(t)&&t.dispatch?.recheckOf)record.selectionEpoch=recordFor(t.dispatch.recheckOf)?.selectionEpoch
    if(info?.selection&&t.dispatch?.phase==='complete')record.selection=info.selection
    if(info?.visual){
      // Each task owns its own immutable copy, even for a paired check.
      const meta={...info.visual.meta,id:randomUUID(),supplied:true}
      db.exec('SAVEPOINT visual_input')
      try{
        attach.run(meta.id,t.id,info.visual.bytes)
        record.files.push(meta)
        write.run(t.id,JSON.stringify(record))
        db.exec('RELEASE visual_input')
      }catch(error){
        db.exec('ROLLBACK TO visual_input; RELEASE visual_input')
        throw error
      }
    }else write.run(t.id,JSON.stringify(record))
    t.verdict='pending'
  }
  // A single human review covers the whole batch. Checking the child records
  // here prevents a stale asset or a failed test from passing via the parent.
  function batchEvidence(t,selection){
    const issues=[...(t.handoff?.warnings||[])],deliveries=[]
    const archived=(selection?.picks||[]).filter(p=>!t.dispatch.tasks.some(item=>item.id===p.taskId))
      .map(p=>({id:p.taskId,role:p.role,status:'done',edition:p.edition}))
    for(const item of [...t.dispatch.tasks,...archived]){
      const prefix=(item.edition?'选定的第 '+item.edition+' 版':'')+nameOf(item.role)+' Agent · '
      const delivery={role:item.role,files:[],...(item.edition&&{edition:item.edition})}
      deliveries.push(delivery)
      if(item.status!=='done'){issues.push(prefix+(item.error||'未交付'));continue}
      const child=lookup.get(item.id)
      if(!child){issues.push(prefix+'缺少运行证据');continue}
      const state=snapshot(t,JSON.parse(child.body),documents)
      delivery.files=state.tracked.map(file=>file.path)
      delivery.commands=state.automated.commands
      delivery.skipped=state.automated.skipped
      delivery.sounds=state.automated.sounds.length
      if(state.stale.length)issues.push(prefix+'证据已变化，请复验')
      else if(state.verdict==='changes'||state.verdict==='insufficient')issues.push(prefix+labels[state.verdict])
      if(state.automated.unpaired?.length)issues.push(prefix+'资源与 .meta 不成对')
      if(!implementing(t)&&state.files.some(f=>f.kind==='nunit'&&!f.summary.passedAll))issues.push(prefix+'测试未全部通过')
    }
    return {dispatchIssues:issues,deliveries}
  }
  function dispatch(action,t,p,save,editorProof,scans){
    if(t.status!=='done'&&!(implementing(t)&&['failed','stopped'].includes(t.status)&&
      ['acceptance.get','acceptance.report'].includes(action)))throw Error('只能验收已完成的任务')
    if(action==='acceptance.previews'){
      if(Object.keys(p).some(k=>k!=='path'&&k!=='id'))throw Error('预览参数无效')
      return reviewPreviews(db,t,lookup)
    }
    const row=lookup.get(t.id)
    const record=row?JSON.parse(row.body):initial(t,{legacy:true})
    if(action==='acceptance.source'){
      const used=record.knowledge.find(k=>k.id===p.entryId)
      if(!used)throw Error('该条目不属于本次任务')
      const {entries,revision}=documents.forTask(t.path,{ids:[used.id]})
      const entry=entries.find(e=>e.id===used.id)
      if(!entry||used.roles.some(role=>entry.roles&&!entry.roles.includes(role)))throw Error('条目已停用、移除或不再适用')
      return {entry,revision,changed:entryHash(entry)!==used.hash}
    }
    const batch=t.dispatch?.phase==='complete'&&t.dispatch.approvedAt&&t.role==='lead'
    if(action==='acceptance.check'){
      if(!batch||p.version!==record.version||!Array.isArray(p.keys)||
        Object.keys(p).some(k=>!['path','id','version','keys'].includes(k)))throw Error('验收记录已变更或选项无效，请重新核对')
      return delivery.inspect(t,{...snapshot(t,record,documents),...batchEvidence(t,record.selection)},p.keys)
    }
    function view(){
      const state=snapshot(t,record,documents)
      if(t.dispatch?.phase==='complete'){
        Object.assign(state,batchEvidence(t,record.selection))
        if(batch&&delivery){
          state.delivery=delivery.inspect(t,state)
          state.dispatchIssues.push(...state.delivery.failed)
        }
        if(state.dispatchIssues.length&&state.verdict==='accepted')state.verdict='stale'
      }
      // A diagnostic must not become the first persisted observation of a
      // writer stopped by a previous process. Normal reviews still recover it.
      const read=action==='acceptance.get'&&p.readOnly?child=>implementation.read(child,{recover:false}):undefined
      return assess(t,state,scans,read)
    }
    if(action==='acceptance.get')return view()
    if(action==='acceptance.report')return {markdown:report(t,view())}
    if(action==='acceptance.file'){
      const meta=record.files.find(f=>f.id===p.fileId)
      const bytes=meta&&lookupFile.get(meta.id,t.id)?.content
      if(!bytes||digest(bytes)!==meta.sha256)throw Error('附件不存在或校验失败')
      return {...meta,base64:Buffer.from(bytes).toString('base64')}
    }
    if(p.version!==record.version)throw Error('验收记录已变更，请刷新后再提交')
    db.exec('SAVEPOINT review_task')
    try{
      if(action==='acceptance.select'){
        if(!batch)throw Error('仅可选定已完成的主控派发交付')
        delivery.select(t,record,p)
        if(implementing(t))record.selectionEpoch=randomUUID()
      }else if(action==='acceptance.review'){
        const current=view()
        const result=evaluate(current,p)
        services?.consumeReview?.(t,p)
        Object.assign(record,result)
        record.history.push({...result,at:Date.now(),attachments:record.files.map(f=>f.sha256),
          ...(current.assessment&&{fingerprint:current.assessment.fingerprint,
            tests:reviewedRuns(current.assessment.tests)}),
          ...(record.selection&&{selection:record.selection})})
        if(record.history.length>30)record.history.shift()
      }else if(action==='acceptance.attach'){
        const limit=implementing(t)?15:5
        if(record.files.length>=limit)throw Error('每项任务最多添加 '+limit+' 份证据')
        const {meta,bytes}=parseAttachment(p)
        if(meta.kind==='nunit')meta.at=Date.now()
        if(editorProof){
          meta.editor=editorProof
          if(view().delivery?.confirmed){
            meta.selectionHash=record.selection.hash
            meta.selectionVersion=record.selection.since
          }
        }
        if(p.share===true&&(t.dispatched||t.dispatch?.approvedAt))meta.shared=true
        if(record.files.some(f=>f.sha256===meta.sha256))throw Error('证据已添加')
        attach.run(meta.id,t.id,bytes)
        record.files.push(meta)
        record.verdict='pending'
      }else if(action==='acceptance.detach'){
        const removed=record.files.find(f=>f.id===p.fileId)
        if(!removed)throw Error('附件不存在')
        if(removed.supplied)throw Error('任务审图时使用的截图不能替换')
        if(implementing(t)&&removed.kind==='nunit'){
          record.removedTests??=[]
          record.removedTests.push(removed)
        }
        detach.run(p.fileId,t.id)
        record.files=record.files.filter(f=>f.id!==p.fileId)
        record.verdict='pending'
      }else throw Error('验收操作无效')
      record.version++
      write.run(t.id,JSON.stringify(record))
      t.verdict=record.verdict
      save(t)
      const updated=view()
      db.exec('RELEASE review_task')
      return updated
    }catch(error){
      db.exec('ROLLBACK TO review_task; RELEASE review_task')
      throw error
    }
  }
  function checklist(t){
    const row=lookup.get(t.id)
    const {version,criteria}=row?JSON.parse(row.body):initial(t,{legacy:true})
    return {version,length:criteria.length}
  }
  // Changing review requirements is not a human decision. Keep prior evidence
  // and drafts, but invalidate forms opened before the change.
  function setSkipped(t,skip){
    const expected=skip?'pending':'skipped'
    if(t.status!=='done'||(t.verdict??'pending')!==expected)throw Error(skip?'仅待验收任务可设为无需验收':'仅无需验收的任务可恢复验收')
    const record=recordFor(t.id)||initial(t,{legacy:true})
    if(record.verdict!==expected)throw Error('验收状态已变化，请刷新任务记录')
    record.version++
    t.verdict=record.verdict=skip?'skipped':'pending'
    write.run(t.id,JSON.stringify(record))
  }
  return {capture,dispatch,delivery,checklist,implementation,setSkipped,requireSameReview}
}
