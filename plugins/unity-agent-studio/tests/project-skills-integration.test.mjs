import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { createStudio } from '../lib/studio.mjs'

function projectSkill(path, key, name) {
  const relativePath = '.agents/skills/' + name + '/SKILL.md'
  return {
    id: 'project-' + key.repeat(20), name, label: name, description: '模拟项目技能',
    source: 'project', mode: 'native', relativePath, path: join(path, relativePath)
  }
}

const ids = skills => skills.map(skill => skill.id).sort()
const config = (skills, access = 'read') => ({
  prompt: '核对工程', access, skills, model: '', effort: '', pipeline: false, mcp: []
})

// Only the disposable database is real. Neither the skill directories nor the
// projects have to exist, and no editor or model is started.
function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'uas-skill-scopes-'))
  const a = join(dir.path, '甲', 'Unity'), b = join(dir.path, '乙', 'Unity')
  const scratch = join(dir.path, 'scratch')
  const local = { id: 'skill-' + 'a'.repeat(20), name: 'check', label: '通用检查', description: '本机',
    path: join(dir.path, 'local', 'check', 'SKILL.md') }
  const native = projectSkill(a, '1', 'map')
  const lobby = projectSkill(a, '2', 'lobby')
  const other = projectSkill(b, '3', 'map')
  const inventory = new Map([[a, [native, lobby]], [b, [other]]])
  const localReads = [], scans = [], calls = [], hooks = {}
  const services = {
    check: async () => ({ available: true }),
    probe: async () => ({ online: false, matched: false }),
    inspect: async path => ({
      path, name: 'Unity', version: '6000.3.27f1', forceText: true,
      git: { branch: 'agent/mock', repo: true, writable: true, dirty: false, files: [] },
      unity: { online: false, matched: false }
    }),
    catalog: async cwd => {
      localReads.push(cwd)
      return {
        skills: [{ ...local }], warnings: [],
        mcp: [{ name: 'opengame' }], models: [{ id: 'mock', efforts: ['low'] }]
      }
    },
    projectSkills: async path => {
      scans.push(path)
      const skills = structuredClone(inventory.get(path))
      await hooks.scan?.(path)
      return { skills, warnings: path === a ? ['A_ONLY_WARNING'] : [] }
    },
    run: async request => { calls.push(request); return { result: '模拟答复' } }
  }
  let app = createStudio(dir.path, services)
  t.after(() => { app?.close(); dir.remove() })
  const send = (...args) => app.dispatch(...args)
  return {
    a, b, local, scratch, native, lobby, other, inventory, hooks, scans, localReads, calls, send,
    open: path => send('project', { path }),
    agents: (path, scope = 'project', refresh = false) => send('agents', { path, scope, refresh }),
    save: (path, config, scope = 'project', revision = 0) =>
      send('agent.save', { path, scope, role: 'code', revision, config }),
    start: (path, extra = {}) => send('start', { path, role: 'code', prompt: '检查项目', ...extra }),
    async done(task) {
      await tick()
      assert.equal(app.isBusy(), false)
      const result = await send('detail', task)
      assert.equal(result.status, 'done', result.error)
      return result
    },
    restart() {
      app.close()
      app = null
      app = createStudio(dir.path, services)
    }
  }
}

test('project and global skills coexist without exposing paths, and native execution metadata survives binding', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const { catalog } = await s.agents(s.a)
  assert.deepEqual(ids(catalog.skills), ids([s.local, s.native, s.lobby]))
  assert.ok(catalog.warnings.includes('A_ONLY_WARNING'))
  assert.ok(catalog.skills.every(item => !('path' in item)))
  for (const expected of [s.native, s.lobby]) {
    const item = catalog.skills.find(skill => skill.id === expected.id)
    assert.equal(item.source, 'project')
    assert.equal(item.mode, expected.mode)
    assert.equal(item.relativePath, expected.relativePath)
  }
  assert.deepEqual(s.localReads, [s.scratch])
  const chosen = [s.local.id, s.native.id, s.lobby.id]
  const profile = { ...config(chosen), model: 'mock', effort: 'low', mcp: ['opengame'] }
  const beforeSave = s.scans.length
  const saved = await s.save(s.a, profile)
  assert.ok(s.scans.length > beforeSave)
  assert.deepEqual(saved.profile.skills, chosen)
  const beforeStart = s.scans.length
  await s.done(await s.start(s.a, { skills: [{ path: 'forged' }] }))
  assert.ok(s.scans.length > beforeStart)
  assert.ok(s.scans.every(path => path === s.a))
  const [request] = s.calls
  assert.equal(request.cwd, s.a)
  assert.equal(request.model, 'mock')
  assert.equal(request.effort, 'low')
  assert.equal(request.mcp[0].name, 'opengame')
  assert.equal(request.skills.length, 3)
  assert.equal(request.skills.find(skill => skill.name === s.local.name).path, s.local.path)
  for (const expected of [s.native, s.lobby]) {
    const bound = request.skills.find(skill => skill.name === expected.name)
    for (const key of ['source', 'mode', 'relativePath', 'path']) assert.equal(bound[key], expected[key])
  }
})

