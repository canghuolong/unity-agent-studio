import {randomUUID} from 'node:crypto'
import {verifyEditor,checkEditorInput} from './editor-verification.mjs'

// Keep long Unity tests outside the browser RPC lifetime. A switch away
// invalidates a pending result, even if the user switches back immediately.
export function editorJobs({verify=verifyEditor,get,attach,checkPath}){
  const jobs=new Map()
  let active
  function invalidate(){
    if(active)active.controller.abort()
  }
  function dispatch(action,p){
    checkPath(p)
    if(!p.path)throw Error('请先连接 Unity 项目')
    if(action!=='editor.verify'){
      const job=jobs.get(p.jobId)
      if(!job||job.id!==p.id||job.path!==p.path)throw Error('验证记录不存在或已过期，请刷新验收')
      if(action==='editor.cancel'&&job.status==='running')job.controller.abort()
      return {status:job.status,error:job.error,proof:job.proof}
    }
    if(active)throw Error('正在验证另一项任务，请稍候')
    if(p.confirmed!==true||Object.keys(p).some(k=>!['id','path','mode','filter','version','confirmed','share'].includes(k))||
      (p.share!=null&&typeof p.share!=='boolean'))throw Error('请在验收页确认验证操作')
    checkEditorInput(p.mode,p.filter)
    const record=get(p)
    if(record.version!==p.version)throw Error('验收记录版本已变化，请重新核对')
    if(record.files.length>=5)throw Error('验收附件已满，请先移除不需要的附件')
    const jobId=randomUUID(),controller=new AbortController()
    const job=active={id:p.id,path:p.path,mode:p.mode,filter:p.filter||'',jobId,status:'running',controller}
    if(jobs.size>=16)jobs.delete(jobs.keys().next().value)
    jobs.set(jobId,job)
    void (async()=>{
      try{
        const res=await verify({path:p.path,mode:p.mode,filter:p.filter,signal:controller.signal})
        controller.signal.throwIfAborted()
        checkPath(p)
        attach(p,res.attachment,res.proof)
        job.status='done'
        job.proof=res.proof
      }catch(e){
        job.status=controller.signal.aborted?'cancelled':'failed'
        job.error=controller.signal.aborted?'已停止等待，未添加证据。编辑器内测试可能仍在执行。':
          e.name==='TimeoutError'?'Unity 验证超时，请检查编辑器状态。':String(e.message||'验证失败').slice(0,480)
      }finally{active=null}
    })()
    return {jobId,status:job.status}
  }
  function current(t){
    if(active?.path===t.path&&active.id===t.id&&!active.controller.signal.aborted)
      return {jobId:active.jobId,mode:active.mode,filter:active.filter}
  }
  return {current,invalidate,dispatch,busy:()=>!!active}
}
