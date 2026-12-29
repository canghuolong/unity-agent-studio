import React,{useEffect,useRef,useState} from 'react'
import {FlaskConical,ScanSearch,RefreshCw,Wrench} from 'lucide-react'
import {rpc} from './bridge'
import {RetestProgress} from './editor-verification'
import {nameOf} from '../plugins/unity-agent-studio/lib/dispatch.mjs'

const kinds={missing:'配置缺失',busy:'暂时忙',unverified:'待核实',policy:'写入限制'}
const actions={add:'拟新增',generated:'由 Unity 生成',after_failure:'复现后才考虑修改',modify:'拟检查并修改'}
const members=roles=>roles.map(nameOf).join('、')
const modeName=mode=>mode==='editmode'?'EditMode':'PlayMode'

// Only a deliberate click can consume a plan. A restored review always
// polls the stored run ID, including after an interrupted HTTP request.
export function useRetest(task,run,flushDraft,receive){
  const [starting,start]=useState(false),[stopping,stop]=useState(false),[error,fail]=useState('')
  const update=useRef(receive)
  update.current=receive
  const {path,id}=task,runId=run?.runId
  useEffect(()=>{
    if(!run?.active)return
    let timer,live=true
    async function poll(){
      try{
        const next=await rpc('correction.get',{path,id,runId})
        if(!live)return
        await update.current(next)
        if(!live)return
        fail('')
        if(!next.active)return
      }catch(e){if(live)fail(e.message)}
      if(live)timer=setTimeout(poll,650)
    }
    poll()
    return ()=>{live=false;clearTimeout(timer)}
  },[path,id,runId,run?.active])
  async function approve({planId,revision}){
    if(starting||run?.active)return
    start(true);fail('')
    try{
      await flushDraft()
      await update.current(await rpc('correction.approve',{path,id,planId,revision,confirmed:true}))
    }catch(e){fail(e.message)}finally{start(false)}
  }
  async function cancel(){
    if(stopping||!run?.active)return
    stop(true);fail('')
    try{await update.current(await rpc('correction.cancel',{path,id,runId}))}
    catch(e){fail(e.message)}finally{stop(false)}
  }
  return {run,starting,stopping,busy:starting||run?.active,error,approve,cancel,clear:()=>fail('')}
}

function ConfirmCase({plan,retest,disabled,path}){
  const {design,target,tests}=plan.addTest
  const {method,inputs,expected}=design
  const calls=inputs.map(n=>method+'('+n+')')
  return <div className="qc-confirm">
    <strong>先补写测试，复现后再修复 {method}</strong>
    <small>目标工程 · {path}</small>
    <p>测试成员只读起草用例。程序任务在新版创建独立测试类，保留原交付和原必测范围。</p>
    <div className="qc-contract">
      <div>实际用例 · {modeName(target.mode)} · {target.assembly}</div>
      <code>{target.fullName}</code>
      <div>按顺序调用</div>
      <code>{calls.join(' → ')}</code>
      <div>第 {target.line} 行 · {design.assertion} · 预期 {expected}</div>
      {inputs.length===3&&<small>以 0 次点击代表关闭，三次返回值必须依次为 1、0、1。请确认这个约定适用于你的玩法。</small>}
    </div>
    <p>Unity 生成 .meta 并重新编译后，先用旧玩法运行新用例。只有指定断言失败才允许修改返回表达式。测试与预期随即锁定。</p>
    <small>测试模型仅接收用例名、调用和预期。程序模型另接收方法签名、原返回表达式、程序集和失败实测值。两者均不能写文件或执行命令。</small>
    <div>新版按顺序复测</div>
    <ol>{tests.map((s,i)=><li key={i}>{modeName(s.mode)} · {s.filter||'全部用例'}</li>)}</ol>
    <p>请确认输入、预期和工程可信。Unity 会执行项目代码。未复现或编译失败时保留新增文件，玩法不改动。</p>
    <div className="qc-head"><small>仅授权本轮 · 复测通过后等待人工验收</small>
      <button type="button" className="primary" disabled={disabled||retest.starting} onClick={()=>retest.approve(plan)}>
        <Wrench/>{retest.starting?'正在复核…':'确认补写并纠错'}
      </button>
    </div>
  </div>
}

