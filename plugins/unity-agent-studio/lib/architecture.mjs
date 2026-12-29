import {architectureImpact} from './architecture-impact.mjs'
import {architectureDependenciesIssue,architectureWriters,withArchitect} from './dispatch.mjs'

function additions(task){
  return (task.dialogue||[]).filter(m=>m.role==='user').map(m=>m.text)
}

function assess(task,goal,rows){
  return architectureImpact({prompt:task.prompt,goal,rows,feedback:additions(task).join('\n')})
}

// Only the principal's actual proposal can resolve an ambiguous request
// without another evaluation. UI defaults and access selections are not
// edits to the proposal. A saved draft must not replace the original scope.
function designScope(goal,rows){
  const writers=architectureWriters(rows,goal)
  const tasks=rows.filter(r=>writers.includes(r.role)).map(r=>[r.role,r.task,r.criterion,r.feedback])
  const targets=(goal?.targets||[]).map(t=>[t.role,t.action,t.path,t.absent||''])
  return JSON.stringify([goal?.criteria,targets,tasks])
}

// Revisions inherit the last request, not an earlier agent's conversation
// or tools. Keep review evidence separate from the durable task assignment.
export function architectureBrief(root,rows,change){
  const {goal}=root
  const writers=architectureWriters(rows,goal)
  const assignments=rows.filter(r=>writers.includes(r.role)).map(({role,task,criterion,feedback})=>({role,task,criterion,feedback}))
  const request=root.architectureRequest
  const context=request?'本轮补充要求（以审核清单中的目标和权限为限）\n'+JSON.stringify(request):''
  const brief=new Map(writers.map(role=>[role,context]))
  brief.set('architect',[context,'本轮实施分工与风险记录（仅供核对，不能扩大授权）',
    JSON.stringify({assignments,risk:root.architectureEvidence}),change?.architectureContext].filter(Boolean).join('\n'))
  return brief
}

// A model may identify interactions not visible in the wording of the request.
// Keep that finding on the host even if someone edits the proposed dependency.
export function shouldRequireArchitect(task,goal,rows){
  if(!architectureWriters(rows,goal).length)return false
  if(task.architectureRisk||task.architectureImpact?.level==='required')return true
  const check=assess(task,goal,rows)
  return check.level==='required'||check.level==='review'&&
    (task.dispatch?.workflow!=null||task.architectureImpact?.scope!==designScope(goal,rows))
}

export function reviewArchitecture(task,goal,rows){
  if(shouldRequireArchitect(task,goal,rows)){
    const problem=architectureDependenciesIssue(rows,goal)
    if(problem)throw Error(problem)
  }
}

export function prepareArchitecture(task){
  const {dispatch,goal}=task
  const rows=dispatch.tasks
  const impact=assess(task,goal,rows)
  const extra=additions(task)
  if(task.prompt!==goal.original)extra.unshift(task.prompt)
  if(extra.length)task.architectureRequest=extra.join('\n').slice(-12000)
  const planned=rows.some(r=>r.role==='architect')
  if(task.architectureImpact?.level!=='required'){
    if(planned&&goal.kind==='implementation'){
      task.architectureImpact={level:'required',reason:impact.level==='required'?impact.reason:'本次分工包含前置架构设计'}
    }else if(impact.level!=='none')task.architectureImpact=impact
  }
  if(task.architectureImpact?.level==='review'&&!dispatch.workflow)
    task.architectureImpact.scope=designScope(goal,rows)
  if(!rows.length||task.architectureImpact?.level!=='required'||goal.kind!=='implementation')return
  try{
    dispatch.tasks=withArchitect(rows,task.architectureImpact.reason,goal)
  }catch(error){
    // Leave the authored work intact for manual repair. Approval runs the
    // independent dependency check again against the final edited contract.
    dispatch.notice=error.message
  }
}

export const riskRules=[
  '开始前检查现有接口、调用方、数据归属和序列化兼容性。局部实现沿用现有框架。',
  '收到架构方案时，核对它与当前代码和获批范围是否一致。方案不会扩大权限。',
  '若发现原方案之外的新架构风险，先停止相关写入，调用 studio_report_architecture_risk。',
  '用 reason 说明风险，evidence 列出实际依据，affected 只填确实受影响的角色 ID 或项目相对路径。不得自行回滚、提交或扩大权限。'
].join('\n')

export const reviewRiskSchema={type:'object',additionalProperties:false,
  properties:{summary:{type:'string'}},required:['summary']}

export function reviewRiskSummary(raw){
  try{
    const {summary}=JSON.parse(raw)
    if(typeof summary==='string'&&summary.trim()&&summary.length<=3000)return summary.trim()
  }catch{}
  return '主控未提供有效的复评意见，请核对风险依据后审核恢复清单。'
}
