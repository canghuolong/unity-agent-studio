import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

const prompt='读取当前项目中的所有文档，根据情况看看如何写入项目资料中去'
const tasks=[
  {role:'design',kind:'report',task:'盘点已有文档',criterion:'逐份覆盖',dependsOn:[]},
  {role:'code',kind:'implementation',task:'将缺失主题实际写入项目知识库，保存核对清单。禁止修改项目文件。',criterion:'条目入库并读回',dependsOn:['design']},
  {role:'test',kind:'verification',task:'查重和审查',criterion:'证据完整',dependsOn:['code']}
]
async function setup(t){
  const w=workspace(t,{run:async req=>{
    if(req.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'整理知识',goal:{kind:'implementation',targets:[],tests:[]},tasks})}
    if(req.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'已检查',reviews:[]})}
    if(req.proposeKnowledge)await req.proposeKnowledge({title:'制作流程',body:'先检查规范再开发',evidence:'开发手册'})
    return {result:'核对完成'}
  }})
  await w.open(w.a)
  const settings={path:w.a,scope:'project'}
  for(const {role} of tasks){
    const profile=(await w.send('agents',settings)).profiles[role]
    await w.send('agent.save',{...settings,role,revision:profile.revision,config:{...profile,access:'full'}})
  }
  return w
}
test('a single role with a full profile delivers workbench candidates with read access and no Unity checks',async t=>{
  const w=await setup(t)
  await browserStudio(t,w,async({page,button,shot})=>{
    await button('程序 Agent',page.locator('aside')).click()
    await page.locator('.composer textarea').fill('将制作流程提交为知识候选')
    await button('交付要求').click()
    const sheet=page.getByRole('dialog')
    assert.equal(await sheet.getByLabel('交付类型').inputValue(),'implementation')
    await button('添加非文件目标',sheet).click()
    assert.equal(await sheet.getByLabel('非文件目标类型 1').inputValue(),'candidate')
    await sheet.getByLabel('整体验收标准').fill('候选含证据和正确标题')
    await sheet.getByLabel('非文件目标范围 1').fill('制作流程')
    await page.setViewportSize({width:390,height:844})
    await shot('knowledge-mobile')
    assert.ok(await sheet.evaluate(e=>e.scrollWidth<=e.clientWidth+1))
    await button('应用交付要求').click()
    assert.ok(await button('发送').isEnabled())
    await button('发送').click()
    await button('任务验收').click()
    await page.locator('.rv-assessment').getByText(/已提交知识候选/).first().waitFor()
    assert.equal(w.calls[0].writable,false)
    assert.equal((await w.send('context.get',{path:w.a})).entries.length,0)
  })
})

test('knowledge dispatch defaults unscoped members to read, survives edits and shows the real approval state',async t=>{
  const w=await setup(t)
  await w.run({role:'lead',plan:true,prompt})
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:'读取当前项目'}).first().click()
    await button('编辑清单').click()
    const access=role=>page.getByLabel(role+'本次权限')
    for(const role of ['策划','程序','测试'])assert.equal(await access(role).inputValue(),'read')
    const dispatch=button('一键派发')
    assert.ok(await dispatch.isEnabled())
    assert.equal(await page.getByLabel('非文件目标类型 1').inputValue(),'knowledge')
    await page.getByLabel('非文件目标范围 1').fill('新手制作流程')
    await page.getByLabel('策划职责').selectOption('implementation')
    await access('策划').selectOption('full')
    await page.getByLabel('策划职责').selectOption('report')
    assert.equal(await access('策划').inputValue(),'read')
    await button('保存草稿').click()
    await page.getByText(/草稿已保存/).waitFor()
    await page.reload()
    await page.locator('.desk-open').filter({hasText:'读取当前项目'}).first().click()
    await page.getByText(/新手制作流程/).first().waitFor()
    await shot('knowledge-dispatch')
    await dispatch.click()
    await button('任务验收').click()
    const evidence=page.locator('.rv-assessment')
    await evidence.getByText(/待审核/).first().waitFor()
    assert.equal(await evidence.getByText(/目标文件变更 0|Unity 必测待验证/).count(),0)
    assert.equal(await page.locator('.wf-review').getByText(/补齐必测项/).count(),0)
    assert.ok(w.calls.every(r=>!r.writable&&!r.fullAccess))
    assert.equal(w.calls.filter(r=>r.proposeKnowledge).length,1)
    await shot('knowledge-pending')
    await button('查看知识审核',evidence).click()
    await button('批准并启用').click()
    await button('确认启用').click()
    await page.getByText(/已批准并启用/).first().waitFor()
    await button('工作台',page.locator('aside')).click()
    await page.locator('.desk-open').filter({hasText:'读取当前项目'}).first().click()
    await button('任务验收').click()
    await evidence.getByText(/已入库/).first().waitFor()
    await shot('knowledge-readback')
    await button('定向返工').click()
    await page.getByLabel('程序处理方式').selectOption('revise')
    assert.equal(await page.getByLabel('程序本轮权限').inputValue(),'read')
    assert.ok(await page.getByLabel('程序本轮权限').isDisabled())
    await page.getByLabel('测试处理方式').selectOption('retest')
    assert.equal(await page.getByLabel('测试本轮权限').inputValue(),'read')
  })
})
