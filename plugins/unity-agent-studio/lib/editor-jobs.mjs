import {randomUUID} from 'node:crypto'
import {verifyEditor,checkEditorInput} from './editor-verification.mjs'
import {parseAttachment,trackFiles} from './evidence.mjs'
import {assessCorrectionProof,checkCaseTarget} from './quality-proof.mjs'

function testFileHash(path,target){
  const {tracked,skipped}=trackFiles(path,[target.testPath])
  if(skipped||!tracked[0]||tracked[0].hash==='deleted')throw Error('无法核对目标测试文件，请检查路径、大小和链接')
  return tracked[0].hash
}

// The Editor outlives a browser job, its task history and even this service.
// Persist only the in-flight operation, never the task, payload or authority.
function pendingTests(db){
  if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='editor_pending'").get()){
    db.exec('BEGIN IMMEDIATE')
    try{
      db.exec('CREATE TABLE editor_pending(project TEXT PRIMARY KEY, token TEXT NOT NULL, pid INTEGER, previousId TEXT, runId TEXT)')
      // Once only. Re-importing an old cancelled receipt on every startup
      // would resurrect a test already cleared by a later manual operation.
      if(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='correction_runs'").get())
        db.exec(`INSERT INTO editor_pending(project,token,pid,runId)
          SELECT r.project,lower(hex(randomblob(16))),json_extract(p.basis,'$.pid'),json_extract(r.body,'$.editorRunId')
          FROM correction_runs r LEFT JOIN correction_plans p ON p.planId=r.planId
          WHERE r.rowid IN (SELECT max(rowid) FROM correction_runs GROUP BY project)
            AND json_extract(r.body,'$.mayBeRunning')=1`)
      db.exec('COMMIT')
    }catch(e){db.exec('ROLLBACK');throw e}
  }
  const read=db.prepare('SELECT token,pid,previousId,runId FROM editor_pending WHERE project=?')
  const start=db.prepare('INSERT OR REPLACE INTO editor_pending VALUES (?,?,?,?,NULL)')
  const identify=db.prepare('UPDATE editor_pending SET runId=? WHERE project=? AND token=?')
  const clear=db.prepare('DELETE FROM editor_pending WHERE project=? AND token=? AND runId IS ?')
  return {
    get:path=>read.get(path),
    begin:(path,token,{pid,previousId})=>start.run(path,token,pid,previousId??null),
    started:(path,token,id)=>db.isOpen&&identify.run(id,path,token),
    completed:(path,token,id)=>db.isOpen&&clear.run(path,token,id)
  }
}

