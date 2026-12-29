import {digest} from './evidence.mjs'
import {nameOf} from './dispatch.mjs'
import {hasFileChanges,inferKind,onlyOutputs,outputFor} from './goals.mjs'
import {baseline,finishImplementation,checkImplementation,validBaseline} from './implementation.mjs'
import {assessTests} from './test-proof.mjs'
import {memberOf} from './rework.mjs'

export const implementing=t=>t.goal?.kind==='implementation'
const assigned=t=>implementing(t)&&t.goal.targets.some(x=>x.role===t.role&&x.action!=='preserve')
const key=p=>p.normalize('NFC').toLowerCase().replace(/^repo:/,'').replace(/\.meta$/,'')
const overlaps=(a,b)=>a===b||a.startsWith(b+'/')||b.startsWith(a+'/')
function scope(t){
  return assigned(t)?t.goal.targets.filter(x=>x.role===t.role&&x.action!=='preserve').map(x=>key(x.path)):[]
}

// Concurrent writers without disjoint approved scopes cannot claim a delta.
// File events can raise an extra warning, but are never evidence of a change.
export function noteConcurrent(a,b){
  const left=scope(a),right=scope(b)
  if(!left.length||!right.length||left.some(x=>right.some(y=>overlaps(x,y)))){
    if(left.length)a.ambiguous=true
    if(right.length)b.ambiguous=true
  }
}
export function preflightGoal(path,goal,rows){
  if(goal.kind!=='implementation')return
  if(!path)throw Error('实际实施需要连接目标项目，请先选择 Unity 项目')
  const reviewed=new Map()
  for(const row of rows){
    const gated=row.dependsOn?.includes('architect')&&goal.targets.some(t=>t.role===row.role&&t.action!=='preserve')
    if(row.action==='keep'||row.access!=='write'&&!(gated&&row.access==='full'))continue
    // A directory can have a .cs suffix. Validate the actual filesystem
    // before consuming a plan and repeat the scan when its slot opens.
    const check=baseline({path,role:row.role,goal,writable:true,fullAccess:row.access==='full'})
    if(check.insufficient)throw Error(nameOf(row.role)+' Agent · '+check.gaps.join('，')+'，请核对文件范围和权限')
    if(gated)reviewed.set(row.role,check.fingerprint)
  }
  return reviewed
}
const reasons=(r)=>r.insufficient?'证据不足':r.unnecessary?'无需改动，待核实':
  !r.changes.length?'未实施 · 目标文件变更 0 个':r.gaps.length?'部分变更 · 目标文件变更 '+r.changes.length+' 个':'已变更 · 待验证'

// Store baselines separately from the task's frequently updated event log.
// A crash may leave a baseline, never an invented successful final scan.
export function implementationLog(db,inbox){
  db.exec('CREATE TABLE IF NOT EXISTS implementation_runs(task TEXT PRIMARY KEY, baseline TEXT NOT NULL, result TEXT)')
  const start=db.prepare('INSERT INTO implementation_runs VALUES(?,?,NULL)')
  const finish=db.prepare('UPDATE implementation_runs SET result=? WHERE task=? AND result IS NULL')
  const get=db.prepare('SELECT baseline,result FROM implementation_runs WHERE task=?')
  function begin(t){
    const output=outputFor(t.goal,t.role)
    if(!output&&(!assigned(t)||!t.writable))return
    const before=baseline(t)
    if(output)before.knowledge=inbox.baseline(t.path)
    start.run(t.id,JSON.stringify(before))
    return before
  }
  function end(t,before,ids=[]){
    if(!before)return
    const result=finishImplementation(t,before)
    if(t.ambiguous||t.conflicts?.some(c=>scope(t).some(p=>overlaps(p,key(c.path))))){
      result.insufficient=true
      result.gaps.push('并行写入冲突，无法核实变更归属')
    }
    if(before.knowledge){
      result.knowledge={...before.knowledge,ids}
      const delivery=inbox.inspect(t,result.knowledge)
      t.blocked=!!(result.insufficient||result.gaps.length||delivery.blocked)
      t.outcome=result.gaps[0]||delivery.outcome
      t.pendingApproval=delivery.pending
    }else{
      t.blocked=!!(result.insufficient||result.gaps.length||!result.changes.length)
      t.outcome=reasons(result)
    }
    finish.run(JSON.stringify(result),t.id)
    return result
  }
  function read(t,{recover=true}={}){
    const row=get.get(t.id)
    if(!row)return
    try{
      const before=JSON.parse(row.baseline),result=JSON.parse(row.result)
      if(recover&&!result&&t.status==='stopped'&&validBaseline(t,before)){
        // First observation after an abrupt process loss. Later edits must
        // never be attributed to the interrupted task.
        const observed=finishImplementation(t,before)
        observed.insufficient=true
        observed.gaps.push('服务中断，仅列恢复时观察到的变化，无法确认写入归属')
        finish.run(JSON.stringify(observed),t.id)
        return observed
      }
      if(!result)return
      if(result.insufficient||validBaseline(t,before)&&before.fingerprint===result.beforeFingerprint)return result
    }catch{} // Corrupt/missing snapshots fail closed, including after a restart.
  }
  function prerequisite(t){
    const output=outputFor(t.goal,t.role)
    if(!assigned(t)&&!output)return
    const result=read(t)
    if(!result)return '证据不足 · 缺少执行基线'
    const check=checkImplementation(t,result)
    if(check.stale)return '需复验 · 前置目标文件已变化'
    if(output){
      const delivery=inbox.inspect(t,result.knowledge)
      return check.gaps[0]||(delivery.blocked?delivery.outcome:undefined)
    }
    if(check.insufficient||check.gaps.length||!result.changes.length)
      return check.insufficient?'证据不足':reasons(result)
  }
  return {begin,end,read,prerequisite}
}

