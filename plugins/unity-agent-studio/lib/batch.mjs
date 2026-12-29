import {addTargets,schedulingIssue} from './parallel.mjs'
import {nameOf} from './dispatch.mjs'

const live=row=>row.status==='running'||row.status==='queued'
const failed=row=>row.status==='failed'||row.status==='stopped'
const reason=e=>String(e?.message||'任务执行失败').slice(0,800)
export const batchCriteria=(rows,criteria)=>[...rows.map(r=>nameOf(r.role)+' Agent · '+r.criterion),...criteria]

// Compare names only. Ignore traversal and match directory boundaries, not
// filename prefixes. Unity assets and their .meta files share one owner.
function targetKeys(paths,root){
  const local=paths.filter(p=>typeof p==='string').map(p=>p.trim().replace(/^repo:/i,''))
  return [...addTargets(new Map(),local,root).keys()].map(p=>p.replace(/\.meta$/,''))
}

// Match an explicit C# contract identifier or qualified member. Do not
// infer shared contracts from prose, path fragments or parts of a symbol.
function refersToContract(row,names){
  const text=[row.task,row.criterion,row.feedback].filter(Boolean).join(' ')
  for(const [symbol] of text.matchAll(/(?<![\w.\\/])[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*(?![\w\\/])/g)){
    if(!symbol.endsWith('.cs')&&(names.has(symbol)||names.has(symbol.split('.')[0])))return true
  }
  return false
}

function affectedRoles(root,source,affected){
  const rows=root.dispatch.tasks
  const roles=new Set([source.role])
  const names=new Set(affected.map(value=>value.trim()))
  const contracts=new Set([...names].filter(s=>/^[A-Z]\w*(?:[A-Z]\w*|(?:\.[A-Za-z_]\w*)+)$/.test(s)))
  for(const row of rows){
    if(names.has(row.role)||names.has(nameOf(row.role))||contracts.size&&refersToContract(row,contracts))roles.add(row.role)
  }
  const paths=targetKeys(affected,root.path)
  for(const {role,path} of root.goal?.targets||[]){
    const [key]=targetKeys([path],root.path)
    if(key&&paths.some(p=>p===key||key.startsWith(p+'/')||p.startsWith(key+'/')))roles.add(role)
  }
  for(const role of roles){
    for(const row of rows)if(row.dependsOn.includes(role))roles.add(row.role)
  }
  return roles
}

// The parent reserves the lead, not a worker slot. Other tasks can finish,
// unlock dependencies or change the parallel policy while this batch waits.
export async function runBatch(root,children,settings,{running,parallelEnabled,validate,execute,log,save}){
  const controller=new AbortController(),{signal}=controller
  const rows=root.dispatch.tasks
  const byRole=new Map(rows.map(row=>[row.role,row]))
  const workers=new Map(),jobs=new Set()
  const reports=new Set()
  let changed=Promise.withResolvers()
  const wake=()=>changed.resolve()
  const ready=(role,writable=false,fullAccess=false)=>!schedulingIssue(
    [...running.values()].map(r=>r.t).filter(t=>t!==root),
    {selected:[role],writable,fullAccess},parallelEnabled())
  function update(){
    root.steps=rows.map(item=>({step:nameOf(item.role)+' · '+item.criterion,
      status:item.status==='running'?'inProgress':item.status==='done'?'completed':'pending'}))
    root.steps.push({step:reports.size?'主控复评架构风险':'主控汇总验收建议',status:'pending'})
    save(root)
  }
  function pause(source,risk){
    if(signal.aborted||reports.has(source.id))return
    reports.add(source.id)
    const {reason,evidence='',affected=[]}=risk
    const report={...risk,role:source.role,taskId:source.id,reason,evidence,affected}
    root.architectureRisk??=report
    root.architectureRisks??=[]
    root.architectureRisks.push(report)
    const roles=affectedRoles(root,source,affected)
    for(const row of rows){
      if(!roles.has(row.role)||row.architecturePaused||(!live(row)&&row!==source))continue
      row.architecturePaused=true
      row.error='等待架构复评 · '+reason
      if(row.status==='queued')finish(row,'stopped',row.error)
      else if(row!==source)workers.get(row.id)?.abort()
    }
    log(root,nameOf(source.role)+' Agent · 等待架构复评 · '+reason)
    update()
    wake()
  }
  function finish(row,status,error){
    const child=children.get(row.role)
    if(child.architecture)row.architecture=child.architecture
    if(child.architectureRisk)pause(row,child.architectureRisk)
    if(row.role==='architect'&&child.status==='done'&&(child.architecture?.decision!=='pass'||child.blocked)){
      child.blocked=row.blocked=true
      pause(row,{reason:child.architecture?.reason||child.outcome||'架构评估缺少可实施结论',
        evidence:(child.architecture?.markdown||child.result||'').slice(0,2000)})
    }
    if(row.architecturePaused){
      child.architecturePaused=true
      status='stopped'
      error=row.error
    }
    if(error&&(live(child)||row.architecturePaused)){
      child.status=status
      child.error=error
      log(child,error)
      save(child)
    }
    row.status=child.status
    if(child.outcome)Object.assign(row,{outcome:child.outcome,blocked:child.blocked})
    if(child.pendingApproval)row.pendingApproval=true
    if(child.profile)row.executedAccess=child.profile.access
    if(child.conflicts?.length)row.conflicts=child.conflicts
    if(child.error)row.error=child.error
    if(row.role==='audio'&&child.audio?.length&&row.status==='done'){
      root.audio=child.audio
      root.audioSource=child.id
    }
    log(root,nameOf(row.role)+' Agent · '+(row.error||row.outcome||'已交付'))
    update()
    wake()
  }
  function stopChild(id){
    const row=rows.find(item=>item.id===id)
    if(!row||!live(row))return false
    if(row.status==='queued')finish(row,'stopped','排队任务已停止')
    else workers.get(id)?.abort()
    return true
  }
  function stopGroup(){
    for(const row of rows)stopChild(row.id)
    wake()
  }
  // The host binds the reader to these exact children, never a role lookup
  // across tasks. No siblings or transitive dependencies are included.
  const delivery=row=>({row,child:children.get(row.role)})
  function start(row,parents){
    const child=children.get(row.role)
    try{validate(child.role)}catch(error){finish(row,'failed',reason(error));return}
    row.status='running'
    const control=new AbortController()
    workers.set(child.id,control)
    const redo=settings.rework?.get(row.role)
    const deliveries=parents.map(delivery)
    if(redo)deliveries.push(redo.previous)
    const job=execute(child,control,redo?'交付清单中本角色的资料为上次版本，修改意见以本轮为准。':'',
      {...settings,mode:'worker',deliveries,history:redo?.history,
      onArchitectureRisk:()=>{if(live(row)&&child.architectureRisk)pause(row,child.architectureRisk)},
      criteria:[...new Set([row.criterion,...(root.goal?.kind==='implementation'?root.goal.criteria:[])])],
      renderAudio:row.renderAudio,clipIndex:row.clipIndex,refineOnly:row.refineOnly})
      .then(()=>finish(row),error=>finish(row,control.signal.aborted?'stopped':'failed',reason(error)))
      .finally(()=>{workers.delete(child.id);jobs.delete(job)})
    jobs.add(job)
    log(root,nameOf(row.role)+' Agent · 开始执行')
    update()
  }

  running.set(root.id,{t:root,controller,wake,stopChild})
  signal.addEventListener('abort',stopGroup,{once:true})
  try{
    update()
    while(rows.some(live)){
      changed=Promise.withResolvers()
      for(const row of rows){
        if(row.status!=='queued'||signal.aborted)continue
        const parents=row.dependsOn.map(r=>byRole.get(r))
        for(const parent of parents){
          if(parent.status!=='done'||parent.blocked)continue
          const previous=children.get(parent.role)
          const gap=parent.role==='architect'&&previous.architecture?.decision!=='pass'
            ?'缺少本次可用的架构方案':settings.prerequisite?.(previous)
          if(gap){
            Object.assign(parent,{blocked:true,outcome:gap})
            if(parent.role==='architect')pause(parent,{reason:gap})
          }
        }
        if(row.architecturePaused)continue
        const missing=parents.find(r=>failed(r)||r.blocked)
        if(missing){
          finish(row,'stopped','前置任务未完成 · '+nameOf(missing.role)+' Agent'+(missing.outcome?' · '+missing.outcome:''))
          continue
        }
        const child=children.get(row.role)
        if(parents.every(r=>r.status==='done')&&ready(row.role,child.writable,child.fullAccess))start(row,parents)
      }
      if(rows.some(live))await changed.promise
    }
    signal.throwIfAborted()
    if(reports.size){
      // All live workers must release their slots before the host can re-plan.
      await Promise.allSettled(jobs)
      signal.throwIfAborted()
    }
    const reassess=reports.size&&root.architectureRisks.some(r=>r.role!=='architect')&&settings.reevaluate
    if(!reports.size||reassess){
      while(!ready('lead')){
        changed=Promise.withResolvers()
        await changed.promise
        signal.throwIfAborted()
      }
    }
    if(reports.size){
      // A blocked architect already explained what is missing. Only a new
      // discovery from a worker needs another read-only lead turn.
      if(reassess){
        try{
          root.steps.at(-1).status='inProgress'
          log(root,'主控只读复评架构风险')
          save(root)
          await settings.reevaluate(signal)
          signal.throwIfAborted()
          root.steps.at(-1).status=root.architectureReview?.id?'completed':'pending'
        }catch(error){
          signal.throwIfAborted()
          root.steps.at(-1).status='pending'
          log(root,'主控复评未完成 · '+reason(error))
        }
      }
      root.status=root.dispatch.phase='stopped'
      root.error=(root.architectureReview?.id?'主控已复评，待审核恢复 · ':'等待架构复评 · ')+root.architectureRisk.reason
      log(root,root.error)
      save(root)
      return 'architecturePaused'
    }
    validate('lead')
    root.dispatch.phase='summarizing'
    root.steps.at(-1).status='inProgress'
    log(root,'全部任务已结束 · 主控只读汇总验收依据')
    const answers=(root.dialogue||[]).map(({role,text})=>({role,text}))
    const context=answers.length?'主控拆解时的对话（仅作参考）\n'+JSON.stringify(answers).slice(-10000):''
    await execute(root,controller,context,{...settings,mode:'summary',deliveries:rows.map(delivery),
      context:settings.leadContext,history:settings.leadHistory,
      knowledgeIds:root.knowledgeIds,verifyEntries:root.dispatch.verifyEntries,
      criteria:batchCriteria(rows,root.dispatch.criteria)})
  }catch(error){
    if(live(root)){
      const stopped=signal.aborted
      if(!stopped)controller.abort()
      await Promise.allSettled(jobs)
      root.status=root.dispatch.phase=stopped?'stopped':'failed'
      root.error=stopped?'整组派发已停止':reason(error)
      log(root,root.error)
      save(root)
    }
  }finally{
    signal.removeEventListener('abort',stopGroup)
    running.delete(root.id)
  }
}
