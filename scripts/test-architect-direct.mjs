import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

const change='修改共享发奖接口的签名，让背包与任务系统共用'
const criterion='同一天重复签到只能发一次奖励'
const goal={kind:'implementation',criteria:[criterion],
  targets:[{role:'code',action:'modify',path:'Assets/Rewards.cs'}],
  tests:[{mode:'editmode',filter:'Rewards.Once'}]}

async function setup(t){
  const w=workspace(t,{run:async req=>{
    if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({
      summary:'先核对调用方，再修改发奖行为',goal,
      tasks:[{role:'code',kind:'implementation',task:'实现签到发奖逻辑',criterion,dependsOn:[]}]
    })}
    return {result:'已处理本次签到逻辑'}
  }})
  await w.open(w.a)
  const context={path:w.a,scope:'project'}
  const {code}=(await w.send('agents',context)).profiles
  await w.send('agent.save',{...context,role:'code',revision:code.revision,config:{...code,access:'full'}})
  return w
}

async function route(w,{page,button,shot},name){
  const count=w.calls.length
  await page.locator('.composer textarea').fill(change)
  const notice=page.locator('.composer .dp-info').filter({hasText:'主控只读拆解'})
  await notice.waitFor()
  assert.match(await notice.innerText(),/架构师.*审核/)
  assert.equal(await button('仅本次只读').count(),0)
  await shot(name)
  await button('交给主控拆解').click()
  await button('一键派发').waitFor()
  assert.equal(w.calls.length,count+1)
  const planner=w.calls.at(-1)
  assert.ok(planner.outputSchema.properties.tasks)
  assert.equal(planner.writable,false)
  assert.equal(planner.fullAccess,false)
  const [plan]=(await w.send('state')).pendingPlans
  assert.equal(plan.role,'lead')
  const detail=await w.send('detail',{id:plan.id})
  assert.equal(detail.status,'review')
  assert.ok(detail.dispatch.tasks.find(r=>r.role==='code').dependsOn.includes('architect'))
  return detail
}

test('direct implementation requests are blocked for the architect and routed read-only for a full-access programmer without targets',async t=>{
  const w=await setup(t)
  await browserStudio(t,w,async ui=>{
    const {page,button}=ui
    await button('全部角色').click()
    await button('新建架构师 Agent任务').click()
    await page.locator('.composer textarea').fill(change)
    await button('填入主控草稿').waitFor()
    assert.ok(await button('发送').isDisabled())
    await button('程序 Agent',page.locator('aside')).click()
    await route(w,ui,'architect-direct')
    assert.equal(w.calls.length,1)
  })
})

test('a follow-up keeps the old implementation scope but waits for fresh approval before writing',async t=>{
  const w=await setup(t)
  const {agents,project}=await w.send('state')
  const first=await w.run({role:'code',prompt:'新增每日签到，复用已有发奖接口',goal,
    revisions:{code:agents.code.revision},branch:project.git.branch,writable:true,fullAccess:true})
  assert.equal(first.status,'done',first.error)
  assert.ok(w.calls[0].writable&&w.calls[0].fullAccess)
  await browserStudio(t,w,async ui=>{
    await ui.button('全部角色').click()
    await ui.button('对话',ui.page.locator('.desk-person').filter({hasText:'程序 Agent'})).click()
    await ui.button('继续对话').click()
    const plan=await route(w,ui,'architect-follow-up')
    assert.deepEqual(plan.dispatch.required.targets,first.goal.targets)
    assert.deepEqual(plan.dispatch.required.tests,first.goal.tests)
    assert.equal(plan.goal.original,first.goal.original)
    assert.ok(w.calls.at(-1).prompt.includes(change))
  })
})
