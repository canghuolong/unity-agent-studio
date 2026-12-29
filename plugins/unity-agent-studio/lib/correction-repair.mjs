import {digest} from './evidence.mjs'
import {matchingCases} from './editor-verification.mjs'
import {projectBaseline} from './quality-preflight.mjs'
import {assessCorrectionProof} from './quality-proof.mjs'
import {inspectRepair,checkRepair} from './correction-writer.mjs'
import {inspectCase} from './correction-case.mjs'
import {testAnchor,testDestination} from './implementation.mjs'

const same=(a,b)=>a.mode===b.mode&&a.filter===b.filter
const blocked=()=>Error('未核实同一项目、可写分支、仓库基线、Force Text 或本轮文件范围，请检查 Git 状态。')
const hash=value=>digest(JSON.stringify(value))
function observed(proof){
  const failures=proof?.failures||[]
  if(failures.length!==1||failures[0].status!=='Failed')return
  // Only a scalar value can be shared. Exceptions, messages and stack
  // traces stay on the original review and are never sent to the model.
  return /\n  But was: +(-?\d{1,10}|True|False)\r?\n?$/.exec(failures[0].message)?.[1]
}

// The expected Git delta grows only when our worker records a write. Unity
// can create the mate asynchronously while the new script is importing.
export async function inspectWorkspace(inspect,scope,basis,change){
  const {path,script,files,addition,anchor}=scope
  const tracked=basis.files.map(f=>f.path),test=addition?.target.testPath
  if(addition)tracked.push(anchor.path)
  const project=await inspect(path,{offline:true,tracked,...(addition&&{creatable:[test,test+'.meta']})})
  const git=project.git
  if(project.path!==path||project.version!==basis.version||!project.forceText||!git?.repo||!git.root||
    !git.tracked||git.branch!==basis.branch||!/^(feat|fix|chore|agent)\/.+/.test(git.branch)||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(git.head)||git.head!==basis.head||
    basis.root&&git.root!==basis.root||!Array.isArray(git.files))throw blocked()
  const expected=[]
  if(addition){
    if(!git.creatable)throw Error('新测试或配套 .meta 已被跟踪、被 Git 忽略或无法核实，请检查测试目录。')
    if(files.length===2)testDestination(path,test,anchor.path,anchor)
    else{
      testAnchor(path,test,anchor.path,anchor)
      expected.push('?? '+test)
      if(files.length===4||git.files.length===2)expected.push('?? '+test+'.meta')
    }
  }
  if(change){
    if(change.path!==script||files.length!==4)throw blocked()
    expected.push(' M '+script)
  }
  if(expected.length){
    const names=git.files.map(line=>line.replace(/^(.{3})"([^"]+)"$/,'$1$2'))
    if(!git.dirty||names.length!==expected.length||expected.some(name=>!names.includes(name)))throw blocked()
  }else if(!git.writable||git.dirty||git.files.length||projectBaseline(project)!==basis.baseline)throw blocked()
  checkRepair(scope,change)
  return git.root
}

function obligations(plan,target){
  const tests=[{mode:target.mode,filter:target.filter}]
  for(const {mode,filter} of plan.scope.tests){
    if(!tests.some(t=>same(t,{mode,filter})))tests.push({mode,filter})
  }
  return tests
}

async function bindRepair(plan,current,env,services,scope,target,tests,cases,extra){
  const {task,record,authority}=current
  const a=record.assessment
  services.prepare(task,scope)
  const basis={authority,baseline:env.baseline,branch:env.branch,head:env.head,pid:env.pid,version:env.version,
    dispatch:task.dispatch.version,review:record.version,selection:record.selection?.hash,fingerprint:a.fingerprint,
    evidence:services.evidence(record),catalog:hash(cases),diagnosis:plan.revision,target,files:scope.files,call:scope.call,tests,
    priorRunIds:a.tests.runs.map(f=>f.editor?.runId).filter(Boolean),...extra}
  basis.root=await inspectWorkspace(services.inspect,scope,basis)
  plan.revision=hash(basis)
  return {basis,cases,scope}
}

