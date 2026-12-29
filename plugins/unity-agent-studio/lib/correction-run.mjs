import {randomUUID} from 'node:crypto'
import {digest} from './evidence.mjs'
import {matchingCases,refreshRepair} from './editor-verification.mjs'
import {projectBaseline} from './quality-preflight.mjs'
import {previewCorrection} from './quality-diagnosis.mjs'
import {correctionStore} from './correction-store.mjs'
import {repairPlan,inspectWorkspace,reproduction} from './correction-repair.mjs'
import {applyRepair,repairPatch} from './correction-writer.mjs'
import {caseDraft,writeCase,bindCase,observeCase} from './correction-case.mjs'

const hash=value=>digest(JSON.stringify(value))
const problem=(code,message)=>Object.assign(Error(message),{code})
const stale=()=>problem('basis_changed','项目、交付、权限或验收依据已变化，请刷新后重新诊断')
const evidence=record=>hash([record.version,record.files.map(f=>[f.id,f.sha256]),record.assessment.tests.runs])
const readyMessage='全部必测已通过，等待人工验收。'
const disabled=(feature,stopped=false)=>({code:feature+'_disabled',message:'当前项目已关闭'+
  (feature==='retest'?'自动补测':'自动纠错（含补写测试）')+'。'+
  (stopped?'本轮已停止，保留已产生的差异和证据。':'如需使用，请在「项目与连接」中开启后重新诊断。')})
const storageError=e=>typeof e.code==='string'&&e.code.startsWith('ERR_SQLITE')
const recovery={code:'storage_error',message:'本地存储异常，已停止本轮操作。请检查可用空间和工作台数据目录，重启服务后重新诊断。'}

function checkSource({authority,record},basis,expectedEvidence){
  if(authority!==basis.authority||!record.assessment?.implementationReady||record.stale.length||
    record.assessment.fingerprint!==basis.fingerprint||evidence(record)!==expectedEvidence)throw stale()
}

export function correctionReport(run){
  if(!run)return ''
  const repair=run.kind==='repair',name=repair?'定向纠错':'补测'
  const phases={approved:'已确认',reproducing:'正在复现原版',preparing:'准备新版',proposing:'正在请求程序建议',
    designing_test:'正在起草测试',writing_test:'正在新增测试',importing_test:'正在等待测试编译和配套文件',
    writing:'正在应用补丁',summarizing:'正在核对实施记录',importing:'正在等待编译和重载',not_reproduced:'未复现',
    verifying:repair?'正在复测新版':'正在补测',awaiting_review:'本轮通过',failed:'测试失败',unverified:'验证未完成',
    blocked:name+'受阻',interrupted:name+'中断',cancelled:'已停止'+name}
  const lines=['','## 最近一轮'+name+'记录','','- 轮次 '+run.runId+' · '+phases[run.phase]+' · 验收版本 '+run.reviewVersion,
    '- 更新时间 '+new Date(run.updatedAt).toISOString(),'- 已附报告 '+run.completed.length+' / '+run.tests.length+'，最终结论以当前验收为准。']
  if(repair){
    const {target,probe,change}=run
    lines.push('- 原版任务 '+run.id+' · 验收版本 '+run.sourceVersion+(run.sourceRunId?' · Unity '+run.sourceRunId:''),
      '- 断言 '+target.assembly+' · '+target.fullName+' · '+target.testPath+' 第 '+target.line+' 行 · 预期 '+target.expected+
      (run.actual!==undefined?' · 实际 '+run.actual:''))
    if(run.addition){
      const {method,inputs}=run.addition.design
      lines.push('- 补写测试 · '+method+' · 依次输入 '+inputs.join(' → '))
      for(const f of run.testFiles||[])lines.push('- 已核实新增 '+f.path+' · '+f.hash)
      if(run.testPlan&&!run.testFiles?.length)lines.push('- 请核对测试写入结果 '+target.testPath)
      if(run.testPlan&&run.testFiles?.length!==2)lines.push('- 配套文件待核实 '+target.testPath+'.meta')
      if(!change&&!run.planned)lines.push('- 工作台尚未修改玩法脚本 '+run.script)
    }
    if(run.observation)lines.push('- '+run.observation.message)
    if(probe)lines.push('- '+(probe.status==='reproduced'?'原版已复现':probe.status==='not_reproduced'?'原版未复现':'原版待核实')+
      ' · Unity '+probe.editorRunId)
    if(run.newTaskId)lines.push('- 新版任务 '+run.newTaskId+' · 程序任务 '+run.writerId)
    if(change)lines.push('- 修改 '+change.path+' · '+change.beforeHash+' → '+change.afterHash)
    else if(run.planned)lines.push('- 未确认写入结果，请检查 '+run.script)
    if(run.stoppedAt)lines.push('- 停止时进度 · '+phases[run.stoppedAt])
  }
  for(const [i,test] of run.tests.entries()){
    const item=run.completed[i],summary=item?.summary
    const pending=run.current&&i===run.completed.length&&(!repair||run.fingerprint)
    const scope=(test.mode==='editmode'?'EditMode':'PlayMode')+' · '+(test.filter||'全部用例')
    if(item)lines.push('- '+scope+' · 通过 '+summary.passed+' / '+summary.total+' · 失败 '+summary.failed+
      ' · 跳过 '+summary.skipped+' · 不确定 '+summary.inconclusive+' · Unity '+item.editorRunId+' · 附件 '+item.proofRef)
    else lines.push('- '+scope+(pending?' · 尚未附报告'+(run.editorRunId?' · Unity '+run.editorRunId:''):' · 未运行'))
  }
  if(!run.active&&run.mayBeRunning)lines.push('- 已停止等待，请在 Unity 中核实上一次运行是否已结束。')
  return lines.join('\n').replaceAll('<','&lt;').replaceAll('>','&gt;')+'\n'
}

