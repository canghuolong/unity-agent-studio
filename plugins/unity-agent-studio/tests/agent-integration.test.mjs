import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { createStudio, roles } from '../lib/studio.mjs'

const branch = 'agent/local'
const profile = (changes = {}) => ({
  prompt: '只评估技能冷却时间。', model: '', effort: '', serviceTier: '', access: 'read', skills: [], mcp: [], pipeline: false, ...changes
})
const custom = (changes = {}) => profile({
  model: 'sample-model', effort: 'high', skills: ['skill-local'], mcp: ['opengame'], ...changes
})

// Use the production dispatcher, policy filter, profile resolution, task persistence
// and scheduler. No project, model, installed MCP server or real catalog is opened.
function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'uas-agent-test-'))
  const scratch = join(dir.path, 'scratch')
  const path = join(dir.path, 'Project')
  const skillPath = join(dir.path, 'private-location', 'SKILL.md')
  const env = {
    profilesRead: [], calls: [], probes: [],
    unity: { online: true, matched: true, multiple: false, detail: '模拟编辑器' },
    git: { repo: true, branch, dirty: false, files: [], writable: true },
    catalog: {
      models: [{ id: 'sample-model', label: '测试模型', efforts: ['low', 'high'], isDefault: true,
        serviceTiers: ['priority', 'ultrafast'], fastMultiplier: '1.5' }],
      skills: [{ id: 'skill-local', name: 'cooldown', label: '技能规范', description: '示例', path: skillPath }],
      mcp: [
        { name: 'unityMCP', command: 'private-command', tools: ['manage_scene'] },
        { name: 'opengame', tools: ['unapproved'] },
        { name: 'other', tools: ['unapproved'] }
      ],
      warnings: []
    }
  }
  const services = {
    check: async () => ({ available: true, version: 'fake' }),
    probe: async cwd => { env.probes.push(cwd); return { ...env.unity } },
    readPipeline: async (cwd, signal) => {
      signal.throwIfAborted()
      env.probes.push(cwd)
      if (!env.unity.online || !env.unity.matched || env.unity.multiple) throw Error('Unity CLI 无法匹配')
      return { version: '2022.3.62f3', state: 'ready', errors: 0, warnings: 3, private: 'private-command' }
    },
    findGameObjects: async (cwd, name, signal) => {
      signal.throwIfAborted()
      assert.equal(cwd, path)
      return { total: 1, items: [{ name }] }
    },
    inspect: async cwd => ({
      path: cwd, name: 'Project', version: '2022.3.62f3', forceText: true, git: { ...env.git }, unity: { ...env.unity }
    }),
    catalog: async cwd => {
      env.profilesRead.push(cwd)
      if (env.beforeCatalog) await env.beforeCatalog()
      return structuredClone(env.catalog)
    },
    projectSkills: async () => ({ skills: [], warnings: [], projectDefaultModel: env.projectModel }),
    run: async request => {
      env.calls.push(request)
      if (env.beforeResult) await env.beforeResult(request)
      return { result: '模拟答复' }
    }
  }
  let studio = createStudio(dir.path, services)
  t.after(() => { studio?.close(); dir.remove() })
  let selected=''
  const send = (action,params={}) => studio.dispatch(action,
    ['agents','agent.save','agent.reset'].includes(action)
      ? {path:selected,scope:selected?'project':'global',...params} : params)
  return {
    env, path, scratch, skillPath, send,
    connect: async () => {const result=await send('project', { path });selected=result.path;return result},
    save: (role, config, revision = 0) => send('agent.save', { role, config, revision }),
    start: (role, options = {}) => send('start', { path: '', prompt: '检查技能', role, ...options }),
    async done({ id }) {
      await tick()
      assert.equal(studio.isBusy(), false)
      return send('detail', { id })
    },
    restart() {
      studio.close()
      studio = null
      studio = createStudio(dir.path, services)
    }
  }
}