async function additionPlan(plan,current,env,services){
  const {task,record}=current,a=record.assessment
  const {target,files}=plan.scope,script=files.find(f=>f.action==='after_failure')?.path
  const definition=env.assemblies.find(item=>item.name===target.assembly&&item.mode===target.mode)?.path
  const proposal=plan.addTest={ready:false}
  try{
    if(!definition||!script||task.archived||record.verdict==='skipped'||!current.ordinary||!env.pid||
      a.tests.runs.some(f=>f.invalid&&!f.detached))
      throw Error('请核对普通写入权限、交付状态、编辑器和已有测试证据。')
    const scope=inspectCase({path:task.path,script,scriptHash:a.changes.find(c=>c.path===script)?.after.hash,
      target,symptom:services.symptom,definition})
    const {addition,anchor}=scope,added=addition.target
    const tests=obligations(plan,added)
    const suite=added.fullName.slice(0,added.fullName.lastIndexOf('.')+1).toLowerCase()
    const casesBefore=tests.map(t=>matchingCases(env.cases,t))
    if(env.cases.some(c=>c.fullName.toLowerCase().startsWith(suite))||casesBefore[0].length||
      casesBefore.slice(1).some(list=>!list.length)||tests.length>15)
      throw Error('新增测试类或用例名已有占用，或原必测范围无法核实。')
    const projected=[...env.cases,added]
    const cases=tests.map(t=>matchingCases(projected,t))
    if(cases.some(list=>new Set(list.map(c=>c.fullName)).size!==list.length))
      throw Error('必测清单中存在同名用例，请核对程序集和筛选。')
    Object.assign(proposal,{tests,design:addition.design,target:added})
    const data=await bindRepair(plan,current,env,services,scope,added,tests,cases,{addition,anchor})
    proposal.ready=true
    return {...data,casesBefore}
  }catch(e){
    proposal.reason={code:'case_guard',message:e.code?'无法检查新增测试条件，请核对项目状态。':e.message}
    return {}
  }
}

export async function repairPlan(plan,current,env,services){
  if(plan.action==='add_test')return additionPlan(plan,current,env,services)
  const {last}=services
  const {task,record}=current
  const {target,call}=plan.scope,script=plan.scope.files[0].path
  const tests=obligations(plan,target)
  plan.repair={tests,ready:false,reads:[script,target.testPath],receiver:'code'}
  const a=record.assessment,runs=a.tests.runs
  const hit=runs.find(f=>f.valid&&same(f.editor,target))
  const cases=tests.map(test=>matchingCases(env.cases,test))
  try{
    const actual=observed(hit?.editor)
    if(last?.sourceRunId&&last.sourceRunId===hit?.editor.runId&&
      (last.phase==='not_reproduced'||last.probe?.unstable))throw Error('上轮未复现或结果不稳定，请人工核查后重新实测。')
    if(task.archived||record.verdict==='skipped'||!current.ordinary||!env.pid||tests.length>15||
      !hit||actual===undefined||hit.editor.version!==env.version||hit.summary.failed!==1||hit.summary.skipped||hit.summary.inconclusive||
      runs.some(f=>f.invalid&&!f.detached)||cases.some(items=>!items.length))
      throw Error('请核对普通写入权限、交付状态、编辑器和已有测试证据。')
    // The Unity CLI can omit the assembly in result rows. Require names to
    // identify one test per filter before granting a write to this worker.
    if(hit.summary.total!==cases[0].length||cases.some(list=>new Set(list.map(c=>c.fullName)).size!==list.length))
      throw Error('复现范围与失败记录数量不符，或必测清单存在同名用例，请核对筛选和程序集。')
    if(runs.some(f=>f!==hit&&f.editor?.fingerprint===a.fingerprint&&same(f.editor,target)&&
      (observed(f.editor)!==actual||!(f.editor.caseResult?.assertionMatched||f.editor.candidate)||
        (f.editor.caseResult||f.editor.candidate).fullName!==target.fullName||f.editor.testHash!==hit.editor.testHash)))
      throw Error('同版本的用例结果或测试内容不一致，请先排查不稳定的测试。')
    const scope=inspectRepair({path:task.path,script,call,target,testHash:hit.editor.testHash,
      scriptHash:a.changes.find(c=>c.path===script)?.after.hash})
    const data=await bindRepair(plan,current,env,services,scope,target,tests,cases,{actual,sourceRunId:hit.editor.runId})
    plan.repair.actual=actual
    plan.repair.ready=true
    return data
  }catch(e){
    plan.repair.reason={code:'repair_guard',message:e.code?'无法检查纠错条件，请核对项目状态。':e.message}
    return {}
  }
}