function Diagnosis({plan,retest,disabled,path}){
  const {title,summary,scope,environment:env,blockers,findings,hypotheses,questions}=plan
  const {target,keep,participants,files,selected}=scope
  const versions=[env.version&&'Unity '+env.version,env.framework&&'Test Framework '+env.framework,
    env.pipeline&&'Pipeline '+env.pipeline,env.branch].filter(Boolean)
  return <div className="qc-result">
    <div className="qc-answer" role="status"><strong>{title}</strong><p>{summary}</p></div>
    {!!blockers.length&&<div><strong>检查清单</strong>
      <ol>{blockers.map((b,i)=><li key={i}>
        <b className="warning">{kinds[b.kind]}</b>　{b.message}
        <code>{b.path}</code>
        <div>影响　{b.impact}</div><div>复查　{b.recheck}</div>
      </li>)}</ol>
    </div>}
    <div><strong>证据与测试范围</strong>
      {versions.length>0&&<small>{versions.join(' · ')}</small>}
      {scope.tests.map((t,i)=><div className="qc-test" key={i}>
        <div>{t.label} · {t.note}</div>
        <small>{t.required?'原必测':'追加复测'} · {t.matches===null?'匹配数量待核实':t.matches+' 个常规匹配'}
          {t.explicit>0&&'，另有 '+t.explicit+' 个 Explicit 用例'}
          {!!t.examples.length&&' · '+(t.matches?'':'实际清单中有 ')+t.examples.join('、')}</small>
        {!!t.failures?.length&&<div className="warning">失败用例　{t.failures.join('、')}</div>}
      </div>)}
      {findings.filter(f=>!f.code.startsWith('report_')).map(f=><div key={f.code}>{f.message}</div>)}
      {!!env.assemblies.length&&<details><summary>测试程序集 · {env.assemblies.length}</summary>
        {env.assemblies.map(a=><div key={a.path}>{modeName(a.mode)} · {a.name}<code>{a.path}</code></div>)}
      </details>}
    </div>
    {hypotheses.map(s=><div key={s}><strong>推测</strong>　{s}</div>)}
    {questions.map(s=><div key={s}><strong>待判断</strong>　{s}</div>)}
    {target&&<div><strong>{plan.addTest?'原验收条件与拟测用例':'目标断言'}</strong>
      <div>{modeName(target.mode)} · {target.assembly} · {target.fullName}</div>
      <div>预期　{target.expected}{plan.repair?.actual&&'　·　实际　'+plan.repair.actual}</div>
      {target.line&&<code>{target.testPath} · 第 {target.line} 行</code>}
    </div>}
    <div><strong>建议范围</strong>
      {!!participants.length&&<div>拟参与　{members(participants)}</div>}
      {!!keep.length&&<div>保留交付　{members(keep)}</div>}
      {!!selected.length&&<div>选定版本　{selected.map(p=>nameOf(p.role)+' 第 '+p.edition+' 版').join('、')}</div>}
      {files.length?files.map(f=><div key={f.path}>{actions[f.action]}　<code>{f.path}</code></div>):<div>未建议修改文件</div>}
    </div>
    {plan.retest?.reason&&<p role="status" className="warning">{plan.retest.reason.message}</p>}
    {plan.repair?.reason&&<p role="status" className="warning">{plan.repair.reason.message}</p>}
    {plan.addTest?.reason&&<p role="status" className="warning">{plan.addTest.reason.message}</p>}
    {plan.addTest?.ready&&<ConfirmCase {...{plan,retest,disabled,path}}/>}
    {plan.repair?.ready&&<div className="qc-confirm">
      <strong>复现后仅修改 {scope.call} 的返回表达式</strong>
      <small>目标工程 · {path}</small>
      <p>先用原版验证目标断言。仅在同一断言再次失败时创建新版，由程序任务写入一个脚本。原测试、配套文件及其他成员交付保持不变。</p>
      <div>本机核对的脚本与测试</div>
      {plan.repair.reads.map(file=><code className="qc-read" key={file}>{file}</code>)}
      <p>只读程序模型仅收到方法签名、原返回表达式、失败用例名、程序集、预期值和实际值。附件、日志和对话不转交。</p>
      <div>新版按顺序复测</div>
      <ol>{plan.repair.tests.map((s,i)=><li key={i}>{modeName(s.mode)} · {s.filter||'全部用例'}</li>)}</ol>
      <p>请确认工程和测试可信。Unity 将导入脚本并执行工程代码，可能影响项目状态。遇到失败即停止，保留差异供人工核对。</p>
      <div className="qc-head"><small>仅授权本轮 · 最终验收由你确认</small>
        <button type="button" className="primary" disabled={disabled||retest.starting} onClick={()=>retest.approve(plan)}>
          <Wrench/>{retest.starting?'正在复核…':'确认并纠错'}
        </button>
      </div>
    </div>}
    {plan.retest?.ready&&<div className="qc-confirm">
      <strong>本轮只补测 {plan.retest.tests.length} 个范围</strong>
      <small>目标工程 · {path}</small>
      <ol>{plan.retest.tests.map((s,i)=><li key={i}>{modeName(s.mode)} · {s.filter||'全部用例'}</li>)}</ol>
      <p>请确认工程可信。Unity 会执行项目代码，可能改变编辑器或工程状态。工作台不改脚本、不派发成员，遇到失败即停止。</p>
      <div className="qc-head"><small>报告仅供本地验收 · 可用附件位 {plan.retest.available}</small>
        <button type="button" className="primary" disabled={disabled||retest.starting} onClick={()=>retest.approve(plan)}>
          <FlaskConical/>{retest.starting?'正在复核…':'确认并补测'}
        </button>
      </div>
    </div>}
  </div>
}

