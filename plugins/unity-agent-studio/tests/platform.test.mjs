import test from 'node:test'
import assert from 'node:assert/strict'
import { accessSync, constants, mkdtempDisposableSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unityCandidates, codexCandidates, resolveUnity, executable, projectInput, dataDirectory } from '../lib/platform.mjs'

const mac = {platform:'darwin',arch:'arm64',home:'/Users/张 三',env:{}}
const win = {platform:'win32',arch:'x64',home:'C:\\Users\\Alex',env:{LOCALAPPDATA:'C:\\Users\\Alex\\AppData\\Local'}}

test('Unity CLI uses its own install locations on both Macs, even with the minimal Finder PATH', () => {
  const apple = unityCandidates(mac)
  const intel = unityCandidates({...mac,arch:'x64'})
  assert.equal(apple[0], '/Users/张 三/.unity/bin/unity')
  assert.equal(intel[0], apple[0])
  assert.equal(apple[1], '/opt/homebrew/bin/unity')
  assert.equal(intel[1], '/usr/local/bin/unity')
  assert.equal(resolveUnity(mac, file => file==='/usr/local/bin/unity'), '/usr/local/bin/unity')
  assert.equal(resolveUnity({...mac,arch:'x64'}, file => file==='/opt/homebrew/bin/unity'), '/opt/homebrew/bin/unity')
  assert.equal(resolveUnity(mac, () => false), '')
  assert.deepEqual(unityCandidates({...mac,env:{PATH:'/tmp/game:/bin',LOCALAPPDATA:'C:\\temp'}}),apple)
  assert.deepEqual(unityCandidates({...mac,env:{UNITY_CLI_HOME:'/Volumes/Tools Set/Unity'}}),['/Volumes/Tools Set/Unity/bin/unity'])
})

test('Unity CLI keeps Windows locations and rejects relative, redirected or malformed hints', () => {
  assert.deepEqual(unityCandidates(win), ['C:\\Users\\Alex\\AppData\\Local\\Unity\\bin\\unity.exe'])
  assert.deepEqual(unityCandidates({...win,env:{UNITY_CLI_HOME:'D:\\Unity Tools'}}), ['D:\\Unity Tools\\bin\\unity.exe'])
  for (const opts of [win, mac]) for (const bad of ['.', 'bin','\\\\host\\share','//server/share','relative\\bin','/tmp/bad\n']) {
    assert.deepEqual(unityCandidates({...opts,env:{...opts.env,UNITY_CLI_HOME:bad}}),[])
  }
  assert.deepEqual(unityCandidates({...win,env:{LOCALAPPDATA:'C:relative'}}),[])
})

test('Codex supports desktop, absolute PATH, Homebrew, native CLI and Windows npm destinations', () => {
  const vars={CODEX_APP_RUNTIME_CLI_PATH:'/Applications/Codex.app/Contents/Resources/codex',PATH:'.::relative:/Volumes/Tools Set/bin'}
  const choices=codexCandidates({...mac,env:vars})
  assert.deepEqual(choices.slice(0,2),[vars.CODEX_APP_RUNTIME_CLI_PATH,'/Volumes/Tools Set/bin/codex'])
  assert.ok(choices.every(file=>file.startsWith('/')))
  assert.ok(choices.includes('/Users/张 三/.local/bin/codex'))
  assert.ok(choices.includes('/opt/homebrew/bin/codex') && choices.includes('/usr/local/bin/codex'))
  assert.equal(executable(mac, p=>p==='/opt/homebrew/bin/codex'),'/opt/homebrew/bin/codex')
  for(const arch of ['x64','arm64']) {
    const files=codexCandidates({...win,arch,env:{PATH:'C:\\Tools;.;relative',CODEX_APP_RUNTIME_CLI_PATH:'C:\\bad.cmd'}})
    assert.equal(files[0], 'C:\\Tools\\codex.exe')
    assert.ok(files.some(p=>p.includes('codex-win32-'+arch) && p.endsWith('\\codex.exe')))
    assert.ok(files.every(file=>file.startsWith('C:\\Tools\\')))
  }
  assert.throws(()=>executable(mac,()=>false),/Codex/)
})

test('Mac home expansion is limited to user input and the legacy data directory is retained', () => {
  assert.equal(projectInput('"~/Games/茶肆 Unity"',mac), '/Users/张 三/Games/茶肆 Unity')
  assert.equal(projectInput('~other/Games',mac),'~other/Games')
  assert.equal(projectInput('D:\\Game',win),'D:\\Game')
  assert.equal(dataDirectory(mac), '/Users/张 三/.local/share/UnityAgentStudio')
  assert.equal(dataDirectory(win), 'C:\\Users\\Alex\\AppData\\Local\\UnityAgentStudio')
  assert.equal(dataDirectory({...mac,env:{UNITY_STUDIO_DATA_DIR:'/Volumes/Test Data'}}),'/Volumes/Test Data')
})

test('non-executable Mac files and directories are skipped', {skip: process.platform==='win32'}, t => {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'studio tool '))
  t.after(()=>tmp.remove())
  const file=join(tmp.path,'codex')
  const system={...mac,env:{PATH:tmp.path}}
  writeFileSync(file,'#!/bin/sh\nexit 0\n',{mode:0o600})
  const check=()=>{try{return executable(system)}catch{return ''}}
  assert.notEqual(check(),file)
  chmodSync(file,0o700)
  accessSync(file,constants.X_OK)
  assert.equal(check(),file)
})
