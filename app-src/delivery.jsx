import React,{useState,useEffect} from 'react'
import {ArrowRight,Check,CheckCheck,ChevronRight,FileCheck2,Link2,ShieldCheck,TriangleAlert} from 'lucide-react'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'
import {referenceLabel} from '../plugins/unity-agent-studio/lib/references.mjs'
import {rpc} from './bridge'
import {SavedClip,stopSounds} from './sound'

const labels={art:'美术',audio:'音效',code:'程序'}
const tag=p=>'第 '+p.edition+' 版'+(p.kind==='wav'?' · '+(p.refined?'精修版':String.fromCharCode(65+p.clipIndex)):'')
const show=d=>d&&(d.options.length||d.warnings.length)
const proposal=d=>d.suggestions.length?'查看关联返工建议':d.historical.length?'查看组合汇总清单':''
const badge=(status,text)=><span className={'dl-badge '+status}>{text}</span>

export function DeliverySummary({record,open,linked}){
  const d=record.delivery
  if(!show(d))return null
  const count=record.selection?.picks.length
  const needed=Object.keys(labels).filter(role=>d.options.some(p=>p.role===role)).length
  const audio=d.picks.find(p=>p.role==='audio')
  return <section className="dl-summary" aria-label="最终版本与关联检查">
    <div className="dl-line">
      <strong><FileCheck2/>最终版本</strong>
      <small>{d.failed.length?'选定文件需复查':count?'已选 '+count+' / '+needed+' 项':'未选定'}{audio&&' · '+(count?'':'候选 ')+audio.name}</small>
      <button type="button" className="link" onClick={open}>{count?'核对最终版本':'选定最终版本'}<ChevronRight/></button>
    </div>
    <div className="dl-line dl-status">
      {!count&&!!d.checks.length&&<small>预检</small>}
      {d.checks.map(c=><span key={c.role}>{badge(c.status,nameOf(c.role)+' · '+c.label)}</span>)}
      {badge(d.unity.status,d.unity.label)}
      {d.confirmed&&proposal(d)&&<button type="button" className="link" onClick={linked}>{proposal(d)}<ArrowRight/></button>}
    </div>
  </section>
}

function CheckRow({item}){
  const refs=item.findings.filter(f=>f.match==='other'||f.match==='ambiguous')
  const history=item.findings.filter(f=>f.match==='historical')
  const extra=item.findings.filter(f=>f.match==='selected')
  const location=(f,i)=><div className="dl-finding" key={i}>
    <span>{f.where} 第 {f.line} 行</span>
    <code>{f.name}</code><span>{referenceLabel(f)}</span>
  </div>
  return <div className="dl-check">
    <div className="dl-line">
      <strong>{nameOf(item.role)}{item.role==='test'?'证据':item.role==='lead'?'附件':'接入'}</strong>
      {badge(item.status,item.label)}
      <small>{item.reason}</small>
    </div>
    {!!refs.length&&<div className="dl-other">{refs.map(location)}</div>}
    {!!extra.length&&<details>
      <summary>查看匹配的引用 · {extra.length}</summary>
      {extra.map(location)}
    </details>}
    {!!history.length&&<details className="dl-history">
      <summary>历史对照 · {history.length}<span>不计入实际引用</span></summary>
      {history.map(location)}
    </details>}
  </div>
}