test('all eight roles persist independently across project changes and studio restarts', async t => {
  const s = fixture(t)
  const first = await s.send('agents')
  const ids = ['lead', 'design', 'architect', 'code', 'art', 'audio', 'test', 'review']
  assert.deepEqual(Object.keys(first.profiles).sort(), [...ids].sort())
  assert.deepEqual(first.profiles, first.defaults)
  const expected = {}
  for (const role of ids) {
    const config = custom({ prompt: '角色偏好 ' + role, access: role === 'code' ? 'write' : 'read' })
    const { profile: saved, agents } = await s.save(role, config)
    expected[role] = { ...config, revision: 1 }
    assert.deepEqual(saved, expected[role])
    assert.equal(agents[role].revision, 1)
  }
  await s.connect()
  s.restart()
  const state = await s.send('state')
  assert.equal(state.path, s.path)
  for (const role of ids) {
    assert.equal(state.agents[role].skills, 1)
    assert.equal(state.agents[role].revision, 1)
    assert.ok(!('prompt' in state.agents[role]))
  }
  const reopened = await s.send('agents')
  assert.deepEqual(reopened.profiles, expected)
  assert.deepEqual(reopened.defaults, first.defaults)
  assert.deepEqual(s.env.profilesRead, [s.scratch, s.scratch])
  assert.equal(s.env.calls.length, 0)
})

test('runner receives configured instructions, model, effort, skills and approved read tools only', async t => {
  const s = fixture(t)
  const { catalog } = await s.send('agents')
  assert.doesNotMatch(JSON.stringify(catalog), /private-location|private-command|manage_scene|unapproved/)
  assert.ok(!('path' in catalog.skills[0]))
  assert.deepEqual(catalog.mcp.find(m => m.name === 'other').tools, [])
  assert.ok(!catalog.mcp.some(m => m.name === 'unityMCP'))
  const config = custom({ pipeline: true, serviceTier: 'priority' })
  await s.save('test', config)
  await s.connect()
  const detail = await s.done(await s.start('test', {
    path: s.path, revisions: { test: 1 }, model: 'forged', effort: 'low', serviceTier: 'ultrafast',
    instructions: 'forged', skills: [{ path: 'forged' }], mcp: [{ name: 'other', tools: ['forged'] }]
  }))
  assert.equal(detail.status, 'done')
  const [request] = s.env.calls
  assert.equal(request.cwd, s.path)
  assert.equal(request.writable, false)
  assert.ok(request.instructions.includes(config.prompt))
  assert.match(request.instructions, /AGENTS\.md.*Git 操作和目录清理/)
  assert.doesNotMatch(request.instructions, /禁止提交/)
  assert.match(request.prompt, /检查技能/)
  assert.match(request.prompt, /2022\.3\.62f3/)
  assert.equal(request.model, config.model)
  assert.equal(request.effort, config.effort)
  assert.equal(request.serviceTier, 'priority')
  assert.deepEqual(request.skills, [{ name: 'cooldown', path: s.skillPath }])
  assert.deepEqual(request.mcp, [
    { name: 'opengame', tools: ['openmotion_list_templates', 'openmotion_get_template', 'openmotion_list_skills', 'openmotion_get_skill'] }
  ])
  assert.doesNotMatch(JSON.stringify(request), /forged|manage_scene|unapproved/)
  assert.deepEqual(detail.profile, {
    revision: 1, pipeline: true, access: 'read', model: config.model, effort: config.effort,
    serviceTier: 'priority', fastMultiplier: '1.5', skills: ['cooldown'], mcp: config.mcp
  })
  assert.doesNotMatch(JSON.stringify(detail), /private-location|private-command|forged/)
  assert.equal(s.env.probes.at(-1), s.path)
})

test('untrusted payloads cannot grant paths, MCP tools, models or writable access', async t => {
  const s = fixture(t)
  for (const change of [
    { skills: [s.skillPath] }, { skills: [{ id: 'skill-local', path: s.skillPath }] },
    { mcp: ['other'] }, { mcp: ['not-installed'] }, { mcp: [{ name: 'unityMCP', tools: ['manage_scene'] }] },
    { mcp: ['unityMCP'], access: 'isolated' }, { model: 'forged' }, { model: 'sample-model', effort: 'extreme' }
  ]) await assert.rejects(s.save('design', profile(change)), /技能|MCP|模型|推理强度/)
  const result = await s.save('design', profile({
    tools: ['manage_scene'], path: s.skillPath, writable: true, cwd: 'forged'
  }))
  assert.deepEqual(result.profile, { ...profile(), revision: 1 })
  await s.connect()
  await assert.rejects(s.start('design', { path: s.path, branch, writable: true, access: 'write' }), /写入/)
  await assert.rejects(s.start('design', { path: 'forged' }), /项目/)
  assert.equal(s.env.calls.length, 0)
})

