import React,{useEffect,useLayoutEffect,useState} from 'react'
import {Camera,ClipboardCheck,Download,FileCheck2,RefreshCw,X,TriangleAlert,Check} from 'lucide-react'
import {rpc} from './bridge'
import {download,fileBlob} from './sound'
import {ReviewMedia} from './review-media'
import {Editions,GoalScope} from './rework'
import {DraftStatus,openDraft,useDraft} from './drafts'
import {EditorVerification,EditorEvidence,TestRuns} from './editor-verification'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {actionLabels} from './goal'
import {Correction,useRetest} from './correction'

export const verdictNames={pending:'待验收',skipped:'无需验收',accepted:'验收通过',insufficient:'证据不足',changes:'需修改',stale:'需复验'}
const decisions={pass:'通过',fail:'未通过',insufficient:'证据不足'}
const needsReason=status=>status==='fail'||status==='insufficient'
const evidenceHints={pass:'验收依据（选填）',fail:'请说明未通过的原因（必填）',insufficient:'请说明缺少哪些证据（必填）'}

export function OutcomeLine({task,verifying=task?.verifying}){
  if(verifying)return <small className="rv-outcome">质量检查中，暂不可选择</small>
  if(!task?.outcome)return null
  // Interrupted runs have no acceptance tab, but may already have changed files.
  if(task.assessment&&['failed','stopped'].includes(task.status))
    return <DevelopmentReview assessment={task.assessment}/>
  return <small className="rv-outcome" title={task.outcome}>{task.outcome}</small>
}

export function FileChanges({changes}){
  const [page,select]=useState(0)
  const size=25,count=changes.length,pages=Math.ceil(count/size)
  const start=Math.min(page,pages-1)*size
  const labels={...actionLabels,rename:'重命名'}
  const state=f=>!f?'未知':f.exists?f.hash||'存在':'不存在'
  if(!count)return null
  return <details>
    <summary>本轮实际变化 · {count} 项</summary>
    {pages>1&&<div className="rv-page">
      <button className="link" disabled={!start} onClick={()=>select(start/size-1)}>上一页文件</button>
      <small>{start+1}–{Math.min(start+size,count)} / {count}</small>
      <button className="link" disabled={start+size>=count} onClick={()=>select(start/size+1)}>下一页文件</button>
    </div>}
    <ol start={start+1}>{changes.slice(start,start+size).map((f,i)=><li key={i}>
      {f.role&&nameOf(f.role)+' · '}{labels[f.type]||f.type} · {f.from&&f.from+' → '}{f.path}
      <small>第 {f.round} 轮 · 任务 {f.taskId}{f.batchId!==f.taskId&&' · 批次 '+f.batchId}</small>
      {f.mate&&<small>配对 · {f.mate}</small>}
      <small>变更前 · {state(f.before)}</small><small>变更后 · {state(f.after)}</small>
    </li>)}</ol>
  </details>
}

