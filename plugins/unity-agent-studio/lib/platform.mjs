import { accessSync, constants, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'

const native = {platform:process.platform, arch:process.arch, home:homedir(), env:process.env}
const paths = os => os.platform === 'win32' ? win32 : posix
const absolute = (os, value) => typeof value === 'string' && !/[\x00-\x1f\x7f]/.test(value)
  && !/^[\\/]{2}/.test(value) && (os.platform === 'win32'
    ? /^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':') : posix.isAbsolute(value))
const brew = os => os.arch === 'arm64' ? ['/opt/homebrew/bin','/usr/local/bin'] : ['/usr/local/bin','/opt/homebrew/bin']
function runnable(file) {
  try {
    if (!statSync(file).isFile()) return false
    accessSync(file, constants.X_OK)
    return true
  } catch { return false }
}

export function dataDirectory(os = native) {
  const {env,home,platform} = os, p = paths(os)
  // Retain the location used by earlier versions, including manual Mac installs.
  const local = platform === 'win32' && env.LOCALAPPDATA
  return env.UNITY_STUDIO_DATA_DIR || p.join(local || p.join(home,'.local','share'),'UnityAgentStudio')
}

export function projectInput(input, os = native) {
  const raw = typeof input === 'string' ? input.trim().replace(/^"(.+)"$/, '$1') : ''
  return os.platform === 'darwin' && raw.startsWith('~/') ? posix.join(os.home,raw.slice(2)) : raw
}

// The Unity CLI is distinct from the Editor. Never search cwd or the project's PATH for unity.
export function unityCandidates(os = native) {
  const {env,platform,home} = os, p = paths(os)
  const win = platform === 'win32', bin = win ? 'unity.exe' : 'unity'
  if (env.UNITY_CLI_HOME) return absolute(os,env.UNITY_CLI_HOME) ? [p.join(env.UNITY_CLI_HOME,'bin',bin)] : []
  if (win) return absolute(os,env.LOCALAPPDATA) ? [p.join(env.LOCALAPPDATA,'Unity','bin',bin)] : []
  if (!absolute(os,home)) return []
  const local = p.join(home,'.local','bin',bin)
  if (platform === 'darwin') return [p.join(home,'.unity','bin',bin),...brew(os).map(dir=>p.join(dir,bin)),local]
  return [local,p.join(home,'.unity','bin',bin)]
}

export function resolveUnity(os = native, usable = runnable) {
  return unityCandidates(os).find(usable) || ''
}

export function codexCandidates(os = native) {
  const {platform,arch,env,home} = os, p = paths(os)
  const win = platform === 'win32', name = win ? 'codex.exe' : 'codex'
  const candidates = [env.CODEX_APP_RUNTIME_CLI_PATH]
  for (const raw of (env.PATH || '').split(p.delimiter)) {
    const dir = raw.replace(/^"|"$/g,'')
    if (!absolute(os,dir)) continue
    candidates.push(p.join(dir,name))
    if (win) {
      // Prefer the executable inside the npm package over cmd/PowerShell shims.
      const chip = arch === 'arm64' ? 'aarch64' : 'x86_64'
      const pkg = 'codex-win32-' + arch, root = p.join(dir,'node_modules','@openai')
      for (const base of [p.join(root,'codex','node_modules','@openai',pkg),p.join(root,pkg),p.join(root,'codex')]) {
        for (const bin of ['bin','codex']) candidates.push(p.join(base,'vendor',chip+'-pc-windows-msvc',bin,name))
      }
    }
  }
  if (platform === 'darwin') {
    // Apps started from Finder may lack user shell and Homebrew directories.
    candidates.push(p.join(home,'.local/bin/codex'),p.join(home,'.codex/bin/codex'),
      ...brew(os).map(dir=>p.join(dir,name)), '/Applications/Codex.app/Contents/Resources/codex')
  }
  return [...new Set(candidates.filter(file=>absolute(os,file) && (!win || /\.exe$/i.test(file))))]
}

export function executable(os = native, usable = runnable) {
  const file = codexCandidates(os).find(usable)
  if (!file) throw new Error('未找到可运行的 Codex CLI。请检查安装与 PATH，重新打开工作台。')
  return file
}
