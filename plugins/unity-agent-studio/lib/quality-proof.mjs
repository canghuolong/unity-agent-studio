import {checkTargetPath} from './goals.mjs'
import {assessTests} from './test-proof.mjs'

// NUnit renders parameters in FullName. Keep that string intact, including
// quotes, whitespace and argument types. Never split it or match a prefix.
const fields=['mode','filter','assembly','fullName','testPath','line','expected']
const label=(s,n)=>typeof s==='string'&&s.length>0&&s.length<=n&&s===s.trim()&&!/[\x00-\x1f\x7f]/.test(s)
const hash=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const scope=s=>s&&['editmode','playmode'].includes(s.mode)&&typeof s.filter==='string'&&
  s.filter===s.filter.trim()&&s.filter.length<=160&&!/^-|[\x00-\x1f\x7f]/.test(s.filter)

export function checkCaseTarget(target,mode,filter){
  if(!scope(target)||Object.keys(target).some(k=>!fields.includes(k))||
    target.mode!==mode||typeof filter!=='string'||target.filter!==filter.trim()||
    !label(target.assembly,256)||!label(target.fullName,1024)||!label(target.expected,256)||
    !Number.isSafeInteger(target.line)||target.line<1||!/^Assets\/.+\.cs$/.test(target.testPath))
    throw Error('请核对目标用例的范围、程序集、完整名称、测试文件、断言行和预期值')
  if(!target.fullName.toLowerCase().includes(target.filter.toLowerCase()))throw Error('目标用例不在本次测试名筛选范围内')
  checkTargetPath(target.testPath)
}

// Each snapshot has the same trusted project, taskIds, fingerprint and files
// inputs as assessTests. Do not accept an agent's verdict or a saved "valid" flag.
function inspect(snapshot,target,required){
  if(!snapshot?.project||!hash(snapshot.fingerprint)||!Array.isArray(snapshot.taskIds)||!snapshot.taskIds.length||
    !Array.isArray(snapshot.files)||snapshot.files.some(f=>!f))return {gap:'缺少项目、任务、代码版本或实测报告'}
  const tests=assessTests({...snapshot,required})
  const ids=new Set()
  for(const f of tests.runs){
    if(f.editor?.fingerprint!==snapshot.fingerprint)continue
    if(ids.has(f.editor.runId))return {gap:'测试运行编号重复，无法确认结果归属'}
    ids.add(f.editor.runId)
  }
  const file=tests.runs.find(f=>f.valid&&f.editor.mode===target.mode&&f.editor.filter===target.filter)
  if(!file||file.detached)return {gap:'缺少本版本、目标范围的 Unity 实测报告'}
  const run=file.editor,row=run.caseResult
  if(run.caseGap)return {gap:run.caseGap}
  if(snapshot.testHash!==undefined&&snapshot.testHash!==run.testHash)return {gap:'目标测试文件已变化或无法读取，请重新验证'}
  if(!/^6000\./.test(run.version)||!hash(run.testHash)||run.reported!==file.summary.total||
    run.passed!==file.summary.passedAll||!row||!fields.every(k=>row[k]===target[k]))
    return {gap:'缺少匹配的 Unity 6 目标用例、参数、测试文件或断言明细'}
  if(!['Passed','Failed','Skipped','Inconclusive'].includes(row.status)||!file.summary[row.status.toLowerCase()])
    return {gap:'目标用例状态缺失或与报告不符'}
  return {tests,run,row,ids}
}

export function assessCorrectionProof({target,before,after,required}={}){
  let caseRef=null
  const result=(status,...reasons)=>({status,reasons,caseRef})
  const gap=(...reasons)=>result('unverified',...reasons)
  try{checkCaseTarget(target,target?.mode,target?.filter)}
  catch{return gap('目标用例或断言不完整')}
  caseRef={assembly:target.assembly,fullName:target.fullName}
  const first=inspect(before,target,[target])
  if(first.gap)return gap('原版 · '+first.gap)
  if(first.row.status==='Passed')return result('not_reproduced','原版目标用例已通过')
  if(first.row.status!=='Failed'||first.row.assertionMatched!==true)return gap('未核实原版在指定断言处失败')
  if(after===undefined)return result('reproduced','已核实原版目标断言失败')
  if(!Array.isArray(required)||!required.every(scope))return gap('缺少有效的必测范围')
  // assessTests turns an unexpected failure into a retest obligation. Carry
  // that obligation across the version boundary as well.
  const failedScopes=first.tests.runs.filter(f=>f.valid&&f.summary.failed).map(f=>f.editor)
  const last=inspect(after,target,[target,...required,...failedScopes])
  if(last.gap)return gap('复测 · '+last.gap)
  if(first.run.project!==last.run.project||first.run.version!==last.run.version||first.run.testHash!==last.run.testHash)
    return gap('项目、Unity 版本或测试文件内容已变化')
  if(after.changed===false||first.run.fingerprint===last.run.fingerprint)return gap('复测必须绑定有实际变更的新版')
  if(last.tests.runs.some(f=>f.valid&&(first.ids.has(f.editor.runId)||f.editor.at<=first.run.at||f.editor.version!==first.run.version)))
    return gap('每个必测范围均需在复现后用同一 Unity 版本和新的运行编号复测')
  if(last.tests.runs.some(f=>f.valid&&f.summary.failed))return result('failed',...last.tests.gaps)
  if(last.row.status!=='Passed'||last.tests.status!=='passed')return gap(...last.tests.gaps)
  return result('verified')
}