// Keep long Unity tests outside the browser RPC lifetime. A switch away
// invalidates a pending result, even if the user switches back immediately.
export function editorJobs({db,verify=verifyEditor,get,attach,checkPath}){
  const pending=db&&pendingTests(db)
  const jobs=new Map()
  let active
  function invalidate(){
    if(active)active.controller.abort()
  }
  // Read the two reviews from this project. The old implementation can be
  // stale now, so use its last server-stamped run, never a client-supplied hash.
  function correction(p){
    const {target,beforeId,path}=p
    if(Object.keys(p).some(k=>!['id','path','beforeId','target'].includes(k))||
      beforeId!==undefined&&(typeof beforeId!=='string'||!beforeId||beforeId===p.id))
      throw Error('请指定原版任务与复测任务')
    checkCaseTarget(target,target?.mode,target?.filter)
    function snapshot(id,historical){
      const review=get({id,path}).assessment
      const files=review?.tests?.runs||[]
      const latest=files.findLast(f=>f.editor?.mode===target.mode&&f.editor.filter===target.filter)
      const fingerprint=historical?latest?.editor.fingerprint:review?.fingerprint
      const taskIds=[...new Set(files.map(f=>f.taskId))]
      return {project:path,taskIds,fingerprint,files,changed:!!review?.changes?.length,required:review?.goal?.tests||[]}
    }
    const current=snapshot(p.id,false)
    if(current.files.some(f=>f.editor?.caseResult?.testPath===target.testPath)){
      try{current.testHash=testFileHash(path,target)}catch{current.testHash=''}
    }
    const before=beforeId?snapshot(beforeId,true):current
    return assessCorrectionProof({target,before,after:beforeId?current:undefined,required:[...before.required,...current.required]})
  }
  function dispatch(action,p,retest){
    checkPath(p)
    if(!p.path)throw Error('请先连接 Unity 项目')
    if(action==='editor.correction')return correction(p)
    if(action!=='editor.verify'){
      const job=jobs.get(p.jobId)
      if(!job||job.id!==p.id||job.path!==p.path)throw Error('验证记录不存在或已过期，请刷新验收')
      if(action==='editor.cancel'&&job.status==='running')job.controller.abort()
      return {status:job.status,error:job.error,proof:job.proof}
    }
    if(active)throw Error('正在验证另一项任务，请稍候')
    if(p.confirmed!==true||Object.keys(p).some(k=>!['id','path','mode','filter','version','confirmed','share','target'].includes(k))||
      (p.share!=null&&typeof p.share!=='boolean'))throw Error('请在验收页确认验证操作')
    checkEditorInput(p.mode,p.filter)
    const record=get(p)
    if(record.version!==p.version)throw Error('验收记录版本已变化，请重新核对')
    if(!retest?.probe&&record.files.length>=(record.assessment?15:5))throw Error('验收附件已满，请先移除不需要的附件')
    const fingerprint=record.assessment?.fingerprint,started=Date.now()
    let target,testHash
    if(p.target!==undefined){
      checkCaseTarget(p.target,p.mode,p.filter??'')
      if(!fingerprint)throw Error('核对目标用例需要可追溯的开发任务版本')
      target={...p.target}
      testHash=testFileHash(p.path,target)
    }
    const jobId=randomUUID(),controller=new AbortController()
    const job=active={id:p.id,path:p.path,mode:p.mode,filter:p.filter||'',jobId,status:'running',controller,internal:!!retest}
    if(!retest){
      if(jobs.size>=16)jobs.delete(jobs.keys().next().value)
      jobs.set(jobId,job)
    }
    const completion=(async()=>{
      try{
        const previous=pending?.get(p.path)
        const res=await verify({path:p.path,mode:p.mode,filter:p.filter,target,signal:controller.signal,
          discover:!!fingerprint&&!target&&!retest?.binding.strict,
          requireIdle:previous,binding:retest?.binding,
          onIdle:previous&&(()=>pending.completed(p.path,previous.token,previous.runId)),
          async beforeRun(info){
            if(retest)await retest.beforeRun()
            controller.signal.throwIfAborted()
            pending?.begin(p.path,jobId,info)
          },
          onStarted(id){
            pending?.started(p.path,jobId,id)
            controller.signal.throwIfAborted()
            retest?.started(id)
          },
          onCompleted(id){
            pending?.completed(p.path,jobId,id)
            controller.signal.throwIfAborted()
            retest?.completed(id)
          }})
        controller.signal.throwIfAborted()
        if(retest)await retest.guard()
        controller.signal.throwIfAborted()
        checkPath(p)
        const proof=res.proof,filter=job.filter.trim()
        if(proof.mode!==job.mode||proof.filter!=null&&proof.filter!==filter||proof.simulated||
          proof.source&&proof.source!=='unity'||!Number.isSafeInteger(proof.at)||proof.at<started||proof.at>Date.now())
          throw Error('编辑器结果与本次操作、筛选或时间不一致，请重新验证')
        const testing=job.mode==='editmode'||job.mode==='playmode'
        if(res.attachment.kind!==(testing?'nunit':'image'))throw Error('编辑器返回的证据类型不符')
        if(testing){
          const {summary}=parseAttachment(res.attachment).meta
          if(!proof.runId||proof.passed!=null&&proof.passed!==summary.passedAll)
            throw Error('缺少测试运行编号或 XML 与编辑器结果不一致')
          // Only the confirmed editor operation can attest the version. Never
          // stamp a file using the version observed at upload time alone.
          if(fingerprint!==get(p).assessment?.fingerprint)
            throw Error('测试期间目标文件或交付版本已变化，请重新验证')
          if(target&&testHash!==testFileHash(job.path,target))
            throw Error('测试期间目标测试文件已变化，请重新验证')
        }
        const bound={...proof,source:'unity',project:job.path,taskId:job.id,filter,...(testing&&{fingerprint}),...(target&&{testHash})}
        if(!target&&bound.candidate){
          try{
            checkCaseTarget(bound.candidate,job.mode,filter)
            bound.testHash=testFileHash(job.path,bound.candidate)
          }catch{delete bound.candidate}
        }
        if(retest){
          if(!testing||bound.version!==retest.binding.version)throw Error('Unity 版本或测试模式已变化')
          bound.correctionId=retest.runId
          return retest.publish(bound,()=>attach(p,res.attachment,bound),retest.probe?parseAttachment(res.attachment).meta:undefined)
        }
        attach(p,res.attachment,bound)
        job.proof=bound
        job.status='done'
      }catch(e){
        if(retest)throw e
        job.status=controller.signal.aborted?'cancelled':'failed'
        job.error=controller.signal.aborted?'已停止等待，未添加证据。编辑器内测试可能仍在执行。':
          e.name==='TimeoutError'?'Unity 验证超时，请检查编辑器状态。':String(e.message||'验证失败').slice(0,480)
      }finally{active=null}
    })()
    if(retest)return completion
    return {jobId,status:job.status}
  }
  function currentId(path){
    return active&&!active.internal&&active.path===path&&!active.controller.signal.aborted?active.id:null
  }
  function current(t){
    if(t.id&&currentId(t.path)===t.id)
      return {jobId:active.jobId,mode:active.mode,filter:active.filter}
  }
  // Only the server's authorized queue can supply these hooks. An internal
  // step is never exposed as a separately cancellable manual editor job.
  const retest=(p,hooks)=>dispatch('editor.verify',{...p,confirmed:true,share:false},hooks)
  return {current,currentId,invalidate,dispatch,retest,pending:pending?.get,busy:()=>!!active}
}