function DevelopmentReview({assessment,children,go}){
  const {goal,outcome,gaps,next,changes,tests,fingerprint,eligible}=assessment
  const knowledgeOnly=tests?.status==='not-required'
  const awaiting=knowledgeOnly&&assessment.outputs?.some(o=>o.pending)&&!assessment.outputs.some(o=>o.blocked)
  return <section className="rv-assessment" aria-label="开发验收">
    <h3 className={eligible||awaiting?'':'warning'}>{outcome}</h3>
    <GoalScope goal={goal}/>
    {fingerprint&&<small>{knowledgeOnly?'交付指纹':'变更指纹'} · {fingerprint}</small>}
    {!!changes?.length&&<FileChanges changes={changes}/>}
    {assessment.outputs?.map(output=><div key={output.role}>
      {(!knowledgeOnly||assessment.outputs.length>1)&&<strong>{nameOf(output.role)} · {output.outcome}</strong>}
      <ul>{output.items.map(item=><li key={item.id}>
        {item.title} · {{pending:'待审核',approved:'已入库',stale:'需复验',rejected:'已驳回'}[item.status]}
        <small>条目 ID · {item.id}</small>
        {item.sources?.map(source=><small key={source}>{source}</small>)}
        {go&&item.status==='pending'&&<button className="link" onClick={()=>go('inbox',item.id)}>查看知识审核</button>}
      </li>)}</ul>
    </div>)}
    {tests&&!knowledgeOnly&&<TestRuns tests={tests}/>}
    {!!gaps?.length&&<div className="rv-gaps"><strong>缺口</strong>
      <ul>{gaps.map((gap,i)=><li key={i}>{gap}</li>)}</ul>
    </div>}
    {next&&<div><strong>下一步</strong>　{next}</div>}
    {children}
  </section>
}
const limit=170*1024
async function imageBytes(file,max=limit){
  if(!['image/jpeg','image/png'].includes(file.type)||file.size>20*1024*1024)throw Error('请选择 20 MB 内的 PNG 或 JPEG')
  const bitmap=await createImageBitmap(file)
  try{
    if(file.size<=max&&bitmap.width*bitmap.height<=16000000)return file
    // Large screenshots are stored as a preview so the local API retains the
    // existing 256 KiB request limit. The original on disk is never modified.
    const canvas=document.createElement('canvas')
    for(const width of [1600,1200,960,720,480]){
      const k=Math.min(1,width/Math.max(bitmap.width,bitmap.height))
      canvas.width=Math.max(1,Math.round(bitmap.width*k))
      canvas.height=Math.max(1,Math.round(bitmap.height*k))
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height)
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.84))
      if(blob&&blob.size<=max)return blob
    }
    throw Error('截图过大，请裁剪后重试')
  }finally{bitmap.close()}
}
async function base64(file,kind){
  const blob=kind==='image'?await imageBytes(file):file
  if(blob.size>limit)throw Error('测试 XML 超过 170 KiB，请选择精简报告')
  return new Promise((resolve,reject)=>{
    const reader=new FileReader()
    reader.onload=()=>resolve(reader.result.split(',')[1])
    reader.onerror=()=>reject(Error('无法读取本机文件'))
    reader.readAsDataURL(blob)
  })
}

// The selected image stays in browser memory until the user confirms sending.
export async function prepareVisual(file){
  const blob=await imageBytes(file,144*1024)
  return {mime:blob.type,base64:await base64(blob,'image')}
}

export function SourceLink({Sheet,task,path,entry,revision}){
  const [data,show]=useState(null)
  const verb=task?'核对':'预览'
  async function open(){
    show({loading:true})
    try{
      if(task){
        show(await rpc('acceptance.source',{path:task.path,id:task.id,entryId:entry.id}))
      }else{
        const refs=entry.sources?.length?(await rpc('context.preview',{path,sources:entry.sources,entryId:entry.id})).items:[]
        show({entry:{...entry,refs},revision})
      }
    }catch(e){show({error:e.message})}
  }
  return <>
    <button className="link wf-source" aria-label={verb+entry.title+'原文'} onClick={open}>{verb}原文</button>
    {data&&<Sheet title={entry.title+' · 知识原文'} onClose={()=>show(null)}>
      {data.loading&&<p>正在读取…</p>}
      {data.error&&<p role="alert" className="warning">{data.error}</p>}
      {data.entry&&<div className="kb-preview">
        <small>条目 ID {entry.id} · {task?'任务索引 v'+revision+' · ':''}当前索引 v{data.revision}</small>
        {data.changed&&<p className="notice warning">依据已变更。以下是当前内容，原任务需要复验。</p>}
        <h3>{data.entry.title}</h3>
        {data.entry.body&&<pre>{data.entry.body}</pre>}
        {data.entry.refs.map(r=><section key={r.source}>
          <h3>{r.source}</h3><small>所属条目 ID {r.entryId}</small><pre>{r.text}</pre>
        </section>)}
      </div>}
    </Sheet>}
  </>
}

