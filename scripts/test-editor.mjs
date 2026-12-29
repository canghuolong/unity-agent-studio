import {readFile} from 'node:fs/promises'
import {browserStudio,workspace,test,assert} from './studio-browser.mjs'
import {retestFixture,retestScopes} from '../plugins/unity-agent-studio/tests/quality-fixture.mjs'

const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2kAAAAASUVORK5CYII='
test('verify game capture and attach test evidence from review without changing the verdict',async t=>{
  const events=[]
  const w=workspace(t,{verifyEditor:async({mode,filter})=>{
    events.push([mode,filter])
    const proof={version:'6000.3.27f1',mode,at:Date.now()}
    if(mode==='capture')return {proof:{...proof,frame:502,width:1,height:1},attachment:{kind:'image',base64:png}}
    const xml='<test-run result="Failed" total="2" passed="1" failed="1" skipped="0" inconclusive="0" />'
    return {proof:{...proof,runId:'test765',failures:[{name:'Pickup.Play',message:'声音过长'}]},attachment:{kind:'nunit',base64:Buffer.from(xml).toString('base64')}}
  }})
  await w.open(w.a)
  const task=await w.run({prompt:'水晶运行验证'})
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:task.prompt}).click()
    await page.getByText('Unity 编辑器验证',{exact:true}).first().click()
    assert.equal(events.length,0)
    await page.getByLabel('验证方式').selectOption('capture')
    await button('截取运行画面').click()
    await page.getByText(/运行帧 502/).first().waitFor()
    await page.getByLabel('验证方式').selectOption('playmode')
    await page.getByLabel('测试名筛选').fill('Pickup')
    await button('运行 PlayMode 测试').click()
    await page.getByText(/声音过长/).first().waitFor()
    assert.deepEqual(events,[['capture',''],['playmode','Pickup']])
    const a=await w.send('acceptance.get',{path:w.a,id:task.id})
    assert.equal(a.files.length,2)
    assert.equal(a.files[1].summary.failed,1)
    assert.equal(a.verdict,'pending')
    for(const [label,check] of [['下载运行截图',b=>b.toString('base64')===png],['下载测试摘要 XML',b=>b.toString().includes('result="Failed"')]]){
      const [download]=await Promise.all([page.waitForEvent('download'),button(label).click()])
      assert.ok(check(await readFile(await download.path())))
    }
    await shot('editor-results')
  })
})

test('one confirmation runs only missing scopes and keeps the handwritten review through a browser reload',async t=>{
  const w=await retestFixture(t,{hold:[1,2]}),count=w.calls.length
  const actions=[],send=w.send
  w.send=async(action,p)=>{
    if(action.startsWith('correction.'))actions.push([action,p])
    return send(action,p)
  }
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:'修改茶肆入口脚本'}).first().click()
    const manual='复测后还要人工检查点击手感'
    const notes=page.getByLabel('第 3 项证据')
    const live=page.getByRole('region',{name:'补测进度'})
    await notes.fill(manual)
    await button('检查环境与证据').click()
    await button('确认并补测').waitFor()
    assert.ok((await page.locator('.qc-panel').innerText()).includes('可信'))
    assert.ok((await page.locator('.qc-confirm').innerText()).includes(w.path))
    assert.equal(w.starts.length,0)
    await shot('retest-confirm',page.locator('.qc-panel'))
    await button('确认并补测').click()
    await live.getByText(/unity-step-1/).first().waitFor()
    assert.deepEqual(w.starts,[retestScopes[0]])
    assert.equal(await button('确认并补测').count(),0)
    assert.ok(await notes.isDisabled())
    w.release(1)
    await live.getByText(/unity-step-2/).first().waitFor()
    const current=(await w.get()).correction
    assert.equal(current.completed.length,1)
    await page.reload()
    await button('继续上次任务').click()
    await live.getByText(/unity-step-2/).first().waitFor()
    assert.equal(await notes.inputValue(),manual)
    assert.equal(w.starts.length,2)
    assert.ok((await live.innerText()).includes('1 / 3'))
    assert.ok((await live.innerText()).includes('unity-step-1'))
    assert.ok((await live.innerText()).includes(current.runId))
    await shot('retest-in-progress',live)
    w.release(2)
    await live.getByText(/全部必测已通过/).waitFor()
    await page.getByText(/验收附件 · 3 \/ 15/).waitFor()
    assert.equal(await notes.inputValue(),manual)
    assert.equal(await button('停止补测').count(),0)
    assert.equal(actions.filter(([a])=>a==='correction.approve').length,1)
    assert.ok(actions.some(([a,p])=>a==='correction.get'&&p.runId===current.runId))
    assert.equal((await w.get()).verdict,'pending')
    assert.deepEqual(w.starts,retestScopes)
    assert.equal(w.calls.length,count)
    await page.setViewportSize({width:412,height:865})
    await shot('retest-complete-mobile',live)
    assert.equal(await live.evaluate(el=>el.scrollWidth>el.clientWidth+1),false)
  })
})

test('stopping a retest and opening a fresh plan preserves the first report and never enters repair on failure',async t=>{
  const w=await retestFixture(t,{hold:[2],failAt:3}),count=w.calls.length
  await browserStudio(t,w,async({page,button,shot})=>{
    await page.locator('.desk-open').filter({hasText:'修改茶肆入口脚本'}).first().click()
    const live=page.getByRole('region',{name:'补测进度'})
    await button('检查环境与证据').click()
    await button('确认并补测').click()
    await live.getByText(/unity-step-2/).first().waitFor()
    await button('停止补测').click()
    await live.getByText(/已停止等待/).waitFor()
    assert.match(await live.innerText(),/可能仍在运行/)
    await page.getByText(/验收附件 · 1 \/ 15/).waitFor()
    assert.equal(w.starts.length,2)
    await button('检查环境与证据').click()
    await button('确认并补测').click()
    await live.getByText(/测试失败，已保留证据/).waitFor()
    assert.match(await live.innerText(),/Tea\.Entry\.DoubleClick\(2\)/)
    assert.ok(!(await live.innerText()).includes('private diagnostic'))
    await page.getByText(/验收附件 · 2 \/ 15/).waitFor()
    assert.equal(await button('确认并纠错').count(),0)
    assert.ok(await button('确认验收').isDisabled())
    assert.deepEqual(w.starts,[retestScopes[0],retestScopes[1],retestScopes[1]])
    assert.equal(w.calls.length,count)
    await shot('retest-failed',live)
  })
})