export function FinalVersions({task,history,record,busy,conflict,error,hasDraft,save,go,linked}){
  const initial=record.delivery
  const [selected,pick]=useState(()=>initial.picks.map(p=>p.key))
  const [check,put]=useState(initial),[failure,fail]=useState('')
  const [audio,listen]=useState(false),[changed,touch]=useState(false)
  const old=task.id!==history.latestId
  const ready=!!check&&!busy&&!conflict&&!failure
  const hasSaved=!!record.selection
  const update=(role,key)=>{
    stopSounds()
    if(role==='audio')listen(false)
    touch(true)
    put(null);fail('')
    pick(initial.options.filter(p=>p.role===role?p.key===key:selected.includes(p.key)).map(p=>p.key))
  }
  useEffect(()=>{
    if(!changed)return
    let active=true
    rpc('acceptance.check',{id:task.id,path:task.path,version:record.version,keys:selected})
      .then(d=>{if(active)put(d)}).catch(e=>{if(active)fail(e.message)})
    return ()=>{active=false}
  },[selected,changed,record.version,task.id,task.path])
  const unchanged=check?.confirmed
  const disabled=!ready||old||unchanged||!selected.length&&!hasSaved
  const pending=check?.suggestions||[]
  const inherited=record.selection?.from
  return <section className="dl-panel" aria-label="最终版本选定">
    <div className="dl-head">
      <strong>{unchanged?(inherited?'已沿用原选定项':'已选定最终版本'):'选择本次使用的文件'}</strong>
      <small>{old?'历史交付仅供查看。':'每个角色可选一份主要交付，保存后仍需人工验收。'}</small>
    </div>
    <div className="dl-picks">
      {Object.entries(labels).map(([role,title])=>{
        const list=initial.options.filter(p=>p.role===role)
        if(!list.length)return null
        const p=list.find(x=>selected.includes(x.key))
        return <div key={role} className="dl-pick">
          <strong>{title}</strong>
          <select className="wf-select" aria-label={'最终'+title} value={p?.key||''}
            disabled={old||busy} onChange={e=>update(role,e.target.value)}>
            <option value="">暂不选定</option>
            {list.map(item=><option key={item.key} value={item.key}>{tag(item)} · {item.path||item.name} · {item.sha256.slice(0,8)}</option>)}
          </select>
          {p?.kind==='wav'&&<button type="button" className="link" onClick={()=>{stopSounds();listen(!audio)}}>{audio?'收起试听':'试听所选'}</button>}
          {p&&<details className="dl-origin">
            <summary title={p.sha256}><Check/>已核对文件 · {p.sha256.slice(0,12)}</summary>
            <div>来源任务 {p.taskId} · {p.source}</div>
            <code>SHA-256 {p.sha256}</code>
          </details>}
          {audio&&p?.kind==='wav'&&<div className="dl-player"><SavedClip key={p.key} t={{id:p.taskId,path:task.path}} index={p.clipIndex} expected={p.sha256}/></div>}
        </div>
      })}
    </div>
    {!!check?.historical.length&&<p className="dl-advice">{check.historical.map(nameOf).join('、')}选自历史交付。原汇总保持不变，可在选定后审核新的组合清单。</p>}
    {!!check?.warnings.length&&<div className="notice warning"><TriangleAlert/>{check.warnings.join(' / ')}</div>}
    <div className="dl-line"><strong><Link2/>交付关联检查</strong>
      {check&&<small>{unchanged?'基于已选定文件':'保存前预检'} · 仅核对引用和内容指纹</small>}
    </div>
    <div aria-live="polite" className="dl-checks">
      {check?<>{check.checks.map(c=><CheckRow key={c.role} item={c}/>)}
        {!check.checks.length&&<small>{selected.length?'没有可自动对照的接入或测试记录，请人工核对。':'选择文件后可预检关联交付。'}</small>}
        <div className="dl-line dl-unity">{badge(check.unity.status,check.unity.label)}<small>{check.unity.reason}</small></div>
      </>:!failure&&<p>正在核对引用…</p>}
    </div>
    {pending.length>0&&<div className="dl-advice"><ShieldCheck/>
      <span>建议{pending.map(p=>nameOf(p.role)+(p.action==='retest'?'复验':'修改')).join('、')}。审核清单后才会派发。</span>
    </div>}
    {!old&&ready&&!unchanged&&hasDraft&&<p className="warning">确认后将保留草稿文字，已勾选的通过项需要重新核对。</p>}
    {!old&&ready&&!unchanged&&(record.verdict!=='pending'||record.items.length>0)&&
      <p className="notice warning">更换选定文件会恢复待验收，保留历史结论，旧结论不再用于项目记忆。</p>}
    {(failure||error||conflict)&&<p role="alert" className="warning">{failure||error||'验收记录已变化，请关闭后重新核对。'}</p>}
    <div className="dl-line dl-footer">
      <small>{old?'仅查看此版及此前交付':unchanged?'已保存 · 尚未派发新任务':hasSaved&&!selected.length?'将清除本次选定，原件保留':'仅保存到本条验收记录，保留全部原件'}</small>
      {old?<button className="primary" onClick={()=>go('lead',history.latestId)}>前往最新版</button>:
        unchanged&&proposal(check)?<button className="primary" disabled={!ready} onClick={linked}>{proposal(check)}<ArrowRight/></button>:
        <button className="primary" disabled={disabled} onClick={()=>save(selected)}><CheckCheck/>{unchanged?'已选定':!selected.length&&hasSaved?'确认清除选定':'确认选定'}</button>}
    </div>
  </section>
}