function Thumb({task,file,label,Sheet}){
  const [url,set]=useState(''),[show,open]=useState(false),[error,fail]=useState('')
  useEffect(()=>{
    let active=true,src
    rpc('acceptance.file',{path:task.path,id:task.id,fileId:file.id}).then(data=>{
      if(active){src=URL.createObjectURL(fileBlob(data.base64,data.mime));set(src)}
    }).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false;if(src)URL.revokeObjectURL(src)}
  },[task.id,file.id])
  return <>
    <button onClick={()=>open(true)} disabled={!url} className="wf-thumb">
      {url&&<img alt="" src={url}/>} {error||label}
    </button>
    {show&&<Sheet title={label} onClose={()=>open(false)}><img className="wf-full" src={url} alt={label}/></Sheet>}
  </>
}
function Facts({record,task,Sheet}){
  const {commands,unity,sounds,skipped,unpaired}=record.automated
  return <div className="wf-facts">
    <strong>自动记录</strong>
    <div>交付文本 {record.automated.resultChars} 字
      {commands&&' · 本地命令 '+commands.total+' 次，未成功 '+commands.failed+' 次'}
      {unity&&' · Unity '+unity.version+'，最近查询到 '+(unity.errors??'未知')+' 个错误、'+(unity.warnings??'未知')+' 个警告'}
    </div>
    {sounds.map((f,i)=><div key={i}>WAV · {f.name} · {f.spec.durationMs} ms · 峰值 {f.peakDb} dBFS</div>)}
    {record.legacy&&<p>旧版任务没有完整的运行快照，请补充可核对的依据。</p>}
    {!!unpaired?.length&&<p className="warning">资源与 .meta 不成对，请修复后复验 · {unpaired.join('、')}</p>}
    {!!skipped&&<p className="warning">{record.assessment?'文件事件中有 '+skipped+' 项未跟踪，实际变化请查看上方磁盘核对结果。':
      skipped+' 个文件未能跟踪，请人工核对。'}</p>}
    {!!(record.knowledge.length||record.tracked.length)&&<details>
      <summary>版本依据 {record.revision!==undefined&&'· 索引 v'+record.revision} · {record.knowledge.length} 条知识 · {record.tracked.length} 个文件</summary>
      {record.knowledge.map(k=><div key={k.id}>{k.title} · {k.id} · {k.hash.slice(0,12)}
        {!record.criteria.some(c=>c.entryId===k.id)&&<SourceLink task={task} Sheet={Sheet} entry={k} revision={record.revision}/>}
        {k.sources.map(s=><small key={s}>{s}</small>)}</div>)}
      {record.tracked.map(f=><p key={f.path}>{f.path} · {f.hash.slice(0,12)}</p>)}
    </details>}
  </div>
}
import {ReviewMemory} from './memory'
export function ReviewPanel(props){
  const [editor,put]=useState(null),[error,fail]=useState(''),[tick,retry]=useState(0)
  useEffect(()=>{
    let active=true
    openDraft(props.task,'review').then(e=>{if(active)put(e)}).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[props.task.id,tick])
  if(!editor)return error?<p role="alert" className="warning">{error}
    <button className="link" onClick={()=>{fail('');retry(n=>n+1)}}>重试</button></p>:<p>正在读取验收草稿…</p>
  return <ReviewEditor {...props} editor={editor}/>
}

function ReviewEditor({launch,task,output,visible,observe,Sheet,changed,retry,editor,data,go}){
  const progress=useDraft(editor),draft=progress.value
  const edit=(value,options)=>editor.write(value,{basis:String(value.version),...options})
  const [record,put]=useState(null),[working,lock]=useState(false),[share,allowShare]=useState(false)
  const retest=useRetest(task,record?.correction,editor.flush,receiveRetest)
  const busy=working||progress.clearing||retest.busy
  const [error,fail]=useState(''),[notice,report]=useState('')
  const [mediaRevision,refreshMedia]=useState(0)
  const [shortcut,consume]=useState(launch)
  const call=(name,payload={})=>rpc('acceptance.'+name,{id:task.id,path:task.path,version:record?.version,...payload})
  const conflict=!!draft&&!!record&&draft.version!==record.version
  const items=draft?.items||record?.items||[]
  const filled=record?.criteria.every((_,i)=>{
    const item=items[i]
    return item?.status==='pass'||(needsReason(item?.status)&&item.evidence?.trim())
  })
  const allPass=filled&&items.every(i=>i.status==='pass')
  // The server includes retained failures, matching retests and linked members.
  // An individual attachment may belong to an older run.
  const blocked=record?.assessment&&!record.assessment.eligible
  const noTests=record?.assessment?.tests.status==='not-required'
  const failedTests=record?.assessment?record.assessment.tests?.status==='failed':
    record?.files.some(f=>f.summary&&!f.summary.passedAll)
  useEffect(()=>{
    if(!visible||busy)return
    let active=true
    // Recheck live references on each visit without discarding edits or
    // silently rebasing a draft over a decision in another window.
    call('get').then(r=>{
      if(!active)return
      put(prev=>prev&&prev.version>r.version?prev:r)
      fail('')
    }).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[task.id,visible,task.outcome,task.verdict])
  // The long dispatch summary can leave the tab below the fold. Wait for
  // the form to have a height, without jumping on edits or poll refreshes.
  useLayoutEffect(()=>{
    if(visible&&(record||error))output.current?.scrollIntoView({block:'start'})
  },[visible,!!(record||error)])
  useEffect(()=>{
    if(!visible&&task.assessment)observe(task.verdict)
    else if(record)observe(record.verdict)
  },[record?.verdict,visible,task.verdict])
  async function receiveRetest(run){
    // Fetch evidence only when it advances or the run ends. Preserve any
    // handwritten draft on its original basis until the user rechecks it.
    const latest=!run.active||run.reviewVersion>record.version?await call('get'):null
    put(prev=>{
      const old=prev.correction,next=latest?.correction||run
      if(old&&(old.runId===next.runId?old.seq>=next.seq:old.createdAt>next.createdAt))return prev
      return latest||{...prev,correction:run}
    })
    if(latest&&!latest.correction?.active)changed(latest.verdict)
  }
  async function run(action,payload={}){
    if(busy)return
    lock(true);fail('');report('')
    try{
      if(action==='report'){
        const {markdown}=await call('report')
        download(new Blob([markdown],{type:'text/markdown;charset=utf-8'}),'验收报告-'+task.id.slice(0,8)+'.md')
        return
      }
      // Rechecking may follow a completed editor job. A pending edit must
      // then be saved against the refreshed evidence, not the old version.
      const revision=draft&&action!=='get'?await editor.flush():undefined
      const input=typeof payload==='function'?await payload():payload
      const updated=await call(action,action==='review'?{...input,draftRevision:revision}:input)
      put(updated)
      if(action==='review'){
        await editor.reload()
        report('已记录 · '+verdictNames[updated.verdict])
      }else if(draft){
        const next=action==='select'||conflict?draft.items.map(item=>item?.status==='pass'?{...item,status:''}:item):draft.items
        edit({...draft,items:next,version:updated.version},{recheck:true})
        await editor.flush()
      }
      if(action==='select')report((updated.selection?'已保存最终版本。':'已清除选定。')+(draft?'请复查当前验收草稿。':'仍需人工验收。'))
      if(action==='get'){
        refreshMedia(n=>n+1)
        if(draft)report('已核对最新记录，保留已填内容，请复查后提交。')
      }
      if(updated.verdict!=='stale'||updated.assessment)changed(updated.verdict)
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  function useSuggestions(){
    const next=record.criteria.map((_,i)=>{
      const row=task.dispatch.tasks[i],old=items[i]
      if(!row||old?.status||old?.evidence)return old||{status:'',evidence:''}
      const check=record.delivery?.confirmed&&record.delivery.checks.find(c=>c.role===row.role)
      if(row.decision==='pass'&&blocked&&!record.assessment.onlyTestGaps)return {status:'insufficient',evidence:record.assessment.outcome}
      if(row.decision==='pass'&&check&&check.status!=='current')return {status:'insufficient',evidence:check.label+' · '+check.reason}
      return {status:row.decision,evidence:row.evidence}
    })
    edit({version:record.version,items:next})
    report('主控建议已带入空白项。请核对后再确认。')
  }
  function patch(i,fields){
    const next=record.criteria.map((_,j)=>({status:'',evidence:'',...items[j],...(i===j?fields:{})}))
    edit({version:record.version,items:next})
    report('')
  }
  function attach(e,kind){
    const file=e.target.files[0]
    e.target.value=''
    if(file)run('attach',async()=>({kind,share,base64:await base64(file,kind)}))
  }
  if(!record)return <div className="wf-review"><p>{error||'正在核对交付依据…'}</p>
    {error&&<button className="link" onClick={()=>run('get')}>重新加载</button>}</div>
  const verdict=record.verdict
  const attachmentLimit=task.goal?.kind==='implementation'?15:5
  const attachmentsDisabled=busy||conflict||record.files.length>=attachmentLimit
  return <div className="wf-review wf-form">
    <div className="between wf-title">
      <strong className={'wf-state '+verdict}><ClipboardCheck/>{record.assessment&&'人工验收 · '}{verdictNames[verdict]}</strong>
      <div className="row">
        <button className="link" disabled={busy} title="重新读取已保存的验收记录和最新引用" onClick={()=>run('get')}><RefreshCw/>重新核对</button>
        <button className="link" disabled={busy} onClick={()=>run('report')}><Download/>导出报告</button>
      </div>
    </div>
    {record.assessment&&<DevelopmentReview assessment={record.assessment} go={go}>
      {visible&&task.path&&task.status==='done'&&!noTests&&<Correction key={task.id} task={task} record={record} retest={retest} go={go}
        settingsRevision={data?.correctionSettings?.revision} disabled={busy||conflict}/>}
    </DevelopmentReview>}
    {!!record.dispatchIssues?.length&&<div className="notice warning" role="alert"><TriangleAlert/><span>以下派发任务需处理，暂时无法确认通过。{record.dispatchIssues.join(' / ')}</span></div>}
    {record.stale.length>0&&<div role="alert" className="notice warning"><TriangleAlert/>任务依据已改变，需重新执行后复验 · {record.stale.join('，')}</div>}
    {visible&&(data&&task.dispatch?.phase==='complete'
      ?<Editions shortcut={shortcut} consume={consume} task={task} data={data} go={go} Sheet={Sheet} draft={draft} mediaRevision={mediaRevision}
        review={{record,busy,conflict,error,hasDraft:!!draft,save:keys=>run('select',{keys,confirmed:true})}}/>
      :<ReviewMedia task={task} key={mediaRevision}/>)}
    {data&&<ReviewMemory key={'memory-'+record.version} task={task} record={record} go={go}/>}
    <Facts task={task} Sheet={Sheet} record={record}/>
    {data&&task.path&&!noTests&&<EditorVerification key={task.id} task={task} record={record} share={share} unity={data.unity}
      disabled={attachmentsDisabled} flushDraft={editor.flush} refresh={()=>run('get')}/>}
    <div className="between wf-files-title">
      <strong>验收附件 · {record.files.length} / {attachmentLimit}</strong>
      <div className="wf-actions">
        <label className="wf-upload"><Camera/>添加截图<input type="file" aria-label="添加截图" accept="image/png,image/jpeg" disabled={attachmentsDisabled} onChange={e=>attach(e,'image')}/></label>
        {!noTests&&<label className="wf-upload"><FileCheck2/>导入测试 XML<input type="file" aria-label="导入测试 XML" accept=".xml" disabled={attachmentsDisabled} onChange={e=>attach(e,'nunit')}/></label>}
      </div>
    </div>
    <small>截图过大时保存压缩预览。{!noTests&&'支持 170 KiB 内的 Unity Test Runner / NUnit 3 报告。'}更换附件后需重新验收。</small>
    {task.goal?.kind==='implementation'&&!noTests&&<small className="rv-reference">手动导入的 XML 仅供参考。请通过上方「Unity 编辑器验证」补齐必测项。移除附件会保留测试记录。</small>}
    {(task.dispatched||task.dispatch?.approvedAt)&&<label className="dp-share">
      <input type="checkbox" aria-label="共享新附件" checked={share} disabled={busy} onChange={e=>allowShare(e.target.checked)}/>
      允许主控和直接依赖本任务的 Agent 在后续汇总或执行时读取新添加的附件
    </label>}
    {record.files.map((file,i)=><div className="wf-file" key={file.id}>
      {file.kind==='image'?<Thumb task={task} file={file} label={file.supplied?'审图输入':'截图 '+(i+1)} Sheet={Sheet}/>:
        <strong className={file.summary.passedAll?'good':'bad'}>NUnit 通过 {file.summary.passed} / {file.summary.total} · 失败 {file.summary.failed}</strong>}
      <small>{Math.ceil(file.bytes/1024)} KiB · {file.sha256.slice(0,10)}{file.shared&&' · 已允许共享'}</small>
      {file.supplied?<small>已随任务发送</small>:<button className="icon" title="移除附件" disabled={busy||conflict} onClick={()=>run('detach',{fileId:file.id})}><X/></button>}
      <EditorEvidence task={task} file={file}/>
    </div>)}
    {failedTests&&<p className="warning">存在未全部通过的测试，暂不能验收通过。</p>}
    <h3 className="wf-subtitle">逐项核对 <small>通过时依据选填，未通过或证据不足时须填写原因</small></h3>
    {conflict&&!retest.busy&&<p className="warning">验收记录已变更，请点击重新核对后复查草稿。</p>}
    <DraftStatus editor={editor} state={progress} disabled={busy}
      discard={async()=>{await editor.discard();fail('');report('')}}/>
    {task.dispatch?.phase==='complete'&&<div className="dp-suggestions">
      <small>主控建议只填入空白项。{record.assessment?.onlyTestGaps?'保留成员建议，整组验收仍需补齐实测报告。':
        blocked?'开发验收仍有缺口，通过建议会标为证据不足。':'不会覆盖已填写的结论或证据。'}</small>
      <button className="link" disabled={busy||conflict} onClick={useSuggestions}>带入主控建议</button>
    </div>}
    <fieldset disabled={busy||conflict}>
      {record.criteria.map((c,i)=>{
        const num='第 '+(i+1)+' 项', value=items[i]||{}
        const suggestion=task.dispatch?.tasks[i],delivery=record.deliveries?.[i]
        const entry=c.entryId&&record.knowledge.find(e=>e.id===c.entryId)
        return <div className="wf-criterion" key={i}>
          <div className="between"><strong>{i+1}. {c.label} {c.entryId&&<small>{c.entryId}</small>}</strong>
            <select className="wf-select" aria-label={num+'结论'} value={value.status||''} onChange={e=>patch(i,{status:e.target.value})}>
              <option value="">选择结论</option>
              {Object.entries(decisions).map(([key,label])=><option value={key} key={key}>{label}</option>)}
            </select></div>
          {suggestion&&<p className="dp-note">{record.assessment&&'运行结束时的'}主控建议 · {decisions[suggestion.decision]} · {suggestion.evidence}</p>}
          {delivery&&<div className="dp-evidence">
            {delivery.commands&&<small>本地命令 {delivery.commands.total} 次 · 失败或无成功退出码 {delivery.commands.failed} 次</small>}
            {!!delivery.sounds&&<small>音效 {delivery.sounds} 个</small>}
            {!!delivery.skipped&&<small>未跟踪文件 {delivery.skipped} 个</small>}
            {!!delivery.files.length&&<details><summary>核对文件 · {delivery.files.length} 个</summary>
              {delivery.files.map(path=><div key={path}>{path}</div>)}</details>}
          </div>}
          {entry&&<div className="wf-owner">
            <small>索引 v{record.revision} · {entry.sources.join(' · ')||'条目正文'}</small>
            {record.staleEntries?.includes(entry.id)&&<strong className="warning">本项需复验</strong>}
            <SourceLink task={task} Sheet={Sheet} entry={entry} revision={record.revision}/>
          </div>}
          <textarea aria-label={num+'证据'} maxLength={800} rows={2} value={value.evidence||''} onChange={e=>patch(i,{evidence:e.target.value})}
            required={needsReason(value.status)} placeholder={evidenceHints[value.status]||'填写验收依据或原因'}/>
        </div>
      })}
    </fieldset>
    {notice&&<p role="status" className="notice"><Check/>{notice}</p>}
    {error&&<p role="alert" className="notice warning">{error}</p>}
    <div className="wf-actions wf-submit">
      {(blocked||['stale','changes','insufficient'].includes(verdict))&&!task.local&&!task.parent&&
        <button className="link" onClick={()=>retry(record)}>{task.dispatch?'重新拆解':'带入新任务'}</button>}
      <button className="outline" disabled={!filled||allPass||busy||conflict} onClick={()=>run('review',{items,decision:'return'})}>记录退回</button>
      <button className="primary" disabled={!allPass||blocked||conflict||failedTests||!!record.automated.unpaired?.length||!!record.dispatchIssues?.length||!!record.stale.length||busy||(!draft&&verdict==='accepted')}
        onClick={()=>run('review',{items,decision:'accept'})}><Check/>确认验收</button>
    </div>
    {!!record.history.length&&<details className="wf-past"><summary>验收历史 · {record.history.length}</summary>
      {record.history.slice().reverse().map((h,i)=><div key={i}>
        <strong>{new Date(h.at).toLocaleString('zh-CN')} · {verdictNames[h.verdict]}</strong>
        {h.fingerprint&&<p>当时的变更指纹 · {h.fingerprint}</p>}
        {h.tests?.map((run,j)=><p key={j}>运行编号 {run.runId} · 来源任务 {run.taskId} · {run.sha256}</p>)}
        {h.items.map((item,k)=><p key={k}>{k+1}. {decisions[item.status]}{item.evidence&&' · '+item.evidence}</p>)}
      </div>)}</details>}
  </div>
}
