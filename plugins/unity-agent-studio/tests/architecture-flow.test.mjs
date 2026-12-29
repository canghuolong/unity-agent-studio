import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {setImmediate as tick} from 'node:timers/promises'
import {workspace} from './workspace.mjs'

const local='新增每日签到，复用已有计时、存档和发奖接口'
const shared='修改共享发奖接口的签名，让背包与任务系统共用'
const file='Assets/RewardService.cs', original='class RewardService {}'
const criterion='同日重复点击只能发奖一次'
const goal={kind:'implementation',criteria:[criterion],targets:[{role:'code',action:'modify',path:file}],
  tests:[{mode:'editmode',filter:'Rewards.Once'}]}
const writer={role:'code',kind:'implementation',task:'实现签到发奖逻辑',criterion,dependsOn:[]}
const proposal={decision:'pass',reason:'已核对调用方与存档字段。',boundaries:'背包持有物品数据，签到只发请求。',
  interfaces:'RewardService.Grant 返回原发奖凭据。',compatibility:'旧存档继续使用 itemId。',
  verification:'加载旧档后连续签到两次，核对仅发一次。',evidence:['Assets/RewardService.cs 的 Grant 已负责去重。'],blockers:[]}

// Exercise the public RPCs with real project settings, approvals, delivery handoff and disk scans.
// The simulated planner deliberately omits the architect, even for a shared interface change.
async function setup(t,{report=JSON.stringify(proposal),tasks=[writer],onWrite,onAssessment}={}){
  const w=workspace(t,{run:async req=>{
    const fields=req.outputSchema?.properties
    if(fields?.tasks)return {result:JSON.stringify({summary:'按目标实施签到功能',goal,tasks})}
    if(fields?.decision){
      await onAssessment?.(req)
      return {result:report}
    }
    if(fields?.reviews)return {result:JSON.stringify({summary:'核对本轮交付',reviews:[]})}
    if(fields?.summary)return {result:JSON.stringify({summary:'先核对共享物品编号，再恢复签到任务。'})}
    if(req.writable){
      const response=await onWrite?.(req)
      if(response)return response
      writeFileSync(join(req.cwd,file),'class RewardService { bool granted; }')
    }
    return {result:'已交付'}
  }})
  const path=w.a,send=(action,params)=>w.send(action,{path,...params})
  writeFileSync(join(path,file),original)
  writeFileSync(join(path,file+'.meta'),'guid: reward')
  await w.open(path)
  const state=await send('state')
  const auth={branch:state.project.git.branch,parallel:state.parallelFullAccess,contextToken:state.context.token,
    revisions:Object.fromEntries(Object.entries(state.agents).map(([id,a])=>[id,a.revision]))}
  const start=(prompt,options)=>send('start',{...auth,role:'code',writable:true,prompt,goal,...options})
  const approve=(root,rows=root.dispatch.tasks)=>send('dispatch.approve',{
    ...auth,id:root.id,version:root.dispatch.version,approved:true,goal,
    tasks:rows.map(r=>({...r,kind:r.role==='code'?'implementation':r.kind||'report',access:r.role==='code'?'write':'read'}))
  })
  return {...w,send,start,approve,auth,source:()=>readFileSync(join(path,file),'utf8')}
}