test('write access still needs explicit confirmation, matching branch and a fresh clean project', async t => {
  const s = fixture(t)
  const input = { path: s.path, writable: true, branch }
  await s.save('review', profile({ access: 'write' }))
  await s.save('lead', profile({ access: 'write' }))
  await s.save('code', profile({ access: 'read' }))
  await s.connect()
  await assert.rejects(s.start('review', { ...input, branch: 'agent/stale' }), /写入/)
  await assert.rejects(s.start('code', input), /写入/)
  await assert.rejects(s.start('lead', { ...input, team: true }), /写入/)
  const read = await s.done(await s.start('review', { path: s.path }))
  assert.equal(read.profile.access, 'read')
  assert.equal(s.env.calls[0].writable, false)
  const write = await s.done(await s.start('review', input))
  assert.equal(write.profile.access, 'write')
  assert.equal(s.env.calls[1].writable, true)
  assert.ok(s.env.calls[1].instructions.includes(branch))
  Object.assign(s.env.git, { writable: false, dirty: true })
  const blocked = await s.done(await s.start('review', input))
  assert.equal(blocked.status, 'failed')
  assert.match(blocked.error, /状态已改变/)
  assert.equal(s.env.calls.length, 2)
})

test('isolated role runs in scratch without directly attaching the open project', async t => {
  const s = fixture(t)
  await s.connect()
  await s.save('art', profile({ access: 'isolated' }))
  const info = await s.done(await s.start('art', { path: s.path }))
  assert.equal(info.profile.access, 'isolated')
  assert.equal(s.env.calls[0].cwd, s.scratch)
  assert.doesNotMatch(s.env.calls[0].instructions, /2022\.3\.62f3/)
  assert.equal(s.env.calls[0].writable, false)
  assert.deepEqual(s.env.calls[0].mcp, [])
  await assert.rejects(s.start('art', { path: s.path, writable: true, branch }), /写入/)
  assert.equal(s.env.profilesRead.length, 0)
})

test('stale editor tabs cannot overwrite, reset or submit with a superseded configuration', async t => {
  const s = fixture(t)
  const tabA = await s.send('agents')
  const tabB = await s.send('agents')
  await s.save('test', profile(), tabA.profiles.test.revision)
  await assert.rejects(s.save('test', tabB.profiles.test, tabB.profiles.test.revision), /变更/)
  await assert.rejects(s.send('agent.reset', { role: 'test', revision: 0 }), /变更/)
  await assert.rejects(s.start('test', { revisions: { test: 0 } }), /更新/)
  const previous = Object.fromEntries(Object.keys(roles).map(role => [role, 0]))
  await assert.rejects(s.start('lead', { team: true, revisions: previous }), /更新/)
  const reset = await s.send('agent.reset', { role: 'test', revision: 1 })
  assert.deepEqual(reset.profile, { ...tabA.defaults.test, revision: 2 })
  assert.equal(s.env.calls.length, 0)
  assert.deepEqual((await s.send('state')).tasks, [])
})

test('a speed-only preference uses the default model catalog and blocks a revoked tier before starting a team', async t => {
  const s = fixture(t)
  const { agents } = await s.save('art', profile({ serviceTier: 'ultrafast' }))
  assert.equal(agents.art.serviceTier, 'ultrafast')
  assert.equal(agents.test.serviceTier, '')
  assert.deepEqual(s.env.profilesRead, [s.scratch])
  s.restart()
  s.env.catalog.models[0].serviceTiers = ['priority']
  await assert.rejects(s.start('lead', { team: true }), /速度/)
  assert.deepEqual((await s.send('state')).tasks, [])
  assert.equal(s.env.calls.length, 0)
  assert.equal((await s.send('agents')).profiles.art.serviceTier, 'ultrafast')
})