function retestPlan(plan,current,env){
  const {task,record,authority}=current
  const tests=[],seen=new Set()
  for(const item of plan.scope.tests){
    const test={mode:item.mode,filter:item.filter.trim()}
    const key=JSON.stringify(test)
    if(item.status==='passed'||seen.has(key))continue
    seen.add(key)
    tests.push(test)
  }
  const available=15-record.files.length
  let reason
  if(task.role!=='lead'||task.dispatch?.phase!=='complete'||!task.dispatch.approvedAt||task.archived||
    !record.assessment.implementationReady||record.verdict==='skipped')
    reason={code:'unsupported',message:'自动补测仅适用于最新、未归档且需要验收的主控实施交付。'}
  else if(!tests.length||!env.pid||plan.scope.tests.some(t=>!t.matches)||
    record.assessment.tests.runs.some(f=>f.invalid&&!f.detached||f.valid&&f.editor.version===env.version&&f.summary.failed))
    reason={code:'check_evidence',message:'请核对当前失败记录、测试范围和附件完整性。'}
  else if(tests.length>available)
    reason={code:'capacity',message:'还需 '+tests.length+' 个附件位，目前只剩 '+available+' 个。请自行核对已有附件，工作台不会自动移除报告。'}
  plan.retest={tests,available,ready:!reason,...(reason&&{reason})}
  const cases=tests.map(test=>matchingCases(env.cases,test))
  const basis={authority,baseline:env.baseline,branch:env.branch,head:env.head,pid:env.pid,version:env.version,
    dispatch:task.dispatch?.version,review:record.version,selection:record.selection?.hash,fingerprint:record.assessment.fingerprint,
    evidence:evidence(record),catalog:hash(cases),diagnosis:plan.revision}
  plan.revision=hash(basis)
  return {basis,cases}
}

