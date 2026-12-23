// Optional browser regression. Uses a temporary studio, real local CSP,
// simulated role replies and locally rendered WAVs. No Codex login required.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {join} from 'node:path'
import {readFile} from 'node:fs/promises'
import {connectLocal,hostLocal} from '../plugins/unity-agent-studio/lib/local.mjs'
import {workspace} from '../plugins/unity-agent-studio/tests/workspace.mjs'

const require=createRequire(new URL('../app-src/package.json',import.meta.url))
const modules=process.env.STUDIO_BUILD_MODULES
const {chromium}=require(modules?join(modules,'playwright-core'):'playwright-core')
const markup=html=>'~~~html\n<html>'+html+'</html>\n~~~'

test('inline review runs only on click, plays both WAVs, isolates effects and preserves drafts',async t=>{
  const prompt='验收页视听回归'
  const w=workspace(t,{run:async req=>{
    if(req.renderSound)for(const durationMs of [480,360])
      await req.renderSound({preset:'coin',seed:durationMs,level:60,pitch:0,durationMs})
    if(req.instructions.includes('团队的美术 Agent'))return {result:[
      markup('<title>闪光</title><canvas></canvas><script>document.title="绘制完成"</script>'),
      markup('<title>离线限制</title><img src="https://example.invalid/blocked.png">')
    ].join('\n')}
    return {result:'模拟交付'}
  }})
  await w.open(w.a)
  const task=await w.run({role:'lead',team:true,includeAudio:true,prompt})
  assert.equal(task.status,'done',task.error)
  const count=w.calls.length,dataDir=w.profile
  const review=()=>w.send('acceptance.get',{path:w.a,id:task.id})
  const original=await review()
  const html=new URL('../plugins/unity-agent-studio/ui/index.html',import.meta.url)
  const host=await hostLocal({dataDir,dispatch:w.send,getHtml:()=>readFile(html,'utf8')})
  let browser
  try{
    const client=await connectLocal({dataDir,entry:import.meta.filename})
    browser=await chromium.launch(process.env.STUDIO_CHROME_PATH?{executablePath:process.env.STUDIO_CHROME_PATH}:{channel:'chrome'})
    const page=await browser.newPage({viewport:{width:1280,height:900}})
    const external=[],errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===host.origin||['blob:','data:'].includes(url.protocol))return route.continue()
      external.push(url.origin)
      return route.abort()
    })
    page.setDefaultTimeout(6000)
    await page.goto(await client.getUrl())
    await page.locator('.list button').filter({hasText:prompt}).first().click()
    await page.getByRole('button',{name:'待验收',exact:true}).click()
    const panel=page.locator('.wf-review'),media=panel.locator('.rv-media')
    const button=name=>media.getByRole('button',{name,exact:true})
    const preview=media.locator('iframe')
    const draft=panel.getByLabel('第 1 项证据')
    await button('联播 B').waitFor()
    assert.equal(await preview.count(),0)
    assert.equal(await button('试听').count(),2)
    await draft.fill('刚刚核对过第一帧')
    for(const [i,key] of ['A','B'].entries()){
      const audio=media.locator('audio').nth(i)
      const ended=audio.evaluate(a=>new Promise(resolve=>a.addEventListener('ended',()=>resolve(a.duration),{once:true})),null,{timeout:5000})
      await button('联播 '+key).click()
      assert.equal(Math.round(await ended*1000),[480,360][i])
      assert.equal(await preview.getAttribute('sandbox'),'allow-scripts')
      const view=media.frameLocator('iframe').locator('body')
      assert.deepEqual(await view.evaluate(()=>[origin,document.title]),['null','绘制完成'])
    }
    await button('停止预览').click()
    assert.equal(await preview.count(),0)
    await media.getByLabel('选择特效').selectOption('1')
    await button('预览特效').click()
    await media.getByRole('alert').filter({hasText:'隔离策略'}).waitFor()
    await page.setViewportSize({width:375,height:840})
    assert(await media.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
    await page.getByRole('button',{name:'执行结果',exact:true}).click()
    assert.equal(await preview.count(),0)
    await page.getByRole('button',{name:'任务验收',exact:true}).click()
    assert.equal(await draft.inputValue(),'刚刚核对过第一帧')
    assert.deepEqual(external,[])
    assert.deepEqual(errors,[])
    assert.deepEqual(await review(),original)
    assert.equal(w.calls.length,count)
  }finally{
    await browser?.close()
    await host.close()
  }
})