test('an attached project can override the default model without changing isolated roles or exposing unknown ids', async t => {
  const s = fixture(t)
  s.env.projectModel = 'project-model'
  s.env.catalog.models.push({ id: 'project-model', serviceTiers: ['priority'], fastMultiplier: '2', efforts: [] })
  await s.connect()
  assert.equal((await s.send('agents')).catalog.projectDefaultModel, 'project-model')
  await assert.rejects(s.save('test', profile({ serviceTier: 'ultrafast' })), /速度/)
  await s.save('test', profile({ serviceTier: 'priority' }))
  await s.save('art', profile({ serviceTier: 'ultrafast', access: 'isolated' }))
  const task = await s.done(await s.start('test', { path: s.path }))
  assert.equal(task.profile.fastMultiplier, '2')
  assert.equal(s.env.calls[0].model, '')
  s.env.projectModel = 'unknown-private-model'
  assert.equal((await s.send('agents')).catalog.projectDefaultModel, null)
  await assert.rejects(s.start('test', { path: s.path }), /速度/)
  const isolated = await s.done(await s.start('art', { path: s.path }))
  assert.equal(isolated.profile.serviceTier, 'ultrafast')
  assert.equal(s.env.calls[1].cwd, s.scratch)
})

test('refresh revokes missing models, efforts, skills and MCP without creating partial teams', async t => {
  const s = fixture(t)
  await s.save('review', custom())
  const installed = structuredClone(s.env.catalog)
  for (const [remove, expected] of [
    [c => { c.models = [] }, /模型/],
    [c => { c.models[0].efforts = ['low'] }, /推理强度/],
    [c => { c.skills = [] }, /技能/],
    [c => { c.mcp = [] }, /MCP/]
  ]) {
    s.env.catalog = structuredClone(installed)
    remove(s.env.catalog)
    await s.send('agents', { refresh: true })
    await assert.rejects(s.start('review'), expected)
    await assert.rejects(s.start('lead', { team: true }), expected)
  }
  assert.deepEqual((await s.send('state')).tasks, [])
  assert.equal(s.env.calls.length, 0)
  s.env.catalog = installed
  await s.send('agents', { refresh: true })
  assert.equal((await s.done(await s.start('review'))).status, 'done')
})

test('a fixed team skips unavailable architect skills and models', async t => {
  const s = fixture(t)
  await s.save('architect', custom())
  s.env.catalog.models = []
  await s.send('agents', { refresh: true })
  await assert.rejects(s.start('architect', { prompt: '分析公共接口' }), /模型/)
  const team = await s.done(await s.start('lead', { team: true }))
  assert.equal(team.status, 'done')
  assert.equal(s.env.calls.length, 7)
  assert.ok(s.env.calls.every(call => !call.writable && !call.fullAccess))
})

test('a failed catalog refresh does not silently reuse the last granted tools', async t => {
  const s = fixture(t)
  await s.save('art', profile({ mcp: ['opengame'] }))
  s.env.beforeCatalog = async () => { throw new Error('private-command') }
  const response = await s.send('agents', { refresh: true })
  assert.ok(response.catalog.warnings.length)
  assert.doesNotMatch(JSON.stringify(response), /private-command/)
  await assert.rejects(s.start('art'), /MCP/)
  assert.equal(s.env.calls.length, 0)
  assert.equal((await s.done(await s.start('code'))).status, 'done')
})

test('Unity CLI is blocked without a project or without one unique, matching editor', async t => {
  const s = fixture(t)
  await s.save('test', profile({ pipeline: true }))
  await assert.rejects(s.start('test'), /连接项目/)
  await assert.rejects(s.start('lead', { team: true }), /连接项目/)
  await s.connect()
  for (const invalid of [{ online: false }, { matched: false }, { multiple: true }]) {
    s.env.unity = { online: true, matched: true, multiple: false, ...invalid }
    const failed = await s.done(await s.start('test', { path: s.path }))
    assert.equal(failed.status, 'failed')
    assert.match(failed.error, /Unity CLI/)
  }
  assert.equal(s.env.calls.length, 0)
  s.env.unity = { online: true, matched: true, multiple: false }
  const result = await s.done(await s.start('test', { path: s.path }))
  assert.equal(result.status, 'done')
  assert.equal(s.env.calls.length, 1)
  assert.deepEqual(s.env.calls[0].mcp, [])
  assert.equal(s.env.profilesRead.length, 0)
})

