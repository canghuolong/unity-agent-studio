import { readFile, mkdir } from 'node:fs/promises'
import {writeFileSync} from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { serveMcp } from './lib/mcp.mjs'
import { connectLocal, hostLocal } from './lib/local.mjs'

const entry = fileURLToPath(import.meta.url)
const dataDir = process.env.UNITY_STUDIO_DATA_DIR || join(process.env.LOCALAPPDATA || join(homedir(),'.local','share'),'UnityAgentStudio')
const getHtml = () => readFile(new URL('./ui/index.html',import.meta.url),'utf8')
const flag = process.argv[2]
await mkdir(dataDir,{recursive:true})
if(flag==='--daemon'){
  const {createStudio} = await import('./lib/studio.mjs')
  // Open the database lazily, after this process has won the service lock.
  let instance
  const dispatch=(...args)=>(instance??=createStudio(dataDir)).dispatch(...args)
  await hostLocal({dataDir,dispatch,getHtml,isBusy:()=>instance?.isBusy()||false})
}else{
  const connect=()=>connectLocal({entry,dataDir})
  const dispatch=async (...args)=>(await connect()).dispatch(...args)
  const getUrl=async ()=>(await connect()).getUrl()
  if(flag==='--url'||flag==='--open'){
    const url=await getUrl()
    if(flag==='--url')console.log(url)
    else {
      const app=process.platform==='win32'?join(process.env.SystemRoot,'explorer.exe'):process.platform==='darwin'?'open':'xdg-open'
      spawn(app,[url],{windowsHide:true,detached:true,stdio:'ignore'}).unref()
    }
  }else{
    await serveMcp({getHtml,dispatch,getUrl},{onClient:info=>{
      try { writeFileSync(join(dataDir,'client.json'),JSON.stringify({name:info.name,version:info.version,protocol:info.protocolVersion,ui:info.ui,at:Date.now()})) } catch {}
    }})
  }
}
