const modeName={editmode:'EditMode',playmode:'PlayMode'}
const scopeName=({mode,filter})=>modeName[mode]+' · '+(filter||'全部用例')
const scopeKey=({mode,filter})=>JSON.stringify([mode,filter])
function consistent(summary){
  if(!summary)return false
  const {total,passed,failed,skipped,inconclusive,passedAll}=summary
  return [total,passed,failed,skipped,inconclusive].every(n=>Number.isSafeInteger(n)&&n>=0)&&
    total>0&&total===passed+failed+skipped+inconclusive&&passedAll===(passed===total)
}

// Only editorJobs stamps these fields, after re-reading the target version.
// A plain XML import has no reliable execution time or version association.
function issue(file,project,taskIds,fingerprint,seen){
  const run=file.editor
  if(file.invalid||!consistent(file.summary))return '测试报告无效，计数或校验失败'
  if(!run)return '外部 XML 无法证明代码版本，仅供参考'
  if(run.simulated||run.source!=='unity'||!run.version||!run.runId||!Number.isSafeInteger(run.at)||run.at<=0||
     !Object.hasOwn(modeName,run.mode)||typeof run.filter!=='string')return '缺少有效的 Unity 编辑器运行信息'
  if(run.project!==project||!taskIds.includes(run.taskId)||file.taskId&&run.taskId!==file.taskId)
    return '项目或任务与本次验收不匹配'
  if(seen.has(run.runId))return '重复的测试运行编号'
  seen.add(run.runId)
  if(!fingerprint||run.fingerprint!==fingerprint)return '无法关联本次代码版本或选定交付，需复验'
  if(file.detached&&file.summary.passedAll)return '通过报告已移除'
}

export function assessTests({project,taskIds,fingerprint,required=[],files=[]}){
  const gaps=[],seen=new Set()
  let failed=false,total=0
  if(!required.length)gaps.push('未约定必测模式和范围')
  const runs=files.filter(f=>f.kind==='nunit')
    .sort((a,b)=>(a.editor?.at||a.at||0)-(b.editor?.at||b.at||0))
    .map(file=>{
      const reason=issue(file,project,taskIds,fingerprint,seen)
      return {...file,valid:!reason,reason}
    })
  if(runs.some(r=>r.invalid&&!r.detached))gaps.push('测试报告校验失败，请核对损坏的附件并重新验证')
  // An exact filter is a reproducible request to the Test Framework. A
  // narrower filter, a substring or a count cannot certify that same scope.
  const scopes=new Map(required.map(test=>[scopeKey(test),test]))
  const latestByScope=new Map()
  for(const run of runs){
    if(!run.valid)continue
    const key=scopeKey(run.editor)
    // A newly discovered failure creates a retest obligation of its own.
    if(run.summary.failed)scopes.set(key,run.editor)
    if(!scopes.has(key)){
      run.valid=false
      run.reason='测试模式或筛选范围与必测项不符'
      continue
    }
    const prior=latestByScope.get(key)
    if(prior){
      prior.valid=false
      prior.reason='已有同版本同范围的复测结果'
    }
    latestByScope.set(key,run)
  }
  for(const [key,test] of scopes){
    const name=scopeName(test),latest=latestByScope.get(key)
    if(!latest){
      const reasons=runs.filter(r=>!r.editor||r.editor.mode===test.mode).map(r=>r.reason).filter(Boolean)
      gaps.push(name+' 缺少匹配的实测报告'+(reasons.length?' · '+[...new Set(reasons)].join('，'):''))
      continue
    }
    const {summary}=latest
    total+=summary.total
    if(summary.failed){
      failed=true
      gaps.push(name+' 失败 '+summary.failed+' 项，需修改后复测')
    }else if(!summary.passedAll)gaps.push(name+' 未跑完，跳过 '+summary.skipped+' 项，不确定 '+summary.inconclusive+' 项')
  }
  // A removed failure cannot reveal the earlier green result. An unbound
  // failure calls for a fresh run of each required scope, never a new upload.
  const imported=runs.findLast(r=>!r.editor&&r.summary?.failed)
  if(imported&&required.some(test=>{
    const r=latestByScope.get(scopeKey(test))
    return !r?.summary.passedAll||!imported.at||r.editor.at<=imported.at
  })){
    failed=true
    gaps.push('导入报告有失败项，请核查后在编辑器复测全部必测范围')
  }
  return {status:failed?'failed':gaps.length?'pending':'passed',gaps,runs,total}
}