test('Pipeline only sends selected console fields and scopes live queries to the current project', async t => {
  const s=fixture(t)
  await s.connect()
  await s.save('code',profile({pipeline:true}))
  s.env.beforeResult=async request=>{
    assert.deepEqual(await request.pipeline('unity_console_status',{}),{version:'2022.3.62f3',state:'ready',errors:0,warnings:3})
    assert.deepEqual(await request.pipeline('unity_find_gameobjects',{name:'My Camera'}),{total:1,items:[{name:'My Camera'}]})
    await assert.rejects(request.pipeline('unity_eval',{}), /不支持/)
  }
  const task=await s.done(await s.start('code',{path:s.path}))
  assert.equal(task.status,'done')
  assert.ok(task.logs.some(x=>x.text.includes('错误 0 · 警告 3')))
  assert.match(s.env.calls[0].instructions, /"warnings":3/)
  assert.doesNotMatch(JSON.stringify(s.env.calls), /private-command/)
  s.env.beforeResult=null
  await s.done(await s.start('design',{path:s.path,pipeline:true}))
  assert.equal(s.env.calls[1].pipeline,undefined)
})

test('a team snapshots all participants at start, including the final lead turn', async t => {
  const s = fixture(t)
  const gate = Promise.withResolvers()
  s.env.beforeResult = async () => { if (s.env.calls.length === 1) await gate.promise }
  await s.save('lead', profile({ prompt: '旧版主控', serviceTier: 'default' }))
  await s.save('code', custom({ prompt: '旧版程序', access: 'write', serviceTier: 'ultrafast' }))
  await s.connect()
  const input = { team: true, path: s.path }
  const first = await s.start('lead', input)
  assert.equal(s.env.calls.length, 1)
  await s.save('lead', profile({ prompt: '新版主控' }), 1)
  await s.save('code', profile({ prompt: '新版程序', access: 'isolated' }), 1)
  gate.resolve()
  const result = await s.done(first)
  assert.equal(result.profile.revision, 1)
  assert.equal(s.env.calls.length, 7)
  assert.deepEqual(s.env.calls.map(call => call.serviceTier), ['default', '', '', 'ultrafast', '', '', 'default'])
  assert.equal(result.profile.serviceTier, 'default')
  for (const i of [0, 6]) assert.match(s.env.calls[i].instructions, /旧版主控/)
  const old = s.env.calls[3]
  assert.match(old.instructions, /旧版程序/)
  assert.equal(old.cwd, s.path)
  assert.equal(old.model, 'sample-model')
  assert.equal(old.skills[0].path, s.skillPath)
  assert.equal(old.mcp[0].name, 'opengame')
  assert.ok(s.env.calls.every(call => !call.writable))
  const next = await s.done(await s.start('lead', input))
  assert.equal(next.profile.revision, 2)
  assert.equal(s.env.calls.length, 14)
  assert.ok(s.env.calls.slice(7).every(call => call.serviceTier === ''))
  for (const i of [7, 13]) assert.match(s.env.calls[i].instructions, /新版主控/)
  const fresh = s.env.calls[10]
  assert.match(fresh.instructions, /新版程序/)
  assert.equal(fresh.model, '')
  assert.deepEqual(fresh.skills, [])
  assert.deepEqual(fresh.mcp, [])
  assert.equal(fresh.cwd, s.scratch)
  assert.equal((await s.send('detail', first)).profile.revision, 1)
})

test('edits racing with catalog discovery cannot switch a pending task to a different profile', async t => {
  const s = fixture(t)
  await s.save('code', custom())
  s.restart()
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  s.env.beforeCatalog = async () => { started.resolve(); await release.promise }
  const starting = s.start('code')
  await started.promise
  await s.save('code', profile(), 1)
  release.resolve()
  await assert.rejects(starting, /更新/)
  assert.equal(s.env.calls.length, 0)
  assert.deepEqual((await s.send('state')).tasks, [])
})
