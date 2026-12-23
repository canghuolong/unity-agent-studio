import {readFile} from 'node:fs/promises'
import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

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
    await page.locator('.list button').filter({hasText:task.prompt}).first().click()
    await button('待验收').first().click()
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
