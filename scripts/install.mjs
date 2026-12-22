// Shared local/GitHub installer. Always use the native Codex binary with an
// argument array. Never copy credentials or edit the user's config by hand.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executable, resolveUnity } from '../plugins/unity-agent-studio/lib/platform.mjs'
import manifest from '../plugins/unity-agent-studio/plugin.json' with {type:'json'}
import catalog from '../.agents/plugins/marketplace.json' with {type:'json'}

const entry=fileURLToPath(import.meta.url)
const slug='canghuolong/unity-agent-studio'
export const github='https://github.com/'+slug+'.git'
export const version=manifest.version
export const marketplace=catalog.name
export const pluginId=manifest.name+'@'+marketplace

function local(path) {
  try { return realpathSync.native(path) } catch { return resolve(path) }
}

function sameSource(origin, remote, root) {
  if (!origin || typeof origin.source!=='string' || !origin.source) return false
  if (remote) return origin.sourceType==='git' && !origin.ref &&
    [github,github.slice(0,-4)].includes(origin.source)
  return origin.sourceType==='local' && relative(local(origin.source),local(root))===''
}

function requireSource(origin, remote, root) {
  if (!sameSource(origin,remote,root))
    throw Error('同名插件源与选定来源不一致。请用 codex plugin marketplace list --json 核对，保留原配置。')
}

function olderThanTarget(value) {
  if (!/^\d+\.\d+\.\d+$/.test(value)) return false
  const parts=value.split('.').map(Number)
  for (const [i,n] of version.split('.').map(Number).entries()) if (parts[i]!==n) return parts[i]<n
  return false
}

export function install({root,cli,remote=false,check=false}) {
  const codex=cli(['--version']).trim()
  let authenticated=true
  try { cli(['login','status']) } catch { authenticated=false }
  const source=remote?github:root
  const read=(args)=>{
    const text=cli([...args,'--json'])
    try { return JSON.parse(text) } catch { throw Error('无法读取 Codex 插件列表。请核对 CLI 版本。') }
  }
  const sources=read(['plugin','marketplace','list']).marketplaces
  if (!Array.isArray(sources)) throw Error('无法确认插件来源。')
  const matches=sources.filter(s=>s.name===marketplace)
  if (matches.length>1) throw Error('检测到多个同名来源，请先核对。')
  const market=matches[0]
  if (market) requireSource(market.marketplaceSource ?? {sourceType:'local',source:market.root},remote,root)
  const installed=()=>{
    const items=read(['plugin','list','--marketplace',marketplace]).installed
    if (!Array.isArray(items)) throw Error('无法确认插件安装状态。')
    const result=items.find(p=>p.pluginId===pluginId && p.installed)
    if (result) requireSource(result.marketplaceSource,remote,root)
    return result
  }
  const old=installed()
  const describe=(action,item)=>({action,pluginId,source,codex,authenticated,
    target:version,installed:!!item,enabled:!!item?.enabled,version:item?.version??null})
  if (check) return describe('check',old)
  if (old && !old.enabled) throw Error('工作台已被停用，请先在 Codex 中确认是否启用。')
  if (market && old?.version===version) return describe('current',old)
  if (old && !olderThanTarget(old.version)) throw Error('已安装版本更新或无法比较，请使用对应版本的安装器。')
  if (!market) cli(['plugin','marketplace','add',remote?slug:root,'--json'])
  else if (remote) cli(['plugin','marketplace','upgrade',marketplace,'--json'])
  cli(['plugin','add',pluginId,'--json'])
  const result=installed()
  if (!result?.enabled || result.version!==version) throw Error('安装验证未通过，请核对插件版本和启用状态。')
  return describe(old?'updated':'installed',result)
}

function main(args) {
  if (args.includes('--help')) {
    console.log('node scripts/install.mjs [--github] [--check] [--json]')
    return
  }
  if (args.some(x=>!['--github','--json','--check'].includes(x))) throw Error('未知参数，请查看 --help。')
  if (Number(process.versions.node.split('.')[0])<24) throw Error('需要 Node.js 24 或更新版本。')
  const binary=executable()
  const options={encoding:'utf8',windowsHide:true,shell:false,timeout:120000,maxBuffer:8*1024*1024,
    stdio:['ignore','pipe','pipe'],cwd:dirname(process.execPath)}
  try { execFileSync('git',['--version'],options) } catch { throw Error('找不到 Git，请安装并检查 PATH。') }
  const cli=parameters=>{
    try { return execFileSync(binary,parameters,options) }
    catch {
      // CLI diagnostics may include secrets or other configured sources.
      throw Error('Codex 命令失败，请检查网络、CLI 版本和来源。可单独核对 codex '+parameters.slice(0,3).join(' '))
    }
  }
  const result=install({cli,root:local(resolve(dirname(entry),'..')),remote:args.includes('--github'),check:args.includes('--check')})
  const details={...result,platform:process.platform,arch:process.arch,node:process.versions.node,unityCli:!!resolveUnity()}
  if (args.includes('--json')) return console.log(JSON.stringify(details))
  const label={check:'仅检查',updated:'已升级',current:'已是目标版本',installed:'已安装'}
  console.log('Unity Agent 工作台 · '+label[result.action]+' · '+process.platform+' '+process.arch)
  console.log('来源 '+result.source)
  console.log('版本 '+(result.version||'未安装')+' · 目标 '+version+' · '+(result.enabled?'已启用':'未启用'))
  if (!result.authenticated) console.log('未确认 Codex 登录。请本人运行 codex login，登录后再发送任务。')
  if (!details.unityCli) console.log('未检测到 Unity CLI，仍可手动连接项目和读取文件。')
  if (result.action!=='check') console.log('请在新的 Codex 本地对话中输入「打开 Unity Agent 工作台」。')
}

if (process.argv[1] && local(process.argv[1])===local(entry)) {
  try { main(process.argv.slice(2)) }
  catch (error) {
    console.error(process.argv.includes('--json')?JSON.stringify({error:error.message}):error.message)
    process.exitCode=1
  }
}
