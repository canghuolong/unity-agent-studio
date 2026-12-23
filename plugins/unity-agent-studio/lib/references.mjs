import {nameOf} from './dispatch.mjs'
import {referenceLines,referenceContext} from './reference-context.mjs'

export function referenceLabel(f){
  if(f.resolvedByHash)return '同名 · 指纹已核对'
  const label=f.match==='historical'?(f.context==='source'?'来源原件':'历史对照')
    :{selected:'选定版本',other:'其他版本',ambiguous:'同名待核对'}[f.match]
  return label+(f.byHash?' · SHA-256':'')
}

const canonical=s=>s.normalize('NFC').toLowerCase()
const statuses={current:'已核对当前版本',old:'沿用旧证据',mixed:'多版本引用',unknown:'待人工核对'}
const item=(role,name)=>nameOf(role)+' · '+name

// Sample locations independently of the assessment. Reserve an example of
// each kind of evidence so that a long list cannot hide a conflicting binding.
const category=f=>f.match+':'+(f.context||(f.where.endsWith(' · Tooltip')?'binding':f.byHash?'hash':'name'))
function sample(bucket,f){
  if(bucket.some(x=>x.where===f.where&&x.name===f.name&&x.match===f.match&&x.byHash===f.byHash&&x.context===f.context))return
  if(bucket.length>=12){
    const kinds=bucket.map(category)
    if(kinds.includes(category(f)))return
    const duplicate=kinds.findLastIndex((kind,i)=>kinds.indexOf(kind)!==i)
    if(duplicate<0)return
    bucket.splice(duplicate,1)
  }
  bucket.push(f)
  return true
}

// Restrict comparisons to real siblings in this approved series. A substring,
// an unrelated .wav, or a word such as "passed" never establishes provenance.
function scan(texts,candidates,pick){
  const names=new Map(),hashes=new Map()
  for(const p of candidates){
    const key=canonical(p.name)
    if(/\.[a-z0-9]+$/i.test(key))names.set(key,[...(names.get(key)||[]),p])
    hashes.set(p.sha256,p)
  }
  const actual=[],history=[]
  let old=false,current=false,exact=false,ambiguous=false,oldBinding=false,currentBinding=false
  for(const material of texts){
    const {where,report}=material
    let selectedHash=false,otherHash=false
    const unresolved=[]
    for(const row of referenceLines(material)){
      for(const m of row.text.matchAll(/[A-Za-z0-9_\p{L}\p{M}\p{N}+-]+(?:\.[A-Za-z0-9_\p{L}\p{M}\p{N}+-]+)*/gu)){
        const value=m[0]
        if(value.length>240||(!value.includes('.')&&value.length<64))continue
        let token=canonical(value),start=m.index,end=start+value.length
        if(!names.has(token)&&!hashes.has(token)){
          // Preserve surrounding Chinese prose for classifying this hit.
          const bare=value.replace(/^[\p{Script=Han}]+|[\p{Script=Han}]+$/gu,'')
          token=canonical(bare)
          start+=value.indexOf(bare)
          end=start+bare.length
        }
        const byHash=hashes.has(token)
        const hits=byHash?[hashes.get(token)]:names.get(token)
        if(!hits)continue
        const {area,context,binding}=referenceContext(row,start,end)
        const f={where:where+area,line:row.line,role:pick.role,name:hits[0].name,byHash}
        if(context){
          sample(history,{...f,match:'historical',context})
          continue
        }
        const same=hits.some(p=>p.sha256===pick.sha256)
        const alsoOld=hits.some(p=>p.sha256!==pick.sha256)
        f.match=same&&alsoOld?'ambiguous':same?'selected':'other'
        if(f.match==='ambiguous'){
          ambiguous=true
        }else if(f.match==='other'){
          old=true
          if(binding)oldBinding=true
          if(byHash)otherHash=true
        }else{
          current=true
          if(binding)currentBinding=true
          if(byHash&&!report)exact=selectedHash=true
        }
        if(sample(actual,f)&&f.match==='ambiguous')unresolved.push(f)
      }
    }
    // A matching digest in the same material resolves a duplicate filename.
    // A historical hash, a private report or contradictory hashes cannot.
    if(selectedHash&&!otherHash)for(const f of unresolved){
      f.match='selected'
      f.resolvedByHash=true
    }
  }
  return {findings:[...actual,...history],old,current,exact,ambiguous,oldBinding,currentBinding}
}