export function reproduction(run,basis,proof,meta){
  // The prior version stays immutable. Keep the server-bound case and totals
  // separately, without copying private stack traces, logs or NUnit payloads.
  const {failures,...editor}=proof
  const file={kind:'nunit',sha256:meta.sha256,summary:meta.summary,editor,taskId:run.id}
  const before={project:run.path,taskIds:[run.id],fingerprint:basis.fingerprint,testHash:basis.addition?.hash||basis.files[2].hash,files:[file]}
  let result=assessCorrectionProof({target:basis.target,before})
  if(meta.summary.skipped||meta.summary.inconclusive||meta.summary.failed>1||
    result.status==='not_reproduced'&&!meta.summary.passedAll)
    result={status:'unverified',reasons:['复现范围内存在跳过、未完成或其他失败。']}
  const actual=observed(proof)
  if(result.status==='reproduced'&&basis.addition&&(!actual||actual===basis.target.expected||
    /^(True|False)$/.test(actual)!==/^(True|False)$/.test(basis.target.expected)))
    result={status:'unverified',reasons:['原版断言未提供可核实且不同于预期的实测值。']}
  if(result.status==='reproduced'&&!basis.addition&&actual!==basis.actual)
    result={status:'unverified',unstable:true,reasons:['同一断言两次实测值不一致，请排查不稳定结果。']}
  return {status:result.status,reasons:result.reasons,unstable:!!result.unstable,editorRunId:proof.runId,at:proof.at,before,
    ...(basis.addition&&result.status==='reproduced'&&{actual})}
}

// Follow the actual program worker across retained deliveries and repeated
// summaries. Text, user imports and new selections cannot mint a replacement
// for this run's attested before/after evidence.
export function assessRepair(db,writer,after){
  const gap=message=>({status:'unverified',reasons:[message]})
  try{
    const row=db.prepare('SELECT r.body,p.basis FROM correction_runs r JOIN correction_plans p ON p.planId=r.planId WHERE r.project=? AND r.runId=?')
      .get(writer.path,writer.correctionId)
    if(!row)return gap('缺少本次纠错记录')
    const run=JSON.parse(row.body),basis=JSON.parse(row.basis)
    if(run.writerId!==writer.id||run.newTaskId!==writer.parent||!run.change||!run.fingerprint||run.fingerprint!==after.fingerprint)
      return gap('纠错交付或指纹已变化，需要重新核实')
    const files=[...basis.files]
    if(basis.addition){
      const name=basis.target.testPath
      if(run.testFiles?.length!==2||run.testFiles[0].path!==name||run.testFiles[1].path!==name+'.meta'||
        run.testFiles[0].hash!==basis.addition.hash)return gap('缺少本轮新增测试和配套文件的完整记录')
      testAnchor(writer.path,name,basis.anchor.path,basis.anchor)
      files.push(...run.testFiles)
    }
    checkRepair({path:writer.path,script:run.change.path,files},run.change)
    const result=assessCorrectionProof({target:basis.target,before:run.probe.before,
      after:{...after,testHash:files[2].hash},required:basis.tests})
    if(result.status!=='verified')return result
    if(!['verifying','awaiting_review'].includes(run.phase)||!basis.tests.every(test=>after.files.some(f=>
      f.valid&&!f.detached&&f.taskId===run.newTaskId&&f.editor?.correctionId===run.runId&&same(test,f.editor)&&
      !basis.priorRunIds.includes(f.editor.runId)&&
      f.editor.reported===f.summary.total&&f.summary.passedAll)))return gap('缺少与本轮对应的完整复测记录')
    return result
  }catch{return gap('纠错文件或测试证据无法核对，请确认内容及配套文件')}
}
