import React,{useEffect,useLayoutEffect,useState} from 'react'
import {Camera,ClipboardCheck,Download,FileCheck2,RefreshCw,X,TriangleAlert,Check} from 'lucide-react'
import {rpc} from './bridge'
import {download,fileBlob} from './sound'
import {ReviewMedia} from './review-media'
import {Editions} from './rework'
import {DraftStatus,openDraft,useDraft} from './drafts'
import {EditorVerification,EditorEvidence} from './editor-verification'

export const verdictNames={pending:'待验收',accepted:'验收通过',insufficient:'证据不足',changes:'需修改',stale:'需复验'}
const decisions={pass:'通过',fail:'未通过',insufficient:'证据不足'}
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
    {!!skipped&&<p className="warning">{skipped} 个文件未能跟踪，请人工核对。</p>}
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
  const busy=working||progress.clearing
  const [error,fail]=useState(''),[notice,report]=useState('')
  const [mediaRevision,refreshMedia]=useState(0)
  const [shortcut,consume]=useState(launch)
  const call=(name,payload={})=>rpc('acceptance.'+name,{id:task.id,path:task.path,version:record?.version,...payload})
  const conflict=!!draft&&!!record&&draft.version!==record.version
  const items=draft?.items||record?.items||[]
  const filled=record?.criteria.every((_,i)=>items[i]?.status&&items[i]?.evidence?.trim())
  const allPass=filled&&items.every(i=>i.status==='pass')
  const failedTests=record?.files.some(f=>f.summary&&!f.summary.passedAll)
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
  },[task.id,visible])
  // The long dispatch summary can leave the tab below the fold. Wait for
  // the form to have a height, without jumping on edits or poll refreshes.
  useLayoutEffect(()=>{
    if(visible&&(record||error))output.current?.scrollIntoView({block:'start'})
  },[visible,!!(record||error)])
  useEffect(()=>{if(record)observe(record.verdict)},[record?.verdict])
  async function run(action,payload={}){
    if(busy)return
    lock(true);fail('');report('')
    try{
      if(action==='report'){
        const {markdown}=await call('report')
        download(new Blob([markdown],{type:'text/markdown;charset=utf-8'}),'验收报告-'+task.id.slice(0,8)+'.md')
        return
      }
      const revision=draft?await editor.flush():undefined
      const input=typeof payload==='function'?await payload():payload
      const updated=await call(action,action==='review'?{...input,draftRevision:revision}:input)
      put(updated)
      if(action==='review'){
        await editor.reload()
        report('已记录 · '+verdictNames[updated.verdict])
      }else if(draft){
        const next=action==='select'||conflict?draft.items.map(item=>item?.status==='pass'?{...item,status:''}:item):draft.items
        edit({...draft,items:next,version:updated.version},{recheck:true})
      }
      if(action==='select')report((updated.selection?'已保存最终版本。':'已清除选定。')+(draft?'请复查当前验收草稿。':'仍需人工验收。'))
      if(action==='get'){
        refreshMedia(n=>n+1)
        if(draft)report('已核对最新记录，保留已填内容，请复查后提交。')
      }
      if(updated.verdict!=='stale')changed(updated.verdict)
    }catch(e){fail(e.message)}finally{lock(false)}
  }
  function useSuggestions(){
    const next=record.criteria.map((_,i)=>{
      const row=task.dispatch.tasks[i],old=items[i]
      if(!row||old?.status||old?.evidence)return old||{status:'',evidence:''}
      const check=record.delivery?.confirmed&&record.delivery.checks.find(c=>c.role===row.role)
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
  return <div className="wf-review wf-form">
    <div className="between wf-title">
      <strong className={'wf-state '+verdict}><ClipboardCheck/>{verdictNames[verdict]}</strong>
      <div className="row">
        <button className="link" disabled={busy} title="重新读取已保存的验收记录和最新引用" onClick={()=>run('get')}><RefreshCw/>重新核对</button>
        <button className="link" disabled={busy} onClick={()=>run('report')}><Download/>导出报告</button>
      </div>
    </div>
    {!!record.dispatchIssues?.length&&<div className="notice warning" role="alert"><TriangleAlert/><span>以下派发任务需处理，暂时无法确认通过。{record.dispatchIssues.join(' / ')}</span></div>}
    {record.stale.length>0&&<div role="alert" className="notice warning"><TriangleAlert/>任务依据已改变，需重新执行后复验 · {record.stale.join('，')}</div>}
    {visible&&(data&&task.dispatch?.phase==='complete'
      ?<Editions shortcut={shortcut} consume={consume} task={task} data={data} go={go} Sheet={Sheet} draft={draft} mediaRevision={mediaRevision}
        review={{record,busy,conflict,error,hasDraft:!!draft,save:keys=>run('select',{keys,confirmed:true})}}/>
      :<ReviewMedia task={task} key={mediaRevision}/>)}
    {data&&<ReviewMemory key={'memory-'+record.version} task={task} record={record} go={go}/>}
    <Facts task={task} Sheet={Sheet} record={record}/>
    {data&&task.path&&<EditorVerification key={task.id} task={task} record={record} share={share} unity={data.unity}
      disabled={busy||conflict||record.files.length>=5} refresh={()=>run('get')}/>}
    <div className="between wf-files-title">
      <strong>验收附件 · {record.files.length} / 5</strong>
      <div className="wf-actions">
        <label className="wf-upload"><Camera/>添加截图<input type="file" aria-label="添加截图" accept="image/png,image/jpeg" disabled={busy||conflict||record.files.length>=5} onChange={e=>attach(e,'image')}/></label>
        <label className="wf-upload"><FileCheck2/>导入测试 XML<input type="file" aria-label="导入测试 XML" accept=".xml" disabled={busy||conflict||record.files.length>=5} onChange={e=>attach(e,'nunit')}/></label>
      </div>
    </div>
    <small>截图过大时保存压缩预览。支持 170 KiB 内的 Unity Test Runner / NUnit 3 报告。更换附件后需重新验收。</small>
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
    <h3 className="wf-subtitle">逐项核对 <small>每项都要说明证据或缺失原因</small></h3>
    {conflict&&<p className="warning">验收记录已变更，请点击重新核对后复查草稿。</p>}
    <DraftStatus editor={editor} state={progress} disabled={busy}
      discard={async()=>{await editor.discard();fail('');report('')}}/>
    {task.dispatch?.phase==='complete'&&<div className="dp-suggestions">
      <small>主控建议只填入空白项，不会覆盖已填写的结论或证据。</small>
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
          {suggestion&&<p className="dp-note">主控建议 · {decisions[suggestion.decision]} · {suggestion.evidence}</p>}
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
            placeholder="填写实测结果、截图位置或需要补充的证据"/>
        </div>
      })}
    </fieldset>
    {notice&&<p role="status" className="notice"><Check/>{notice}</p>}
    {error&&<p role="alert" className="notice warning">{error}</p>}
    <div className="wf-actions wf-submit">
      {['stale','changes','insufficient'].includes(verdict)&&!task.local&&!task.parent&&
        <button className="link" onClick={()=>retry(record)}>{task.dispatch?'重新拆解':'带入新任务'}</button>}
      <button className="outline" disabled={!filled||allPass||busy||conflict} onClick={()=>run('review',{items,decision:'return'})}>记录退回</button>
      <button className="primary" disabled={!allPass||conflict||failedTests||!!record.automated.unpaired?.length||!!record.dispatchIssues?.length||!!record.stale.length||busy||(!draft&&verdict==='accepted')}
        onClick={()=>run('review',{items,decision:'accept'})}><Check/>确认验收</button>
    </div>
    {!!record.history.length&&<details className="wf-past"><summary>验收历史 · {record.history.length}</summary>
      {record.history.slice().reverse().map((h,i)=><div key={i}>
        <strong>{new Date(h.at).toLocaleString('zh-CN')} · {verdictNames[h.verdict]}</strong>
        {h.items.map((item,k)=><p key={k}>{k+1}. {decisions[item.status]} · {item.evidence}</p>)}
      </div>)}</details>}
  </div>
}