test('local reuse stays a single writer call, a shared API request in the next turn goes to the lead',async t=>{
  const w=await setup(t)
  const first=await w.done(await w.start(local))
  assert.equal(first.status,'done',first.error)
  assert.equal(first.role,'code')
  assert.equal(w.calls.length,1)
  assert.equal(w.calls[0].writable,true)
  const follow=await w.start(shared,{continueFrom:first.id,goal:undefined})
  assert.equal(follow.architectureRouted,true)
  const plan=await w.done(follow)
  assert.equal(plan.role,'lead')
  assert.equal(plan.status,'review',plan.error)
  assert.equal(w.calls.length,2)
  assert.equal(w.calls[1].writable,false)
  assert.ok(w.calls[1].prompt.includes(shared))
  assert.deepEqual(plan.goal.targets,goal.targets)
  assert.ok(plan.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
  await w.done(await w.approve(plan))
  assert.ok(w.calls[2].prompt.includes(shared))
  assert.ok(w.calls[2].prompt.includes(writer.task))
  assert.ok(w.calls[3].prompt.includes(shared))
})

test('an isolated role handing a change to the lead never opts into reading the connected project',async t=>{
  const w=await setup(t)
  const {profiles}=await w.send('agents',{scope:'project'})
  await w.send('agent.save',{scope:'project',role:'code',revision:profiles.code.revision,
    config:{...profiles.code,access:'isolated',pipeline:false,mcp:[]}})
  const plan=await w.done(await w.send('start',{role:'code',writable:false,prompt:shared,goal}))
  assert.equal(plan.role,'lead')
  assert.equal(plan.profile.access,'isolated')
  assert.notEqual(w.calls[0].cwd,w.a)
  assert.equal(w.calls[0].writable,false)
  assert.deepEqual(w.calls[0].mcp,[])
})

test('the lead may resolve an ambiguous request but its original scope cannot be replaced by saving another draft',async t=>{
  const w=await setup(t)
  const plan=await w.done(await w.start('新增签到系统'))
  assert.equal(plan.architectureImpact.level,'review')
  assert.equal(plan.dispatch.tasks.length,1)
  const edited=[{...writer,access:'write',task:'必要时调整共享发奖接口'}]
  await assert.rejects(w.approve(plan,edited),/架构师/)
  await w.send('dispatch.save',{id:plan.id,version:plan.dispatch.version,tasks:edited,goal})
  const saved=await w.done(plan)
  await assert.rejects(w.approve(saved),/架构师/)
  assert.equal(w.calls.length,1)
  const finished=await w.done(await w.approve(saved,[writer]))
  assert.equal(finished.status,'done',finished.error)
})

test('a direct shared change waits for approval and the read-only architecture report reaches the writer',async t=>{
  const w=await setup(t)
  const request=await w.start(shared)
  assert.equal(request.architectureRouted,true)
  const plan=await w.done(request)
  assert.equal(plan.role,'lead')
  assert.equal(plan.status,'review',plan.error)
  assert.equal(w.calls.length,1)
  assert.equal(w.calls[0].writable,false)
  assert.equal(w.source(),original)
  assert.ok(plan.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
  const finished=await w.done(await w.approve(plan))
  assert.equal(finished.status,'done',finished.error)
  assert.deepEqual(w.calls.map(req=>req.writable),[false,false,true,false])
  assert.equal(w.calls[1].fullAccess,false)
  assert.ok(w.calls[2].prompt.includes(proposal.interfaces))
  assert.notEqual(w.source(),original)
  assert.equal(finished.dispatch.tasks.find(r=>r.role==='architect').architecture.decision,'pass')
})

test('a changed target invalidates a pass even when the branch and Git status still match',async t=>{
  const external='class RewardService { int external; }'
  const w=await setup(t,{onAssessment:req=>writeFileSync(join(req.cwd,file),external)})
  const plan=await w.done(await w.start(shared))
  const stopped=await w.done(await w.approve(plan))
  assert.equal(stopped.status,'stopped',stopped.error)
  assert.match(stopped.architectureRisk.reason,/依据已变化/)
  assert.ok(!w.calls.some(req=>req.writable))
  assert.equal(w.source(),external)
})

test('the built-in architect can advise directly without gaining the ability to change the project',async t=>{
  const w=await setup(t)
  const advice={role:'architect',prompt:'只分析共享发奖接口的兼容策略'}
  const task=await w.done(await w.send('start',advice))
  assert.equal(task.status,'done',task.error)
  assert.equal(task.profile.access,'read')
  assert.equal(task.architecture.decision,'pass')
  assert.ok(task.result.includes(proposal.interfaces))
  await assert.rejects(w.send('start',{...w.auth,...advice,writable:true}),/权限|只读|架构师/)
  assert.equal(w.calls.length,1)
  assert.equal(w.source(),original)
})

test('a direct writer reporting a risk opens a separate read-only plan with the original requirements',async t=>{
  const risk={reason:'发现共享的发奖约定',evidence:'签到和任务都需要 Grant 的订单编号。',affected:[file]}
  let escalated=false
  const w=await setup(t,{onWrite:async req=>{
    if(escalated)return
    escalated=true
    await req.reportArchitectureRisk(risk)
    return {result:'等待复评'}
  }})
  const source=await w.done(await w.start(local))
  assert.equal(source.status,'stopped')
  assert.equal(source.architectureRisk.reason,risk.reason)
  assert.ok(source.architectureReview.id)
  assert.notEqual(source.architectureReview.id,source.id)
  const plan=await w.done(source.architectureReview)
  assert.equal(plan.status,'review',plan.error)
  assert.equal(plan.role,'lead')
  assert.deepEqual(plan.goal,source.goal)
  assert.ok(plan.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
  assert.deepEqual(w.calls.map(req=>req.writable),[true,false])
  assert.ok(w.calls[1].prompt.includes(risk.evidence))
  assert.equal(w.calls[1].reportArchitectureRisk,undefined)
  await assert.rejects(w.approve(plan,[writer]),/架构/)
  assert.equal(w.source(),original)
  await w.done(await w.approve(plan))
  assert.ok(w.calls[2].prompt.includes(risk.evidence))
})

test('a pending risk survives follow-ups, intervening advice and retries without repeating the write',async t=>{
  const risk={reason:'出现意料之外的依赖',evidence:'签到和仓库都持有同一计数器。',affected:[file]}
  const w=await setup(t,{onWrite:async req=>{await req.reportArchitectureRisk(risk);return {result:'已停止'}}})
  const source=await w.done(await w.start(local))
  const advice=await w.done(await w.send('start',{role:'code',continueFrom:source.id,prompt:'只分析计数器的作用'}))
  assert.equal(advice.role,'code')
  assert.equal(advice.writable,false)
  for(const from of [{continueFrom:source.id},{continueFrom:advice.id},{retryFrom:source.id}]){
    const next=await w.done(await w.start('继续实施',from))
    assert.equal(next.role,'lead')
    assert.equal(next.status,'review',next.error)
    assert.ok(next.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
    assert.ok(w.calls.at(-1).prompt.includes(risk.evidence))
  }
  assert.equal(w.calls.filter(req=>req.writable).length,1)
})

for(const answer of ['同意修改','不修改，沿用原接口']){
  test('the host checks an affirmative answer against the question without acting on a refusal · '+answer,async t=>{
    const w=await setup(t,{onWrite:async req=>{
      await req.askUser([{question:'继续实现需要修改共享发奖接口，是否同意？'}],req.signal)
    }})
    const {id}=await w.start(local)
    await tick()
    const {question}=await w.send('detail',{id})
    await w.send('reply',{id,requestId:question.id,answers:[answer]})
    const result=await w.done({id})
    if(answer==='同意修改'){
      assert.equal(result.status,'stopped')
      assert.ok(result.architectureRisk.evidence.includes('共享发奖接口'))
    }else assert.equal(result.status,'done',result.error)
  })
}

for(const action of ['reply','steer']){
  test(action+' cannot expand the scope of a running writer and preserves partial changes',async t=>{
    const partial='class RewardService { bool pending; }'
    const forwarded=[]
    const w=await setup(t,{onWrite:async req=>{
      writeFileSync(join(req.cwd,file),partial)
      if(action==='reply'){
        const values=await req.askUser([{question:'还有哪些要求？'}],req.signal)
        forwarded.push(...values)
      }else{
        await new Promise(resolve=>{
          req.signal.addEventListener('abort',resolve,{once:true})
          req.onSteer(async text=>{forwarded.push(text);resolve()})
        })
      }
      return {result:'结束'}
    }})
    const {id}=await w.start(local)
    await tick()
    const task=await w.send('detail',{id})
    await w.send(action,action==='reply'?{id,requestId:task.question.id,answers:[shared]}:
      {id,revision:0,message:shared})
    const stopped=await w.done({id})
    assert.equal(stopped.status,'stopped')
    assert.ok(stopped.architectureRisk.evidence.includes(shared))
    const review=await w.done(stopped.architectureReview)
    assert.equal(review.status,'review')
    assert.ok(review.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
    assert.ok(w.calls[1].prompt.includes(shared))
    assert.deepEqual(forwarded,[])
    assert.equal(w.source(),partial)
    assert.equal(w.calls.filter(req=>req.writable).length,1)
  })
}

test('template preview is offline and removing the required architect or its dependency cannot start a writer',async t=>{
  const w=await setup(t)
  const template=await w.send('workflow.save',{name:'发奖',tasks:[writer]})
  const plan=await w.done(await w.send('workflow.apply',{...template,prompt:shared}))
  assert.equal(plan.status,'review')
  assert.ok(plan.dispatch.tasks.some(r=>r.role==='architect'))
  assert.ok(plan.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
  await assert.rejects(w.approve(plan,[writer]),/架构/)
  await assert.rejects(w.approve(plan,plan.dispatch.tasks.map(r=>({...r,dependsOn:[]}))),/架构/)
  assert.equal(w.calls.length,0)
  assert.equal(w.source(),original)
})

for(const [decision,report] of [
  ['blocked',JSON.stringify({...proposal,decision:'blocked',reason:'存在重复扣减。',blockers:['两个系统持有同一计数器。']})],
  ['insufficient','这不是有效的评估报告']
]){
  test('architecture '+decision+' stops dependents before any write and survives restart',async t=>{
    const w=await setup(t,{report})
    const plan=await w.done(await w.start(shared,{role:'lead',plan:true,writable:false}))
    assert.equal(plan.status,'review',plan.error)
    const stopped=await w.done(await w.approve(plan))
    assert.equal(stopped.status,'stopped',stopped.error)
    assert.equal(stopped.architectureRisk.role,'architect')
    assert.equal(stopped.dispatch.tasks.find(r=>r.role==='architect').architecture.decision,decision)
    assert.equal(stopped.dispatch.tasks.find(r=>r.role==='code').architecturePaused,true)
    assert.ok(!w.calls.some(req=>req.writable))
    assert.equal(w.source(),original)
    w.restart()
    const restored=await w.send('detail',{id:stopped.id})
    assert.deepEqual(restored.architectureRisk,stopped.architectureRisk)
  })
}

test('writer escalation pauses dependents and approved reassessment reuses independent work exactly once',async t=>{
  const risk={reason:'需要共用物品编号',evidence:'背包和仓库共用发奖记录',affected:[file]}
  const tasks=[writer,
    {role:'test',kind:'verification',task:'验收签到结果',criterion,dependsOn:['code']},
    {role:'art',kind:'report',task:'独立设计签到按钮',criterion:'列出配色',dependsOn:[]}]
  let escalated=false
  const w=await setup(t,{tasks,onWrite:async req=>{
    if(escalated)return
    escalated=true
    await req.reportArchitectureRisk(risk)
    return {result:'已上报风险'}
  }})
  const plan=await w.done(await w.start(local,{role:'lead',writable:false,plan:true}))
  const stopped=await w.done(await w.approve(plan))
  assert.equal(stopped.status,'stopped',stopped.error)
  assert.equal(stopped.architectureRisk.reason,risk.reason)
  assert.equal(stopped.architectureRisk.role,'code')
  const members=Object.fromEntries(stopped.dispatch.tasks.map(member=>[member.role,member]))
  assert.equal(members.code.architecturePaused,true)
  assert.equal(members.test.architecturePaused,true)
  assert.equal(members.art.status,'done')
  assert.equal(stopped.architectureReview.summary,'先核对共享物品编号，再恢复签到任务。')
  assert.equal(w.calls.filter(req=>req.writable).length,1)
  assert.equal(w.source(),original)

  const beforeRestart=w.calls.length
  w.restart()
  const restored=await w.done(stopped)
  assert.equal(restored.status,'stopped')
  assert.deepEqual(restored.architectureReview,stopped.architectureReview)
  assert.equal(w.calls.length,beforeRestart)
  const resume={...w.auth,id:stopped.id,version:stopped.dispatch.version,approved:true,
    tasks:[{role:'code',action:'revise',access:'write',feedback:'按批准的方案完成实现'},
      {role:'test',action:'retest',access:'read',feedback:'核对签到结果'},
      {role:'art',action:'keep',sourceId:members.art.id}]}
  await assert.rejects(w.send('dispatch.rework',resume),/架构/)
  const restart=()=>w.send('dispatch.rework',{...resume,architectureReview:true})
  const next=await w.done(await restart())
  assert.equal(next.status,'done',next.error)
  const revised=Object.fromEntries(next.dispatch.tasks.map(member=>[member.role,member]))
  assert.equal(revised.architect.architecture.decision,'pass')
  assert.equal(revised.art.id,members.art.id)
  assert.equal(revised.test.status,'done')
  assert.notEqual(revised.code.id,members.code.id)
  await assert.rejects(restart(),/最新|更新/)
  assert.equal(w.calls.filter(req=>req.writable).length,2)
  assert.equal(w.calls.filter(req=>!req.outputSchema&&req.prompt.endsWith(tasks[2].task)).length,1)
  assert.notEqual(w.source(),original)
})