function historical(t){
  if(t.goal||inferKind(t.prompt)!=='implementation')return
  // Only quote numbers actually present in historical text. A missing
  // baseline is unknown, and the displayed text never grants eligibility.
  const text=[t.result,t.dispatch?.conclusion,...(t.dispatch?.tasks||[]).map(r=>r.evidence)].join('\n')
  const planned=/(?:计划|整理|列出|共)\s*(\d+)\s*条|([0-9]+)\s*条(?:回归|测试)用例/.exec(text)
  const zero=/(?:实际改动|目标文件变更|文件变更)\s*[：:]?\s*0\s*个/.test(text)
  const outcome=[zero?'仅交付方案 · 目标文件变更 0 个':'证据不足 · 历史任务缺少基线',
    planned&&'计划 '+(planned[1]||planned[2])+' 条',/(?:实跑|实际执行|测试执行)\s*[：:]?\s*0/.test(text)&&'实跑 0 项',
    '不满足开发验收'].filter(Boolean).join(' · ')
  return {goal:{kind:'implementation',original:t.prompt,targets:[],criteria:[],tests:[]},outcome,eligible:false,
    tests:{status:'pending',runs:[],total:0,gaps:[]},changes:[],gaps:['历史文本仅供参考，缺少执行前基线或可归属的实测结果'],
    next:'保留历史结论，重新发起有明确范围、责任人和必测项的实施任务。'}
}

