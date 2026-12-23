import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {browserStudio,workspace,test,assert} from './studio-browser.mjs'

test('rework in review keeps the effect, chooses the second clip and compares deliveries',async t=>{
  const roles=['art','audio','test'],prompt='水晶拾取 · 制作特效与音效'
  const rows=roles.map(role=>({role,task:'水晶制作 '+role,criterion:'核对 '+role,dependsOn:role==='test'?['audio']:[]}))
  let art=0,sound=0
  const w=workspace(t,{run:async r=>{
    if(r.outputSchema?.properties.tasks)return {result:JSON.stringify({summary:'水晶拾取',tasks:rows})}
    if(r.outputSchema?.properties.reviews)return {result:JSON.stringify({summary:'已制作水晶拾取效果',reviews:roles.map(role=>({role,decision:'pass',evidence:'交付已记录'}))})}
    if(r.refineSound&&!r.renderSound){
      const done=await r.refineSound({source:'audio.wav.2',startMs:144,toneHz:3840,toneDb10:-457,attackMs:16,decayMs:58,gainDb10:0})
      return {result:'精修完成 '+done.name}
    }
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
    await page.locator('.desk-open').filter({hasText:prompt}).click()
    const initialCalls=w.calls.length
    await button('基于 B 修改').click()
    const sheet=page.getByRole('dialog')
    await sheet.getByText(/第 1 版 · 音效 B/).waitFor()
    await sheet.getByLabel('修改要求').fill('仅延长尾音的听感')
    await sheet.getByLabel('修改后让测试 Agent 复验').check()
    await button('预览返工清单').click()
    await sheet.getByText('复验 · 测试 Agent',{exact:true}).waitFor()
    assert.equal(w.calls.length,initialCalls)
    await button('返回修改').click()
    assert.equal(await sheet.getByLabel('修改要求').inputValue(),'仅延长尾音的听感')
    await page.keyboard.press('Escape')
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
    await page.setViewportSize({width:1460,height:960})
    await page.keyboard.press('Escape')
    await button('定向返工').click()
    await page.getByLabel('音效处理方式').selectOption('revise')
    await page.getByLabel('音效交付来源').selectOption(root.audioSource)
    await page.getByLabel('基于音效版本').selectOption('1')
    await page.getByLabel('只精修所选 WAV').check()
    await page.getByLabel('音效修改意见').fill('保留 B 前 144 毫秒，仅在尾音叠加轻柔的泛音')
    await shot('wav-rework-form')
    await button('一键返工').click()
    await page.getByText('第 3 版 · '+prompt,{exact:true}).first().waitFor()
    await button('待验收').first().click()
    await button('版本对比').click()
    await panel.getByText('精修自 B',{exact:true}).waitFor()
    const original=panel.locator('.rw-version').first()
    const refined=panel.locator('.rw-version').last()
    assert.equal(await page.getByLabel('左侧版本').inputValue(),root.id)
    await original.getByText('精修来源',{exact:true}).waitFor()
    assert.equal(await original.getByRole('button',{name:'试听',exact:true}).count(),1)
    await button('展开其他 1 个版本',original).click()
    await button('试听',original).nth(1).waitFor()
    assert.equal(await original.getByRole('button',{name:'试听',exact:true}).count(),2)
    await button('收起其他版本',original).click()
    assert.equal(await refined.getByRole('button',{name:'试听',exact:true}).count(),1)
    assert.doesNotMatch(await refined.locator('.rv-take').innerText(),/音效 A|联播 A/)
    assert.match(await refined.locator('.rv-take').innerText(),/精修版/)
    for(const side of [original,refined]){
      assert.ok(await side.evaluate(el=>el.querySelector('.rv-sounds').getBoundingClientRect().top<el.querySelector('.rv-visual').getBoundingClientRect().top))
    }
    const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
    const download=async(container,index)=>{
      const event=page.waitForEvent('download')
      await button('下载 WAV',container).nth(index).click()
      const item=await event
      return readFile(await item.path())
    }
    const source=original.locator('.sfx-source')
    assert.match(await source.innerText(),/音效 B/)
    const left=await download(source,0),right=await download(refined,0)
    assert.equal(hash(left),root.audio[1].sha256)
    assert.notEqual(hash(right),hash(left))
    assert.deepEqual(right.subarray(0,44+144*96),left.subarray(0,44+144*96))
    const launched=await w.send('detail',{id:await page.getByLabel('右侧版本').inputValue()})
    assert.equal(launched.audio[0].sha256,hash(right))
    for(const [container,index] of [[source,0],[refined,0]]){
      await button('试听',container).nth(index).click()
      // Both decoded clips must reach their real end without playback errors.
      await container.locator('audio').nth(index).evaluate(el=>el.ended?true:new Promise((ok,fail)=>{
        el.addEventListener('ended',()=>ok(true),{once:true})
        setTimeout(()=>fail(new Error('音频播放未完成')),2500)
      }))
    }
    await shot('wav-compare')
    await page.setViewportSize({width:390,height:844})
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    await page.setViewportSize({width:1460,height:960})
    await page.keyboard.press('Escape')
    await button('工作台',page.locator('nav')).click()
    const inbox=page.locator('.desk-inbox')
    await button('基于 B 修改',inbox).click()
    await sheet.getByText(/第 1 版 · 音效 B/).waitFor()
    assert.match(await sheet.innerText(),/沿用第 3 版/)
    await page.keyboard.press('Escape')
    await button('工作记录').click()
    await button('任务验收').click()
    await button('版本对比').waitFor()
    assert.equal(await sheet.count(),0)
    await button('工作台',page.locator('nav')).click()
    await button('版本对比').click()
    await button('基于 B 修改',panel).click()
    await sheet.getByText(/第 1 版 · 音效 B/).waitFor()
    const beforeQuick=w.calls.length
    await sheet.getByLabel('修改要求').fill('保留起音，尾音空灵一些')
    await shot('quick-edit')
    await button('预览返工清单').click()
    await sheet.getByText('保留 · 美术 Agent',{exact:true}).waitFor()
    await sheet.getByText('保留 · 测试 Agent',{exact:true}).waitFor()
    assert.match(await sheet.innerText(),/精修 WAV/)
    assert.match(await sheet.innerText(),/只读项目/)
    assert.equal(w.calls.length,beforeQuick)
    await shot('quick-preview')
    await page.setViewportSize({width:390,height:844})
    assert.ok(await sheet.evaluate(el=>el.scrollWidth<=el.clientWidth+2))
    await shot('quick-preview-mobile')
    await button('一键返工').click()
    await page.getByText('第 4 版 · '+prompt,{exact:true}).first().waitFor()
    const last=await w.send('detail',{id:(await w.send('desk.list',{path:w.a})).items[0].id})
    assert.equal(last.dispatch.edition,4)
    assert.equal(last.dispatch.tasks.find(r=>r.role==='art').id,root.dispatch.tasks.find(r=>r.role==='art').id)
    assert.equal(last.dispatch.tasks.find(r=>r.role==='test').id,launched.dispatch.tasks.find(r=>r.role==='test').id)
    assert.equal(last.audio[0].refinement.sourceTaskId,root.audioSource)
    assert.equal(last.audio[0].refinement.sourceIndex,1)
    assert.equal(last.audio[0].refinement.sourceSha256,root.audio[1].sha256)
    assert.equal(last.verdict,'pending')
    assert.equal(w.calls.length,beforeQuick+2)
    assert.equal(art,1)
    assert.equal(sound,2)
    assert.deepEqual(await w.send('detail',{id:root.id}),before)
  })
})
