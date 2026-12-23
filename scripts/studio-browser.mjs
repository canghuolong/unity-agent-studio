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
export async function browserStudio(t,w,fn){
  const html=new URL('../plugins/unity-agent-studio/ui/index.html',import.meta.url)
  const host=await hostLocal({dataDir:w.profile,dispatch:w.send,getHtml:()=>readFile(html,'utf8')})
  let browser
  try{
    const client=await connectLocal({dataDir:w.profile,entry:import.meta.filename})
    browser=await chromium.launch(process.env.STUDIO_CHROME_PATH?{executablePath:process.env.STUDIO_CHROME_PATH}:{channel:'chrome'})
    const page=await browser.newPage({viewport:{width:1460,height:960}})
    const external=[],errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.setDefaultTimeout(6500)
    await page.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===host.origin||['blob:','data:'].includes(url.protocol))return route.continue()
      external.push(url.origin)
      return route.abort()
    })
    const shot=async(name,el=page)=>{
      if(!process.env.STUDIO_TEST_SHOTS)return
      await page.mouse.move(1,1)
      await el.screenshot({animations:'disabled',path:join(process.env.STUDIO_TEST_SHOTS,name+'.png')})
    }
    const button=(name,root=page)=>root.getByRole('button',{name,exact:true})
    await page.goto(await client.getUrl())
    await page.locator('.brand').waitFor()
    try{await fn({page,shot,button})}catch(e){
      await shot('failure-'+t.name.replace(/[^a-z0-9]/gi,'').slice(0,20)).catch(()=>{})
      if(errors.length)console.log(errors.slice(0,2))
      throw e
    }
    assert.deepEqual(errors,[])
    assert.deepEqual(external,[])
  }finally{
    await browser?.close()
    await host.close()
  }
}
export {workspace,test,assert}