// Compute one project- and edition-bound decision for every consumer.
// Re-summaries can read the original evidence, never rewrite its owner.
export function assessDevelopment(t,state,{detail,read,recordFor,proofs,versions,scans,correction,inbox}){
  if(!implementing(t))return historical(t)
  const goal=t.goal,gaps=[],changes=[],parts=[],ids=new Set([t.id])
  const outputs=[],workbench=onlyOutputs(goal)
  const owners=new Set([...goal.targets.filter(x=>x.action!=='preserve'),...goal.outputs||[]].map(x=>x.role))
  let insufficient=false,stale=!!state.stale.length,unnecessary=true
  const root=t.dispatched?detail(t.parent):t
  ids.add(root.id)
  const record=id=>id===t.id?state:recordFor(id)
  const parent=record(root.id),selection=parent?.selection
  const members=new Map()
  if(root.dispatch){
    for(const row of root.dispatch.tasks){
      if(row.status!=='done')gaps.push(nameOf(row.role)+' · '+(row.error||'未交付'))
      if(!row.id)continue
      try{
        const child=memberOf(root,row,detail)
        members.set(row.role,child)
        ids.add(child.id)
      }catch{gaps.push(nameOf(row.role)+' · 成员归属或运行状态未确认')}
    }
    // Do not treat a different historical code selection as the current writer.
    for(const pick of selection?.picks||[]){
      if(members.get(pick.role)?.id!==pick.taskId&&owners.has(pick.role))
        gaps.push(nameOf(pick.role)+' · 选定版本与实施记录不一致，请在返工中选择对应成员')
    }
  }else members.set(t.role,t)
  for(const role of owners){
    const child=members.get(role),result=child&&read(child)
    if(!result){
      insufficient=true
      gaps.push(nameOf(role)+' · 证据不足，缺少本轮实施记录或基线')
      continue
    }
    const check=checkImplementation({...child,goal},result,scans)
    insufficient||=check.insufficient
    stale||=check.stale
    const output=outputFor(goal,role)
    const part=[child.id,result.round,result.beforeFingerprint,check.fingerprint]
    if(output){
      if(JSON.stringify(outputFor(child.goal,role))!==JSON.stringify(output)){
        insufficient=true
        gaps.push(nameOf(role)+' · 非文件目标与实施记录不一致')
      }else{
        const delivery=inbox.inspect(child,result.knowledge,scans)
        outputs.push(delivery)
        stale||=delivery.stale
        for(const reason of delivery.gaps)gaps.push(nameOf(role)+' · '+reason)
        part.push(delivery.items)
      }
    }else unnecessary&&=result.unnecessary
    parts.push(part)
    for(const c of result.changes)changes.push({...c,role,taskId:child.id,round:result.round,batchId:result.batchId})
    for(const reason of check.gaps)gaps.push(nameOf(role)+' · '+reason)
    if(!output&&!result.changes.length&&!check.insufficient)gaps.push(nameOf(role)+' · '+reasons(result))
  }
  if(state.stale.length)gaps.push('依据已变化 · '+state.stale.join('、'))
  if(state.automated.unpaired?.length)gaps.push('资源与 .meta 不成对')
  gaps.push(...(state.dispatchIssues||[]))
  if(t.status!=='done')gaps.push(t.error||'任务未正常结束')
  const fingerprint=insufficient||stale||!parts.length?'':digest(JSON.stringify([t.path,goal,parts,
    selection?.hash,selection?.at,parent?.selectionEpoch]))
  // Two summaries can be siblings, and a retest may retain the same
  // program. Resolve by immutable writer IDs, not just the immediate parent.
  if(root.dispatch?.approvedAt&&parts.length&&['done','failed','stopped'].includes(root.status)){
    for(const edition of versions(root.id).items){
      if(!parts.every(([id])=>edition.tasks.some(row=>row.id===id)))continue
      ids.add(edition.id)
      for(const row of edition.tasks)ids.add(row.id)
    }
  }
  const taskIds=[...ids]
  const writer=members.get('code')
  const required=writer?.correctionId?[...goal.tests,...writer.correctionTests]:goal.tests
  const files=taskIds.flatMap(id=>proofs(id,record(id)))
  const tests=workbench&&!required.length?
    {status:'not-required',total:0,gaps:[],runs:[]}:
    assessTests({project:t.path,taskIds,fingerprint,required,files})
  if(tests.status==='not-required'&&files.some(f=>!f.detached&&(f.invalid||!f.summary?.passedAll)))
    gaps.push('附加测试未全部通过或无法校验')
  const base=workbench?outputs.map(o=>o.outcome).join(' · ')||'证据不足 · 缺少知识交付记录':
    reasons({insufficient,unnecessary,gaps,changes})
  const implementationReady=!!fingerprint&&!gaps.length&&(!hasFileChanges(goal)||changes.length>0)
  const onlyTestGaps=implementationReady&&tests.status==='pending'&&goal.tests.length>0&&
    !tests.runs.some(f=>f.invalid&&!f.detached||f.valid&&!f.summary.passedAll)
  gaps.push(...tests.gaps)
  const proof=writer?.correctionId&&correction(writer,{project:t.path,taskIds,fingerprint,files:tests.runs,changed:!!changes.length})
  const verified=!proof||proof.status==='verified'
  if(!verified)gaps.push(...proof.reasons.map(s=>'纠错核对 · '+s))
  const eligible=implementationReady&&(tests.status==='passed'||tests.status==='not-required')&&verified
  const signed=state.history?.at(-1)
  const accepted=eligible&&state.verdict==='accepted'&&signed?.fingerprint===fingerprint&&
    JSON.stringify(signed?.tests)===JSON.stringify(reviewedRuns(tests))
  const returned=state.verdict==='changes'?'需修改':state.verdict==='insufficient'?'证据不足':''
  const ready=workbench?base:'已变更 · 实测通过'
  const outcome=stale?'需复验 · 目标或依据已变化':insufficient?base:
    eligible&&returned?ready+' · 人工退回 · '+returned:
    eligible?(accepted?'验收通过':ready+(state.verdict==='skipped'?' · 无需验收':' · 待人工验收')):
    tests.status==='failed'?'需修改 · 测试失败':!verified&&tests.status==='passed'?'需复验 · 纠错依据未通过':base
  const next=state.verdict==='skipped'?'已标记无需验收，未记录为通过。':eligible&&returned?'请处理人工退回意见，并逐项复核。':
    eligible?(accepted?'已记录人工确认。':'逐项核对原始要求，填写依据并确认验收。'):
    stale||insufficient?'核实版本和变更归属，重新执行并复验。':
    outputs.some(o=>o.pending)?'在「知识审核」逐条核对并批准，返回后重新核对入库结果。':
    outputs.some(o=>o.blocked)?'核对候选、来源和交付数量，安排知识责任人返工。':
    workbench&&!required.length?'核对知识交付记录和未完成项。':
    !workbench&&!changes.length||base.startsWith('部分')?'核对目标缺口和保留项，安排实施或返工。':
    '在验收页连接对应编辑器，按必测模式和筛选范围运行验证。'
  return {goal,outcome,changes,gaps:[...new Set(gaps)],tests,fingerprint,stale,implementationReady,onlyTestGaps,eligible,accepted,next,
    ...(outputs.length&&{outputs}),
    ...(proof&&{correction:proof})}
}