export function Correction({task,record,disabled,retest,go,settingsRevision}){
  const form=useRef(null)
  const [symptom,describe]=useState(''),[missing,mark]=useState(false)
  const [fullName,name]=useState(''),[index,choose]=useState('')
  const [pending,wait]=useState(false),[response,show]=useState(null)
  const current=response?.record===record&&response.settingsRevision===settingsRevision?response:null
  const criteria=record.assessment.goal.criteria
  const incomplete=missing&&(!fullName.trim()||index===''||!symptom.trim())
  async function check(){
    retest.clear()
    wait(true)
    show(null)
    try{
      const plan=await rpc('correction.preview',{id:task.id,path:task.path,version:record.version,
        ...(symptom.trim()&&{symptom:symptom.trim()}),
        ...(missing&&{caseGoal:{fullName:fullName.trim(),criterionIndex:Number(index)}})})
      if(form.current)form.current.open=false
      show({record,plan,settingsRevision})
    }catch(e){show({record,error:e.message,settingsRevision})}
    finally{wait(false)}
  }
  const progress=retest.run&&<RetestProgress {...retest} record={record} task={task} go={go}/>
  const error=retest.error&&<p role="alert" className="warning">{retest.error}</p>
  if(retest.run?.active)return <>{progress}{error}</>
  const locked=disabled||pending
  return <>{progress}<section aria-label="只读诊断" className="qc-panel" aria-busy={pending}>
    <div className="qc-head">
      <div><strong><ScanSearch/> 只读诊断</strong>
        <small>诊断只读取本机信息。补测或定向纠错前会单独确认。</small></div>
      <button type="button" disabled={locked||incomplete} onClick={check}>
        {pending?'正在核对…':current?<><RefreshCw/>重新诊断</>:'检查环境与证据'}
      </button>
    </div>
    <details ref={form} onChange={()=>show(null)}>
      <summary>{current?.plan&&symptom.trim()?'查看或调整问题描述':'补充问题或核对缺失用例'}</summary>
      <fieldset className="qc-inputs" disabled={locked}>
        <label>问题描述<textarea rows={2} maxLength={800} value={symptom} disabled={pending}
          placeholder="写下操作顺序和实际结果，例如关闭茶肆后再次点击入口，界面没有打开" onChange={e=>describe(e.target.value)}/></label>
        {!!criteria.length&&<label className="qc-missing"><input type="checkbox" checked={missing} disabled={pending}
          onChange={e=>mark(e.target.checked)}/> 已确认缺少对应的自动化用例</label>}
        {missing&&<>
          <label>目标用例全名<input className="wf-select" type="text" value={fullName} maxLength={180} disabled={pending}
            placeholder="例如 Tea.Entry.Reopen" onChange={e=>name(e.target.value)}/></label>
          <label>原验收条件<select className="wf-select" value={index} disabled={pending} onChange={e=>choose(e.target.value)}>
            <option value="">选择要验证的原始条件</option>
            {criteria.map((s,i)=><option key={i} value={i}>{s}</option>)}
          </select></label>
          {incomplete&&<small>请补充可复现的输入、目标用例全名和原验收条件。</small>}
        </>}
      </fieldset>
    </details>
    {current?.error&&<p role="alert" className="warning">{current.error}</p>}
    {current?.plan&&symptom.trim()&&<div><strong>问题</strong>　{symptom.trim()}</div>}
    {current?.plan&&<Diagnosis plan={current.plan} retest={retest} disabled={disabled} path={task.path}/>}
    {error}
  </section></>
}
