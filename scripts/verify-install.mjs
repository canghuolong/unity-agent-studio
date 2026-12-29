// Exercise a real Codex installation without borrowing a user's configuration,
// opening a browser, starting a model turn, or writing into any Unity project.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { version, marketplace, pluginId } from './install.mjs'

const windows=process.platform==='win32'
const root=fileURLToPath(new URL('../',import.meta.url))
const remote=process.argv.includes('--github')
const tmp=mkdtempDisposableSync(join(realpathSync.native(tmpdir()),'Unity 工作台 '))
const home=join(tmp.path,'codex'), data=join(tmp.path,'data')
const env={...process.env,CODEX_HOME:home,UNITY_STUDIO_DATA_DIR:data,CI:'true',GIT_TERMINAL_PROMPT:'0',
  GCM_INTERACTIVE:'Never',UNITY_CLI_HOME:join(tmp.path,'no-editor')}
for (const k of ['OPENAI_API_KEY','CODEX_API_KEY','GITHUB_TOKEN','GH_TOKEN']) delete env[k]
const options={env,cwd:root,encoding:'utf8',windowsHide:true,timeout:150000,stdio:['pipe','pipe','pipe']}
function run(exe,args,input) {
  const expectsUrl=args.some(a=>a.endsWith('--url'))
  try { return execFileSync(exe,args,{...options,input}).trim() }
  catch (e) {
    // A one-time launch URL must never be written to a CI log.
    if (!expectsUrl) console.error(String(e.stderr||'').slice(0,500))
    throw Error('Process failed: '+exe+' ('+(e.code||e.status)+')')
  }
}
function launch(name,args) {
  if (windows) return run(join(env.SystemRoot,'System32','cmd.exe'),['/d','/c',name+'.cmd',...args])
  return run(join(root,name+'.command'),args)
}
const installArgs=remote?['--github','--json']:['--json']
let daemon
try {
  mkdirSync(home)
  mkdirSync(data)
  const before=JSON.parse(launch('安装插件',['--check',...installArgs]))
  assert.equal(before.installed,false)
  const installed=JSON.parse(run(process.execPath,['scripts/install.mjs',...installArgs]))
  assert.equal(installed.action,'installed')
  assert.equal(installed.version,version)
  assert.equal(installed.enabled,true)
  assert.equal(installed.pluginId,pluginId)
  assert.equal(JSON.parse(launch('安装插件',installArgs)).action,'current')
  console.log(process.platform,process.arch,installed.codex,remote?'GitHub':'local','installed + current',version)

  const plugin=join(home,'plugins','cache',marketplace,pluginId.split('@')[0],version)
  const server=['--disable-warning=ExperimentalWarning',join(plugin,'server.mjs')]
  daemon=spawn(process.execPath,[...server,'--daemon'],{env,cwd:plugin,windowsHide:true,stdio:'ignore'})
  const endpoint=join(data,'local-endpoint.json')
  for(let i=0;i<200 && !existsSync(endpoint) && daemon.exitCode===null;i++) await delay(50)
  assert.ok(existsSync(endpoint),'Local service failed to start')
  const request={jsonrpc:'2.0',id:1,method:'tools/call',params:{name:'unity_studio_status',
    arguments:{},_meta:{'io.modelcontextprotocol/protocolVersion':'2026-07-28'}}}
  const status=JSON.parse(run(process.execPath,server,JSON.stringify(request)+'\n')).result.structuredContent
  assert.deepEqual(Object.keys(status.roles).sort(),['architect','art','audio','code','design','lead','review','test'])
  for (const role of Object.values(status.roles)) assert.ok(Object.values(role).every(count=>count===0))
  const link=new URL(launch('打开工作台',['--url']))
  assert.ok(link.protocol==='http:' && link.hostname==='127.0.0.1' && link.hash)
  assert.equal((await (await fetch(link.origin+'/alive')).json()).version,version)
  const html=await (await fetch(link.origin)).text()
  assert.ok(html===readFileSync(join(plugin,'ui','index.html'),'utf8'),'Installed UI differs from served page')
  assert.ok(html.replaceAll('\r\n','\n')===readFileSync(join(root,'plugins','unity-agent-studio','ui','index.html'),'utf8').replaceAll('\r\n','\n'),
    'Installed UI differs from this checkout')
  assert.ok(html.includes('architect'),'Installed UI is missing the architect role')
  console.log('Verified native launchers, installed MCP, eight idle roles and loopback UI')
} finally {
  if (daemon?.pid && daemon.exitCode===null && daemon.signalCode===null) {
    const closed=once(daemon,'close')
    daemon.kill()
    await closed
  }
  tmp.remove()
}