export function reviewedRuns(tests){
  return tests.runs.filter(f=>f.valid).map(f=>({taskId:f.taskId,sha256:f.sha256,runId:f.editor.runId}))
}

export function developmentReport(a){
  if(!a)return []
  const lines=['','## 开发验收','','- 原始要求 '+a.goal.original,'- 实施结果 '+a.outcome,'- 变更指纹 '+(a.fingerprint||'无法确认')]
  const action={add:'新增',modify:'修改',delete:'删除',preserve:'保留',rename:'重命名'}
  for(const target of a.goal.targets)lines.push('- 责任人 '+nameOf(target.role)+' · '+action[target.action]+' '+target.path+
    (target.absent?' · 清除 '+target.absent:''))
  for(const output of a.outputs||[]){
    lines.push('','### 非文件交付 · '+nameOf(output.role)+' · '+output.scope,'','- '+output.outcome+' · 至少 '+output.minimum+' 条')
    for(const item of output.items)lines.push('- '+item.title+' · '+item.id+' · '+
      ({pending:'待审核',approved:'已入库',rejected:'已驳回',stale:'需复验'})[item.status]+' · 来源任务 '+output.taskId,
      ...(item.sources||[]).map(source=>'  - 引用 '+source))
  }
  if(!onlyOutputs(a.goal))lines.push('','### 本轮实际变化','')
  for(const c of a.changes)lines.push('- '+nameOf(c.role)+' · '+c.taskId+' · 第 '+c.round+' 轮 · '+action[c.type]+' '+
    (c.from?c.from+' → ':'')+c.path+' · '+(c.before.hash||'不存在')+' → '+(c.after.hash||'不存在'))
  if(a.tests.status!=='not-required')lines.push('','### 测试结果','','- 匹配必测范围的实跑 '+a.tests.total+' 项')
  for(const item of a.goal.tests)lines.push('- 必测 '+item.mode+' · '+(item.filter||'全部用例'))
  for(const f of a.tests.runs){
    const e=f.editor,s=f.summary
    lines.push('- '+(e?'Unity '+e.version+' · '+e.project+' · '+e.mode+' · '+(e.filter||'全部用例')+
      ' · '+e.runId+' · '+(e.fingerprint||'版本未绑定'):'手动上传 XML')+' · 任务 '+f.taskId+
      ' · '+(e?.at||f.at?new Date(e?.at||f.at).toISOString():'时间未知')+' · 总数 '+s.total+' / 通过 '+s.passed+' / 失败 '+s.failed+
      ' / 跳过 '+s.skipped+' / 不确定 '+s.inconclusive+(f.detached?' · 附件已移除':'')+(f.reason?' · '+f.reason:''))
  }
  for(const gap of a.gaps)lines.push('- 缺口 '+gap)
  lines.push('- 下一步 '+a.next)
  return lines
}
