import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

test('rework in review keeps the effect, chooses the second clip and compares deliveries',async t=>{
  const roles=['art','audio','test'],prompt='水晶拾取 · 制作特效与音效'
  const rows=roles.map(role=>({role,task:'水晶制作 '+role,criterion:'核对 '+role,dependsOn:role==='test'?['audio']:[]}))
  let art=0,sound=0
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'水晶拾取',tasks:rows})}
    if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'已制作水晶拾取效果',reviews:roles.map(role=>({role,decision:'pass',evidence:'交付已记录'}))})}
    if(r.renderSound){
      sound++
      for(const i of [0,1])await r.renderSound({preset:'magic',seed:60+sound,level:63,pitch:i,durationMs:450+sound*50-100*i})
      return {result:sound>1?'已为 B 增加混响尾音':'A 清脆 · B 轻快'}
    }
    if(r.instructions.includes('团队的美术 Agent')){
      art++
      return {result:'~~~html\n<html><body style="background:#172338;color:white;text-align:center"><h1>✦</h1></body></html>\n~~~'}
    }
    return {result:'已复查 WAV'}
  }})
  await w.open(w.a)
  const plan=await w.done(await w.send('start',{path:w.a,role:'lead',plan:true,prompt})),s=await w.send('state')
  const root=await w.done(await w.send('dispatch.approve',{path:w.a,id:plan.id,version:plan.dispatch.version,approved:true,
    parallel:false,contextToken:s.context.token,revisions:Object.fromEntries(Object.entries(s.agents).map(([k,v])=>[k,v.revision])),
    tasks:rows.map(r=>({...r,access:'read',...(r.role==='audio'&&{renderAudio:true})}))}))
  const before=await w.send('detail',{id:root.id})
  await browserStudio(t,w,async({page,shot,button})=>{
    await page.locator('.list button').filter({hasText:prompt}).first().click()
    await button('待验收').first().click()
    await button('定向返工').click()
    await page.getByLabel('音效处理方式').selectOption('revise')
    await page.getByLabel('基于音效版本').selectOption('1')
    await page.getByLabel('音效修改意见').fill('保留 B 的起音，尾音再空灵一点')
    await page.getByLabel('测试处理方式').selectOption('retest')
    await page.getByLabel('测试复验要求').fill('检查 WAV 头、时长和音量')
    await shot('rework-form')
    await button('一键返工').click()
    await page.getByText('第 2 版 · '+prompt,{exact:true}).first().waitFor()
    await button('待验收').first().click()
    await button('版本对比').click()
    const panel=page.locator('.rw-compare')
    await panel.locator('.rv-media').nth(1).waitFor()
    await panel.getByRole('button',{name:'试听',exact:true}).nth(3).waitFor()
    assert.equal(await panel.getByRole('button',{name:'试听',exact:true}).count(),4)
    assert.ok(await panel.locator('.rv-media').first().evaluate(m=>
      m.querySelector('.rv-start').getBoundingClientRect().bottom<=m.querySelector('.rv-sounds').getBoundingClientRect().top))
    assert.equal(await panel.locator('iframe').count(),0)
    await shot('rework-compare')
    await page.setViewportSize({width:390,height:844})
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    assert.equal(art,1)
    assert.equal(sound,2)
    assert.deepEqual(await w.send('detail',{id:root.id}),before)
  })
})