function assess(entry,texts,pick,options){
  const {child,owner}=entry
  const candidates=options.filter(p=>p.role===pick.role)
  const refs=scan(texts,candidates,pick)
  const original=owner.dispatch.tasks.find(r=>r.role===pick.role)?.id
  const changed=original&&original!==pick.taskId
  const received=child.handoff?.items?.filter(x=>x.id.startsWith(pick.role+'.'))||[]
  const supplied=received.some(x=>x.sha256===pick.sha256)
  const depends=owner.dispatch.tasks.find(r=>r.id===child.id)?.dependsOn.includes(pick.role)
  if(!refs.findings.length&&!depends&&!received.length)return
  let status='unknown',reason='缺少与选定文件对应的明确引用'
  if(child.role==='code'&&refs.oldBinding&&!refs.currentBinding){
    status='old';reason='源码中的 Tooltip 仍指向其他版本'
  }else if(refs.old&&refs.current){
    status='mixed';reason='同时引用选定版本和其他版本，请核对实际接入或测试对象'
  }else if(refs.old||changed&&!supplied&&!refs.exact){
    status='old';reason=refs.old?'材料仍引用其他版本':'任务执行时使用的是其他版本的前置交付'
  }else if(!refs.current&&!refs.ambiguous&&refs.findings.length){
    reason='仅有历史对照或来源记录，缺少实际接入或复验证据'
  }else if(refs.ambiguous&&!refs.exact&&!supplied){
    reason='同名文件内容不同，缺少可对应的 SHA-256'
  }else if(refs.exact||supplied&&(refs.current||refs.ambiguous)){
    status='current';reason=refs.exact?'正文中的完整 SHA-256 一致':'引用文件名与前置交付 SHA-256 一致'
  }else if(refs.current){
    reason='文件名一致，缺少前置交付指纹'
  }
  return {role:pick.role,name:pick.name,status,reason,findings:refs.findings}
}

export function checkLinks({t,options,picks,members,manual,reports,failed,unreliable}){
  const checks=[],suggestions=[]
  for(const role of ['code','test']){
    const row=t.dispatch.tasks.find(r=>r.role===role)
    const selected=picks.find(p=>p.role===role)
    const entry=members.get(selected?.taskId||row?.id)
    if(!entry)continue
    const {child,evidence}=entry
    const texts=[...entry.texts,...reports(child,evidence)]
    const links=picks.filter(p=>p.role!==role).map(p=>assess(entry,texts,p,options)).filter(Boolean)
    const statusesHere=links.map(l=>l.status)
    const verifyChange=role==='test'&&suggestions.some(r=>r.role==='code')&&row.dependsOn.includes('code')
    if(!links.length&&!verifyChange)continue
    let status=['old','mixed','unknown','current'].find(s=>statusesHere.includes(s))||'unknown'
    if(status==='current'&&(unreliable||child.handoff?.warnings?.length||['changes','insufficient'].includes(evidence.verdict)||
      evidence.files?.some(f=>f.kind==='nunit'&&!f.summary.passedAll)))status='unknown'
    const obsolete=links.filter(l=>l.status==='old')
    const details=links.filter(l=>l.status===status)
    const reason=details.length>1&&details.every(l=>l.reason===details[0].reason)
      ?details.map(l=>nameOf(l.role)).join('、')+' · '+details[0].reason
      :details.map(l=>item(l.role,l.reason)).join('。')||(verifyChange?'程序修改后需要复验':'来源或证据有待复查')
    const label=role==='code'&&status==='old'?'引用旧版本':statuses[status]
    checks.push({role,status,label,reason,links,findings:links.flatMap(l=>l.findings)})
    if(failed.length||!obsolete.length&&!verifyChange)continue
    const targets=obsolete.map(l=>l.name)
    // Only choices and the requested action enter the editable draft. Never
    // copy raw evidence, private attachment contents or model instructions.
    const feedback=[
      role==='code'?'核对选定版本，更新源码中的绑定提示、接入说明和配置示例。保留已选美术和音效。':
        '等待本轮修改完成后，按选定交付复验接入和触发行为。区分静态核对、模拟结果和 Unity 实测，列出未验证项。',
      targets.length?'请以 '+targets.join('、')+' 为准，核对文件名和 SHA-256，标明旧引用的处置。':'',
      verifyChange?'核对本轮程序交付和实际引用。':''
    ].filter(Boolean).join('\n').slice(0,1600)
    suggestions.push({role,action:role==='test'?'retest':'revise',feedback})
  }
  // A private lead attachment is a separate evidence source. Never turn its
  // contents into agent feedback, or let it certify another worker's report.
  const findings=picks.flatMap(p=>scan(manual,options.filter(o=>o.role===p.role),p).findings)
  if(findings.length){
    const status=findings.some(f=>f.match==='other')?'old':'unknown'
    checks.push({role:'lead',status,label:statuses[status],reason:'核对导入报告的测试对象及覆盖范围',findings})
  }
  return {checks,suggestions}
}

export function unityEvidence(files,selection,verified){
  const runs=files.filter(f=>f.kind==='nunit'&&f.editor?.mode==='playmode'&&f.editor.runId&&
    selection&&f.selectionHash===selection.hash&&f.selectionVersion===selection.since&&verified.some(v=>v.fileId===f.id))
  if(runs.length){
    const passed=runs.every(f=>f.summary.passedAll)
    return {status:passed?'recorded':'failed',label:passed?'已有本次 PlayMode 报告':'本次 PlayMode 未通过',
      reason:'工作台在选定后记录了 '+runs.length+' 份 PlayMode 报告。仍需人工核实资源绑定及用例覆盖。'}
  }
  return {status:'required',label:'仍需 Unity 实测',reason:'文件核对、试听、模拟结果和导入报告无法证明当前选定版本已在 Unity 中运行。'}
}