test('template views never discover project skills and same-name projects cannot exchange bindings', async t => {
  const s = fixture(t)
  const standalone = await s.agents('', 'global')
  assert.deepEqual(ids(standalone.catalog.skills), [s.local.id])
  assert.deepEqual(s.scans, [])
  await s.save('', config([s.local.id]), 'global')
  await s.open(s.a)
  const a = await s.agents(s.a)
  const before = s.scans.length
  const global = await s.agents(s.a, 'global')
  assert.deepEqual(ids(global.catalog.skills), [s.local.id])
  assert.ok(!global.catalog.warnings.includes('A_ONLY_WARNING'))
  await assert.rejects(s.save(s.a, config([s.native.id]), 'global', global.profiles.code.revision))
  assert.equal(s.scans.length, before)
  await s.save(s.a, config([s.native.id]), 'project', a.profiles.code.revision)
  await s.open(s.b)
  const b = await s.agents(s.b)
  assert.deepEqual(ids(b.catalog.skills), ids([s.local, s.other]))
  assert.ok(!b.catalog.warnings.includes('A_ONLY_WARNING'))
  assert.deepEqual(b.profiles.code.skills, [s.local.id])
  await assert.rejects(s.save(s.b, config([s.native.id]), 'project', b.profiles.code.revision))
  await s.save(s.b, config([s.other.id]), 'project', b.profiles.code.revision)
  await s.done(await s.start(s.b))
  assert.equal(s.calls[0].skills[0].path, s.other.path)
  s.restart()
  await s.open(s.a)
  const again = await s.agents(s.a)
  assert.deepEqual(again.profiles.code.skills, [s.native.id])
  assert.deepEqual(again.templates.code.skills, [s.local.id])
  await s.done(await s.start(s.a))
  assert.equal(s.calls[1].skills[0].path, s.native.path)
})

test('isolated roles reject project skills, allow global ones and cannot override the selection at submission', async t => {
  const s = fixture(t)
  await s.open(s.a)
  for (const item of [s.native, s.lobby]) {
    await assert.rejects(s.save(s.a, config([s.local.id, item.id], 'isolated')))
  }
  await s.save(s.a, config([s.local.id], 'isolated'))
  await s.done(await s.start(s.a, { skills: [s.native.id] }))
  assert.equal(s.calls[0].cwd, s.scratch)
  assert.deepEqual(s.calls[0].skills.map(skill => skill.path), [s.local.path])
})

test('removed selections invalidate saves and solo or team runs before any task is persisted', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const chosen = config([s.native.id])
  await s.agents(s.a)
  s.inventory.set(s.a, [])
  await assert.rejects(s.save(s.a, chosen))
  s.inventory.set(s.a, [s.native])
  await s.save(s.a, chosen)
  s.inventory.set(s.a, [])
  await assert.rejects(s.start(s.a))
  await assert.rejects(s.start(s.a, { role: 'lead', team: true }))
  assert.deepEqual((await s.send('state')).tasks, [])
  assert.deepEqual(s.calls, [])
  await s.save(s.a, config([s.local.id]), 'project', 1)
  await s.done(await s.start(s.a))
  assert.equal(s.calls[0].skills[0].path, s.local.path)
})

test('a failed scan never reuses a previous project grant or disables template editing', async t => {
  const s = fixture(t)
  await s.open(s.a)
  await s.save(s.a, config([s.native.id]))
  await s.done(await s.start(s.a))
  s.hooks.scan = () => { throw Error('simulated unreadable project') }
  await assert.rejects(s.start(s.a))
  assert.equal(s.calls.length, 1)
  assert.equal((await s.send('state')).tasks.length, 1)
  const before = s.scans.length
  await s.save(s.a, config([s.local.id]), 'global')
  const global = await s.agents(s.a, 'global')
  assert.equal(s.scans.length, before)
  assert.deepEqual(global.profiles.code.skills, [s.local.id])
  assert.deepEqual(ids(global.catalog.skills), [s.local.id])
})

for (const action of ['agents', 'agent.save', 'start']) {
  test('late project skill scan cannot complete ' + action + ' in a different project', async t => {
    const s = fixture(t)
    await s.open(s.a)
    const chosen = config([s.native.id])
    if (action === 'start') await s.save(s.a, chosen)
    const gate = Promise.withResolvers()
    let scanning = false
    s.hooks.scan = async path => {
      if (path === s.a) { scanning = true; await gate.promise }
    }
    const pending = action === 'agents' ? s.agents(s.a, 'project', true)
      : action === 'agent.save' ? s.save(s.a, chosen) : s.start(s.a)
    const rejected = pending.then(() => false, () => true)
    try {
      await tick()
      assert.ok(scanning)
      await s.open(s.b)
    } finally { gate.resolve() }
    assert.ok(await rejected)
    const b = await s.agents(s.b)
    assert.deepEqual(ids(b.catalog.skills), ids([s.local, s.other]))
    assert.deepEqual(b.profiles.code.skills, [])
    assert.deepEqual((await s.send('state')).tasks, [])
    assert.deepEqual(s.calls, [])
    s.hooks.scan = null
    await s.open(s.a)
    const old = await s.agents(s.a)
    assert.deepEqual(old.profiles.code.skills, action === 'start' ? [s.native.id] : [])
  })
}