export function createCorrectionRuns(db,{read,checkPath,inspect,editor,qualityEditor,changed,prepare,dispatchRepair}){
  const store=correctionStore(db)
  const previews=new Map()
  let active,epoch=randomUUID()
  const busy=()=>!!active
  const repairing=()=>!!active?.scope
  const locked=(path,id)=>active?.run.path===path&&active.ids.has(id)
  // A disk error may prevent even the terminal event from committing.
  // Never present an orphaned row as running or reuse its authorization.
  function snapshot(r){
    return observeCase(r?.active&&active?.run.runId!==r.runId?
      {...r,active:false,phase:'interrupted',seq:r.seq+1,reason:recovery}:r)
  }
  function readCurrent(p){
    checkPath(p)
    return read(p)
  }
  function describe(p){
    const token=epoch
    if(!active&&store.occupied(p.path))throw problem(recovery.code,recovery.message)
    return previewCorrection(p,{inspect,editor:qualityEditor,pending:editor.pending(p.path),busy:()=>busy()||editor.busy(),
      read:()=>{
        if(token!==epoch)throw stale()
        return readCurrent(p)
      },async bind(plan,current,env){
        if(!['retest','repair','add_test'].includes(plan.action))return {plan}
        const feature=plan.action==='retest'?'retest':'repair'
        if(!store.settings(p.path)[feature]){
          plan[plan.action==='add_test'?'addTest':feature]={ready:false,reason:disabled(feature)}
          return {plan}
        }
        const data=plan.action==='retest'?retestPlan(plan,current,env):
          await repairPlan(plan,current,env,{inspect,prepare,evidence,last:store.latest(current.task),symptom:p.symptom})
        if(token!==epoch)throw stale()
        if(data.basis)checkSource(readCurrent(p),data.basis,data.basis.evidence)
        plan.planId=hash([token,plan.planId,plan.revision])
        return {plan,...data}
      }})
  }
  async function preview(p){
    const request=structuredClone(p)
    const {plan}=await describe(request)
    if((plan.retest?.ready||plan.repair?.ready||plan.addTest?.ready)&&!previews.has(plan.planId)){
      if(previews.size>=32)previews.delete(previews.keys().next().value)
      previews.set(plan.planId,{request,revision:plan.revision})
    }
    return plan
  }
  function assertCurrent(job){
    if(active!==job)throw stale()
    const r=job.run
    const current=readCurrent({path:r.path,id:r.fingerprint?r.newTaskId:r.id,version:r.reviewVersion})
    if(current.latestId!==(r.newTaskId||r.id))throw stale()
    checkSource(current,job.finalBasis||job.basis,job.evidence)
    return current
  }
  async function guard(job){
    assertCurrent(job)
    if(job.scope)await inspectWorkspace(inspect,job.scope,job.basis,job.run.change)
    else if(projectBaseline(await inspect(job.run.path,{offline:true}))!==job.basis.baseline)throw stale()
    assertCurrent(job)
  }
  function release(job){
    active=null
    changed(job.run.path)
  }
  function save(job,patch,state){
    if(active!==job)throw stale()
    const next={...job.run,...patch}
    store.transaction(()=>store.save(next,state))
    job.run=next
    if(!next.active)release(job)
  }
  function stop(phase,code,message){
    if(!active)return
    const job=active
    job.controller?.abort()
    editor.invalidate()
    try{save(job,{phase,active:false,reason:{code,message},stoppedAt:job.run.phase},phase)}
    catch(e){
      release(job)
      if(!storageError(e))throw e
      return snapshot(job.run)
    }
    return snapshot(job.run)
  }
  function resetPreviews(){
    previews.clear()
    epoch=randomUUID()
  }
  function invalidate(code,message){
    resetPreviews()
    return stop(code==='restart'?'interrupted':'cancelled',code,message)
  }
  function configure(p){
    if(!p.path||!['repair','retest'].includes(p.feature)||typeof p.enabled!=='boolean'||!Number.isSafeInteger(p.revision)||
      Object.keys(p).some(k=>!['path','feature','enabled','revision'].includes(k)))throw Error('请指定当前项目的自动补测或自动纠错设置')
    const settings=store.configure(p)
    if(settings.revision!==p.revision){
      resetPreviews()
      if(!p.enabled&&active?.run.path===p.path&&(active.run.kind||'retest')===p.feature){
        const {code,message}=disabled(p.feature,true)
        stop('cancelled',code,message)
      }
    }
    return settings
  }

  // Attach the evidence, advance exactly one acceptance version, and record
  // its reference in one short transaction. A late result cannot be rebased.
  function publish(job,proof,attach){
    if(active!==job)throw stale()
    const r=job.run
    const {next,stamp}=store.transaction(()=>{
      const {record}=assertCurrent(job)
      if(r.editorRunId&&proof.runId!==r.editorRunId||r.probe?.editorRunId===proof.runId||job.basis.priorRunIds?.includes(proof.runId)||
        record.assessment.tests.runs.some(f=>f.editor?.runId===proof.runId))
        throw problem('run_mismatch','Unity 运行编号重复或已变化，未采用本次结果。')
      const updated=attach(),file=updated.files.at(-1)
      if(updated.version!==r.reviewVersion+1||file?.editor?.correctionId!==r.runId||
        !updated.assessment.tests.runs.some(f=>f.valid&&f.id===file.id&&f.editor.runId===proof.runId))throw stale()
      const item={...r.current,editorRunId:proof.runId,proofRef:file.id,summary:file.summary,at:proof.at}
      const completed=[...r.completed,item]
      const next={...r,completed,reviewVersion:updated.version,mayBeRunning:false,current:null,editorRunId:null}
      if(file.summary.failed){
        next.phase='failed'
        next.reason=!job.scope?{code:'test_failed',message:'测试失败，已保留证据并停止。未授权任何自动修改。'}:
          proof.caseResult?.status==='Failed'?{code:'still_failing',message:'原用例仍然失败，已停止并保留本次差异。'}:
          {code:'regression',message:'发现新的回归失败，已停止并保留本次差异。'}
      }else if(!file.summary.passedAll||completed.length===r.tests.length&&!updated.assessment.eligible){
        next.phase='unverified'
        next.reason={code:'incomplete',message:'实测仍有缺口，请核对跳过或未完成的测试及验收依据。'}
      }else if(completed.length===r.tests.length){
        next.phase='awaiting_review'
        next.reason={code:'passed',message:job.scope?'原断言与全部必测均已通过，等待人工验收。':readyMessage}
      }
      next.active=next.phase==='verifying'
      store.save(next,'attached',item)
      return {next,stamp:evidence(updated)}
    })
    job.run=next
    job.evidence=stamp
    if(!next.active)release(job)
  }

  async function runTest(job,index,probe=false){
    await guard(job)
    const r=job.run,current=r.tests[index]
    save(job,{phase:probe?'reproducing':'verifying',current,mayBeRunning:false},'checking')
    const target=job.scope&&index===0?job.basis.target:undefined
    // A new test can be imported by a running writer, but its probe belongs
    // to the original implementation and is never attached to either review.
    await editor.retest({id:probe?r.id:r.newTaskId||r.id,path:r.path,version:r.reviewVersion,...current,...(target&&{target})},{
      probe,runId:r.runId,binding:{pid:job.basis.pid,version:job.basis.version,cases:job.cases[index],strict:!!job.scope},
      guard:()=>guard(job),
      beforeRun:async()=>{
        await guard(job)
        save(job,{mayBeRunning:true},'starting')
      },
      started:editorRunId=>save(job,{editorRunId},'running'),
      completed:()=>save(job,{mayBeRunning:false},'returned'),
      publish:(proof,attach,meta)=>{
        if(!probe)return publish(job,proof,attach)
        const {record}=assertCurrent(job)
        if(job.run.editorRunId!==proof.runId||record.assessment.tests.runs.some(f=>f.editor?.runId===proof.runId))
          throw problem('run_mismatch','无法确认复现运行的归属。')
        const result=reproduction(r,job.basis,proof,meta)
        const active=result.status==='reproduced'
        if(r.addition){
          // Keep the mutex until the writer has closed the original snapshot.
          save(job,{probe:result,actual:result.actual,phase:active?'proposing':'reproducing',current:null,editorRunId:null},result.status)
          return
        }
        save(job,{probe:result,active,phase:active?'preparing':result.status,
          reason:active?null:{code:result.status,message:result.reasons.join('，')},current:null,editorRunId:null},result.status)
      }
    })
  }

  async function repair(job){
    if(!job.scope.addition)await runTest(job,0,true)
    if(active!==job)return
    await guard(job)
    const {run:r,scope,basis,controller}=job
    const {signal}=controller
    const options={path:r.path,pid:basis.pid,version:basis.version,signal,guard:()=>guard(job)}
    function checkWriter(writer,phase){
      if(writer.id!==job.run.writerId||writer.parent!==job.run.newTaskId||writer.role!=='code'||
        !writer.writable||writer.fullAccess||writer.profile?.access!=='write'||job.run.phase!==phase)throw stale()
      signal.throwIfAborted()
    }
    const root=await dispatchRepair({
      runId:r.runId,id:r.id,branch:basis.branch,signal,scope,target:basis.target,actual:basis.actual,tests:r.tests,
      // Called inside the dispatch savepoint, alongside the new immutable
      // version and its one writer. No model runs before that commit.
      link(newTaskId,writerId){
        if(active!==job||job.run.newTaskId||(scope.addition?job.run.phase!=='approved':job.run.probe?.status!=='reproduced'))throw stale()
        const next={...job.run,phase:scope.addition?'designing_test':'proposing',newTaskId,writerId}
        store.save(next,'linked')
        job.run=next
        job.ids.add(newTaskId)
        job.ids.add(writerId)
      },
      guard:()=>guard(job),
      async addTest(writer,raw,record){
        checkWriter(writer,'designing_test')
        await guard(job)
        const code=caseDraft(scope,raw)
        const previous=await refreshRepair({...options,tests:r.tests,cases:job.casesBefore},qualityEditor)
        signal.throwIfAborted()
        const testPlan={path:basis.target.testPath,hash:basis.addition.hash}
        save(job,{phase:'writing_test',testPlan},'creating_test')
        const source=writeCase(scope,code)
        record(testPlan.path,code)
        save(job,{phase:'importing_test',testFiles:[source]},'test_written')
        await refreshRepair({...options,previous},qualityEditor)
        const mate=bindCase(scope)
        save(job,{testFiles:[source,mate]},'test_imported')
        await refreshRepair({...options,tests:r.tests,cases:job.cases},qualityEditor)
        await runTest(job,0,true)
        const {probe}=job.run
        if(probe?.status!=='reproduced')throw Error(probe?.reasons.join('，')||'未复现批准的断言，已保留新增测试。')
        return probe.actual
      },
      async apply(writer,raw,record){
        checkWriter(writer,'proposing')
        if(job.run.probe?.status!=='reproduced')throw stale()
        await guard(job)
        const plan=repairPatch(scope,raw)
        const codeLoadCount=await refreshRepair({...options,tests:r.tests,cases:job.cases},qualityEditor)
        signal.throwIfAborted()
        const {path,beforeHash,afterHash}=plan,change={path,beforeHash,afterHash}
        save(job,{phase:'writing',planned:change,codeLoadCount},'applying')
        applyRepair(scope,plan)
        record(plan)
        save(job,{phase:'summarizing',change},'written')
        return plan
      }
    })
    if(active!==job)return
    const {probe,testFiles=[]}=job.run
    if(probe&&probe.status!=='reproduced')return stop(probe.status,probe.status,probe.reasons.join('，')||'未复现，已保留新增测试。')
    if(root.id!==job.run.newTaskId||root.status!=='done'||!job.run.change)
      throw Error(root.dispatch.tasks.find(t=>t.role==='code')?.error||root.error||'程序任务未完成，请核对本次交付。')
    const current=readCurrent({path:r.path,id:root.id,version:0})
    const a=current.record.assessment,c=a.changes.find(item=>item.path===scope.script)
    if(current.latestId!==root.id||!a.implementationReady||!a.fingerprint||a.fingerprint===basis.fingerprint||
      a.changes.length!==(scope.addition?3:1)||c?.taskId!==job.run.writerId||c.type!=='modify'||
      testFiles.some(f=>!a.changes.some(t=>t.path===f.path&&t.type==='add'&&t.taskId===job.run.writerId&&t.after.hash===f.hash))||
      c.before.hash!==job.run.change.beforeHash||c.after.hash!==job.run.change.afterHash)
      throw Error('新版实施证据或保留项不完整，已停止并保留差异。')
    job.finalBasis={authority:current.authority,fingerprint:a.fingerprint}
    job.evidence=evidence(current.record)
    for(const id of current.ids)job.ids.add(id)
    save(job,{phase:'importing',reviewVersion:0,fingerprint:a.fingerprint},'summarized')
    await guard(job)
    await refreshRepair({...options,previous:job.run.codeLoadCount},qualityEditor)
  }

  async function execute(job){
    try{
      if(job.scope)await repair(job)
      while(active===job)await runTest(job,job.run.completed.length)
    }catch(e){
      if(active!==job)return
      if(storageError(e))return stop('blocked','storage_error','本地证据未能保存，请检查工作台存储并重新诊断。')
      const code=e.issue?.code||(['basis_changed','run_mismatch'].includes(e.code)?e.code:'verification_blocked')
      stop(e.issue?.kind==='unverified'?'unverified':'blocked',code,String(e.message||'编辑器验证未完成，请重新诊断。').slice(0,480))
    }
  }
  async function approve(p){
    if(p.confirmed!==true||typeof p.id!=='string'||typeof p.planId!=='string'||typeof p.revision!=='string'||
      Object.keys(p).some(k=>!['path','id','planId','revision','confirmed'].includes(k)))
      throw Error('请仅确认当前诊断中的补测范围或定向纠错范围')
    const previous=store.byPlan(p)
    if(previous)return snapshot(previous)
    const entry=previews.get(p.planId)
    if(!entry||entry.request.path!==p.path||entry.request.id!==p.id||entry.revision!==p.revision)throw stale()
    let fresh
    try{
      fresh=await describe(entry.request)
      // Git state can change while the editor enumerates PlayMode cases.
      // Re-read it outside the transaction, then check SQLite again inside.
      if(!fresh.basis||projectBaseline(await inspect(p.path,{offline:true}))!==fresh.basis.baseline)throw stale()
    }
    catch(e){
      checkPath(p)
      const existing=store.byPlan(p)
      if(existing)return snapshot(existing)
      throw e
    }
    checkPath(p)
    const {plan,basis,cases,scope,casesBefore}=fresh
    const job=store.transaction(()=>{
      const existing=store.byPlan(p)
      if(existing)return {existing}
      const approved=scope?.addition?plan.addTest:scope?plan.repair:plan.retest
      if(previews.get(p.planId)!==entry||!approved?.ready||plan.planId!==p.planId||plan.revision!==p.revision)throw stale()
      if(active||editor.busy())throw Error('已有 Unity 验证在运行，请等待结束后重新诊断')
      const now=readCurrent(entry.request)
      if(now.latestId!==p.id)throw stale()
      checkSource(now,basis,basis.evidence)
      if(scope)prepare(now.task,scope)
      const run={runId:randomUUID(),planId:p.planId,revision:p.revision,path:p.path,id:p.id,reviewVersion:basis.review,
        phase:'approved',active:true,tests:approved.tests,current:null,editorRunId:null,completed:[],
        ...(scope&&{kind:'repair',target:basis.target,script:scope.script,sourceVersion:basis.review,sourceRunId:basis.sourceRunId,actual:basis.actual}),
        ...(scope?.addition&&{addition:scope.addition}),
        seq:0,createdAt:Date.now(),mayBeRunning:false,reason:null}
      store.create(run,basis)
      return {run,basis,cases,casesBefore,scope,controller:scope&&new AbortController(),ids:now.ids,evidence:basis.evidence}
    })
    if(job.existing)return snapshot(job.existing)
    active=job
    resetPreviews()
    changed(p.path)
    void execute(job)
    return structuredClone(job.run)
  }
  function dispatch(action,p){
    checkPath(p)
    if(action==='correction.configure')return configure(p)
    if(action==='correction.preview')return preview(p)
    if(action==='correction.approve')return approve(p)
    if(typeof p.id!=='string'||typeof p.runId!=='string'||Object.keys(p).some(k=>!['path','id','runId'].includes(k)))
      throw Error('请指定项目、任务与补测或纠错轮次')
    const r=store.byId(p)
    if(!r)throw Error('当前任务没有这次补测或纠错记录')
    if(action==='correction.cancel'&&active?.run.runId===r.runId)
      return stop('cancelled','user_cancelled',r.kind==='repair'?'已停止纠错，保留已产生的差异和证据。':'已停止等待和后续补测。已启动的 Unity 测试可能仍在运行。')
    return snapshot(r)
  }
  return {dispatch,busy,repairing,locked,invalidate,settings:store.settings,latest:t=>snapshot(store.latest(t))}
}
