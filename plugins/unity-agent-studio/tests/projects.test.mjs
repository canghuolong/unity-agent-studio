import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as tick } from 'node:timers/promises'
import { createStudio } from '../lib/studio.mjs'

const branch = 'agent/sandbox'
const settings = (prompt, access = 'read') => ({
  prompt, access, model: '', effort: '', mcp: [], skills: [], pipeline: false
})
const docs = (label, revision = 0) => ({
  revision, rules: label + '_RULES',
  entries: [
    { id: 'note', title: '系统设计', body: label + '_REFERENCE', enabled: true },
    { id: 'hidden', title: '未核对', body: label + '_DISABLED', enabled: false }
  ]
})
const submitted = call => [call.instructions, call.prompt].join('\n')

// Neither directory is a real project. A real SQLite database is retained across
// restarts, while all editor, project, tool discovery and model calls are fakes.
function fixture(t, seed) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'uas-projects-'))
  const a = join(dir.path, '第一个', 'Unity'), b = join(dir.path, '第二个', 'Unity')
  for (const root of [a, b]) {
    mkdirSync(join(root, 'Assets'), { recursive: true })
    mkdirSync(join(root, 'ProjectSettings'))
    writeFileSync(join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.24f1\n')
    mkdirSync(join(root, 'docs'))
  }
  const calls = [], hooks = {}
  const services = {
    check: async () => ({ available: true }),
    probe: async () => ({ online: false, matched: false }),
    inspect: async path => {
      if (path !== a && path !== b) throw Error('工程不存在')
      return {
        path, name: 'Unity', version: path === a ? '6000.3.27f1' : '2022.3.62f3',
        forceText: true, git: { branch, repo: true, writable: true, dirty: false, files: [] },
        unity: { online: false, matched: false }
      }
    },
    catalog: async () => {
      await hooks.list?.()
      return { skills: [], mcp: [], models: [{ id: 'mock', efforts: [] }], warnings: [] }
    },
    run: async request => {
      calls.push(request)
      await hooks.run?.()
      return { result: '模拟答复' }
    }
  }
  if (seed) {
    const db = new DatabaseSync(join(dir.path, 'studio.sqlite'))
    try { seed(db, a, b) } finally { db.close() }
  }
  let app = createStudio(dir.path, services)
  t.after(() => { app?.close(); dir.remove() })
  const send = (...args) => app.dispatch(...args)
  return {
    a, b, calls, hooks, send,
    state: () => send('state'),
    open: (path, from) => send('project', { path, from }),
    get: path => send('context.get', { path }),
    put: async (path, label, revision) => send('context.save', {
      path, ...docs(label, revision), token: (await send('state')).context.token
    }),
    code: async (path, scope = 'project') => (await send('agents', { path, scope })).profiles.code,
    save: (path, scope, config, revision = 0) => send('agent.save', { path, scope, role: 'code', config, revision }),
    start: (path, options) => send('start', { path, prompt: '分析项目', role: 'code', ...options }),
    async done(task) {
      await tick()
      assert.equal(app.isBusy(), false)
      const detail = await send('detail', task)
      assert.equal(detail.status, 'done', detail.error)
      return detail
    },
    restart() {
      app.close()
      app = null
      app = createStudio(dir.path, services)
    }
  }
}

test('v1.1 data retains global templates, last selection and per-project task history', async t => {
  const s = fixture(t, (db, a, b) => {
    db.exec("CREATE TABLE prefs(key TEXT PRIMARY KEY, value TEXT); " +
      "CREATE TABLE tasks(id TEXT PRIMARY KEY, project TEXT, created INTEGER, body TEXT); " +
      "CREATE TABLE role_profiles(role TEXT PRIMARY KEY, revision INTEGER NOT NULL, body TEXT)")
    db.prepare("INSERT INTO prefs VALUES ('project',?)").run(a)
    db.prepare("INSERT INTO role_profiles VALUES ('code',5,?)").run(JSON.stringify(settings('PREVIOUS')))
    for (const [id, path] of [['oldA', a], ['oldB', b]]) {
      const row = { id, path, created: 1, updated: 1, role: 'code', prompt: id, status: 'done', result: id }
      db.prepare('INSERT INTO tasks VALUES (?,?,1,?)').run(id, path, JSON.stringify(row))
    }
  })
  const state = await s.state()
  assert.equal(state.path, s.a)
  assert.deepEqual(state.tasks.map(row => row.id), ['oldA'])
  assert.deepEqual(new Set(state.projects.map(row => row.path)), new Set([s.a, s.b]))
  assert.equal((await s.code(s.a, 'global')).prompt, 'PREVIOUS')
  assert.equal((await s.code(s.a)).prompt, 'PREVIOUS')
  await s.save(s.a, 'global', settings('NEW_TEMPLATE'), 5)
  await s.open(s.b)
  assert.equal((await s.code(s.b)).prompt, 'PREVIOUS')
  assert.equal((await s.send('detail', { id: 'oldB' })).result, 'oldB')
  await assert.rejects(s.send('detail', { id: 'oldA' }))
})

test('first connection copies templates once, project edits and resets never update another scope', async t => {
  const s = fixture(t)
  await s.save('', 'global', settings('GLOBAL_1'))
  await s.open(s.a)
  const first = await s.code(s.a)
  assert.equal(first.prompt, 'GLOBAL_1')
  const latest = await s.save(s.a, 'global', settings('GLOBAL_2'), 1)
  assert.equal((await s.code(s.a)).prompt, 'GLOBAL_1')
  assert.equal((await s.state()).templates.code.revision, latest.profile.revision)
  const a = await s.save(s.a, 'project', settings('PROJECT_A', 'isolated'), first.revision)
  await s.open(s.b)
  const b = await s.code(s.b)
  assert.equal(b.prompt, 'GLOBAL_2')
  await s.save(s.b, 'project', settings('PROJECT_B'), b.revision)
  await s.open(s.a)
  assert.deepEqual(await s.code(s.a), a.profile)
  assert.equal((await s.state()).agents.code.access, 'isolated')
  await s.send('agent.reset', { path: s.a, scope: 'project', role: 'code', revision: a.profile.revision })
  assert.notEqual((await s.code(s.a)).prompt, 'PROJECT_A')
  await s.open(s.b)
  assert.equal((await s.code(s.b)).prompt, 'PROJECT_B')
  assert.equal((await s.code(s.b, 'global')).prompt, 'GLOBAL_2')
  await s.open('')
  await s.done(await s.start(''))
  assert.match(submitted(s.calls.at(-1)), /GLOBAL_2/)
})

test('same-name projects retain distinct context, roles, tasks and selection after restart or failed switch', async t => {
  const s = fixture(t)
  await s.open(s.a)
  await s.save(s.a, 'project', settings('ROLE_A'))
  const docsA = await s.put(s.a, 'ALPHA')
  const first = await s.done(await s.start(s.a))
  const b = await s.open(s.b, s.a)
  assert.deepEqual(b.tasks, [])
  assert.deepEqual((await s.get(s.b)).entries, [])
  await assert.rejects(s.send('detail', { id: first.id }))
  await s.save(s.b, 'project', settings('ROLE_B', 'write'))
  const docsB = await s.put(s.b, 'BETA')
  const second = await s.done(await s.start(s.b, { writable: true, branch }))
  assert.deepEqual(second.context, { revision: docsB.revision, enabled: 1, hasRules: true })
  assert.doesNotMatch(JSON.stringify(second), /ALPHA_|BETA_/)
  const [callA, callB] = s.calls
  assert.equal(callA.cwd, s.a)
  assert.equal(callB.cwd, s.b)
  assert.equal(callB.writable, true)
  assert.match(submitted(callA), /ROLE_A/)
  assert.match(submitted(callA), /ALPHA_RULES/)
  assert.doesNotMatch(callA.instructions, /ALPHA_RULES|ALPHA_REFERENCE/)
  assert.match(submitted(callA), /ALPHA_REFERENCE/)
  assert.doesNotMatch(submitted(callA), /DISABLED/)
  assert.match(submitted(callB), /ROLE_B/)
  assert.match(submitted(callB), /BETA_RULES/)
  assert.match(submitted(callB), /BETA_REFERENCE/)
  assert.doesNotMatch(submitted(callB), /ALPHA|ROLE_A|DISABLED/)
  await assert.rejects(s.open(join(s.b, 'missing'), s.b))
  assert.equal((await s.state()).path, s.b)
  s.restart()
  const state = await s.state()
  assert.equal(state.path, s.b)
  assert.equal(state.context.enabled, 1)
  assert.equal(state.context.count, 2)
  assert.equal(state.context.hasRules, true)
  assert.equal(state.context.revision, docsB.revision)
  assert.deepEqual(state.tasks.map(row => row.id), [second.id])
  assert.equal(state.projects.length, 2)
  assert.ok(state.projects.every(project => project.taskCount === 1))
  assert.doesNotMatch(JSON.stringify(state), /ALPHA_|BETA_|ROLE_A|ROLE_B/)
  assert.deepEqual(await s.get(s.b), docsB)
  assert.equal((await s.code(s.b)).prompt, 'ROLE_B')
  const back = await s.open(s.a, s.b)
  assert.deepEqual(back.tasks.map(row => row.id), [first.id])
  assert.deepEqual(await s.get(s.a), docsA)
  assert.equal((await s.code(s.a)).prompt, 'ROLE_A')
  await assert.rejects(s.send('detail', { id: second.id }))
})

test('stale windows cannot read, reset or write the wrong project even with matching revisions', async t => {
  const s = fixture(t)
  await assert.rejects(s.put('', 'BAD'))
  await s.open(s.a)
  await s.open(s.b, s.a)
  await assert.rejects(s.get(s.a))
  await assert.rejects(s.put(s.a, 'BAD'))
  await assert.rejects(s.code(s.a))
  await assert.rejects(s.save(s.a, 'project', settings('BAD')))
  await assert.rejects(s.save(s.a, 'global', settings('BAD')))
  await assert.rejects(s.send('agent.reset', { path: s.a, scope: 'project', role: 'code', revision: 0 }))
  await assert.rejects(s.open('', s.a))
  await assert.rejects(s.start(s.a))
  const current = await s.put(s.b, 'CURRENT')
  await assert.rejects(s.put(s.b, 'BAD', 0))
  await assert.rejects(s.start(s.b, { contextRevision: 0 }))
  assert.deepEqual(await s.get(s.b), current)
  assert.notEqual((await s.code(s.b)).prompt, 'BAD')
  assert.notEqual((await s.code(s.b, 'global')).prompt, 'BAD')
  assert.deepEqual((await s.state()).tasks, [])
  assert.equal(s.calls.length, 0)
})

test('a catalog response arriving after a project switch cannot commit a pending role save', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const gate = Promise.withResolvers()
  s.hooks.list = () => gate.promise
  const saving = s.save(s.a, 'project', { ...settings('STALE'), model: 'mock' })
  await tick()
  try { await s.open(s.b, s.a) } finally { gate.resolve() }
  await assert.rejects(saving)
  assert.notEqual((await s.code(s.b)).prompt, 'STALE')
  await s.open(s.a)
  assert.notEqual((await s.code(s.a)).prompt, 'STALE')
})

test('context edited during tool discovery invalidates the pending task before the model starts', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const original = await s.put(s.a, 'OLD')
  await s.save(s.a, 'project', { ...settings('CODE'), model: 'mock' })
  s.restart()
  const gate = Promise.withResolvers()
  let waiting = false
  s.hooks.list = () => { waiting = true; return gate.promise }
  const pending = s.start(s.a, { contextRevision: original.revision })
  try {
    await tick()
    assert.ok(waiting)
    await s.put(s.a, 'NEW', original.revision)
  } finally { gate.resolve() }
  await assert.rejects(pending)
  assert.equal(s.calls.length, 0)
  assert.deepEqual((await s.state()).tasks, [])
})

test('history pages beyond the latest 100 tasks and filters by role and literal text within one project', async t => {
  const s = fixture(t, (db, a, b) => {
    db.exec('CREATE TABLE tasks(id TEXT PRIMARY KEY, project TEXT, created INTEGER, body TEXT)')
    const save = db.prepare('INSERT INTO tasks VALUES (?,?,?,?)')
    db.exec('BEGIN')
    for (let i = 0; i < 102; i++) {
      const path = i === 101 ? b : a
      const row = {
        id: 'job-' + i, path, created: i, updated: i, role: i === 1 ? 'test' : 'code',
        prompt: i < 2 || path === b ? 'SQL_% literal' : 'SQLXX literal', status: 'done', result: 'DETAIL'
      }
      save.run(row.id, path, i, JSON.stringify(row))
    }
    db.exec('COMMIT')
  })
  const state = await s.open(s.a)
  assert.equal(state.tasks.length, 100)
  assert.equal(state.projects.find(row => row.path === s.a).taskCount, 101)
  const history = opts => s.send('history', { path: s.a, ...opts })
  const first = await history()
  const second = await history({ offset: 50 })
  const third = await history({ offset: 100 })
  assert.deepEqual([first.more, second.more, third.more], [true, true, false])
  const items = [...first.items, ...second.items, ...third.items]
  assert.deepEqual(items.map(row => row.id), Array.from({ length: 101 }, (_, i) => 'job-' + (100 - i)))
  assert.ok(items.every(row => !('result' in row)))
  const match = await history({ query: ' sql_% ', role: 'code' })
  assert.deepEqual(match.items.map(row => row.id), ['job-0'])
  assert.equal((await s.send('detail', { path: s.a, id: 'job-0' })).result, 'DETAIL')
  for (const bad of [{ offset: -1 }, { offset: 0.1 }, { role: 'constructor' }, { query: [] }])
    await assert.rejects(history(bad))
  await s.open(s.b)
  await assert.rejects(history())
  await assert.rejects(s.send('detail', { path: s.a, id: 'job-101' }))
  assert.deepEqual((await s.send('history', { path: s.b })).items.map(row => row.id), ['job-101'])
})

test('isolated roles and disconnected tasks never receive project knowledge or development rules', async t => {
  const s = fixture(t)
  await s.open(s.a)
  writeFileSync(join(s.a, 'docs', 'private.md'), '# 隔离\nPRIVATE_MARKDOWN\n')
  const data = docs('PRIVATE')
  data.entries[0].sources = ['docs/private.md']
  await s.send('context.save', { path: s.a, token: (await s.get(s.a)).token, ...data })
  await s.save(s.a, 'project', settings('ISOLATED', 'isolated'))
  await s.done(await s.start(s.a))
  await s.open('')
  await s.done(await s.start(''))
  assert.match(submitted(s.calls[0]), /ISOLATED/)
  for (const call of s.calls) {
    assert.notEqual(call.cwd, s.a)
    assert.doesNotMatch(submitted(call), /PRIVATE_/)
  }
  assert.doesNotMatch(submitted(s.calls[1]), /ISOLATED/)
})

test('preview and task submission resolve current project sections without copying the source into saved knowledge or task logs', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const sources = ['docs/file.md#标题']
  const filename = join(s.a, 'docs', 'file.md')
  const render = text => '# 标题\n' + text + '\n## 子节\nCHILD_SECTION\n# 其他\nUNRELATED\n'
  writeFileSync(filename, render('SECTION_ORIGINAL'))
  writeFileSync(join(s.b, 'docs', 'file.md'), render('WRONG_PROJECT'))
  writeFileSync(join(s.a, 'docs', 'hidden.md'), 'DISABLED_MARKDOWN\n')
  await assert.rejects(s.send('context.preview', { path: s.b, sources }))
  const preview = await s.send('context.preview', { path: s.a, sources })
  assert.equal(preview.items.length, 1)
  assert.equal(preview.items[0].source, sources[0])
  assert.match(preview.items[0].text, /SECTION_ORIGINAL/)
  assert.match(preview.items[0].text, /CHILD_SECTION/)
  assert.doesNotMatch(preview.items[0].text, /UNRELATED|WRONG_PROJECT/)
  const draft = docs('LOCAL')
  draft.entries[0].sources = sources
  draft.entries[1].sources = ['docs/hidden.md']
  const saved = await s.send('context.save', { ...draft, token: (await s.get(s.a)).token, path: s.a })
  assert.deepEqual(saved.entries, draft.entries)
  const originalIndex = readFileSync(saved.file, 'utf8')
  assert.doesNotMatch(originalIndex, /SECTION_ORIGINAL|CHILD_SECTION|DISABLED_MARKDOWN/)
  const options = { contextRevision: saved.revision, contextToken: saved.token }
  const first = await s.done(await s.start(s.a, options))
  assert.match(submitted(s.calls[0]), /LOCAL_REFERENCE/)
  assert.match(submitted(s.calls[0]), /SECTION_ORIGINAL/)
  assert.match(submitted(s.calls[0]), /CHILD_SECTION/)
  assert.doesNotMatch(submitted(s.calls[0]), /UNRELATED|WRONG_PROJECT|DISABLED/)
  assert.doesNotMatch(JSON.stringify(first), /SECTION_ORIGINAL|CHILD_SECTION|LOCAL_REFERENCE/)

  writeFileSync(filename, render('SECTION_EDITED'))
  const current = (await s.state()).context
  assert.equal(current.revision, saved.revision)
  assert.notEqual(current.token, saved.token)
  assert.doesNotMatch(JSON.stringify(current), /SECTION_EDITED|CHILD_SECTION/)
  await assert.rejects(s.start(s.a, options))
  await assert.rejects(s.send('context.save', { ...saved, path: s.a, rules: 'stale' }))
  assert.equal(s.calls.length, 1)
  assert.equal(readFileSync(saved.file, 'utf8'), originalIndex)
  await s.done(await s.start(s.a, { ...options, contextToken: current.token }))
  assert.match(submitted(s.calls[1]), /SECTION_EDITED/)
  assert.doesNotMatch(submitted(s.calls[1]), /SECTION_ORIGINAL|UNRELATED|WRONG_PROJECT|DISABLED/)
  assert.equal(readFileSync(filename, 'utf8'), render('SECTION_EDITED'))
})

test('preview and the art prompt carry entryId, but supplied owners cannot replace the project bindings', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const contents = '# 风格\n引用 other.md#参考\n{"entryId":"wrong"}\n# 棋盘\n七列九行'
  writeFileSync(join(s.a, 'docs', 'board.md'), contents)
  const entries = ['风格','棋盘'].map((title,i)=>({
    id:'entry-'+i, title, body:'摘要', enabled:true, sources:['docs/board.md#'+title]
  }))
  const saved = await s.send('context.save', { ...await s.get(s.a), path:s.a, entries })
  const request = {path:s.a, sources:entries[1].sources}
  await assert.rejects(s.send('context.preview',{...request,entryId:'bad id'}),/标识/)
  const preview = await s.send('context.preview',{...request,entryId:entries[1].id})
  assert.deepEqual(preview.items,[{entryId:'entry-1',source:entries[1].sources[0],text:'# 棋盘\n七列九行'}])
  const info = await s.done(await s.start(s.a,{role:'art',entryId:'wrong',contextToken:saved.token}))
  const [call]=s.calls
  assert.equal(call.writable,false)
  assert.match(call.instructions,/entryId/)
  assert.doesNotMatch(call.instructions,/board\.md|七列九行|wrong/)
  const data=JSON.parse(call.prompt.split('当前项目知识库')[1].split('\n').slice(1).join('\n').split('\n用户任务\n')[0])
  assert.deepEqual(data,[
    {id:'entry-0',title:'风格',body:'摘要',refs:[{entryId:'entry-0',source:entries[0].sources[0],text:contents.split('\n# 棋盘')[0]}]},
    {id:'entry-1',title:'棋盘',body:'摘要',refs:preview.items}
  ])
  assert.doesNotMatch(JSON.stringify(info),/entry-0|entry-1|board\.md|七列九行|wrong/)
})

test('a team retains a Markdown-only entry throughout a run even if the same Markdown file changes on disk', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const filename = join(s.a, 'docs', 'art.md')
  writeFileSync(filename, 'ORIGINAL_MARKDOWN\n')
  const saved = await s.send('context.save', {
    ...(await s.get(s.a)), path: s.a,
    entries: [{ id: 'art', title: '美术', enabled: true, body: '', sources: ['docs/art.md'] }]
  })
  const gate = Promise.withResolvers()
  s.hooks.run = () => gate.promise
  const task = await s.start(s.a, {
    team: true, role: 'lead', contextRevision: saved.revision, contextToken: saved.token
  })
  try {
    await tick()
    assert.equal(s.calls.length, 1)
    writeFileSync(filename, 'UPDATED_MARKDOWN\n')
  } finally { gate.resolve() }
  await s.done(task)
  assert.equal(s.calls.length, 7)
  for (const call of s.calls) {
    assert.match(call.prompt,/"entryId"\s*:\s*"art"/)
    assert.match(submitted(call), /ORIGINAL_MARKDOWN/)
    assert.doesNotMatch(submitted(call), /UPDATED_MARKDOWN/)
  }
  await s.done(await s.start(s.a))
  assert.match(submitted(s.calls.at(-1)), /UPDATED_MARKDOWN/)
  assert.doesNotMatch(submitted(s.calls.at(-1)), /ORIGINAL_MARKDOWN/)
})

test('a running team uses one project snapshot through the final summary, then new tasks load edits', async t => {
  const s = fixture(t)
  await s.open(s.a)
  const before = await s.put(s.a, 'ORIGINAL')
  const gate = Promise.withResolvers()
  s.hooks.run = () => gate.promise
  const task = await s.start(s.a, { team: true, role: 'lead', contextRevision: before.revision })
  try {
    await tick()
    assert.equal(s.calls.length, 1)
    await assert.rejects(s.open(s.b))
    await s.put(s.a, 'UPDATED', before.revision)
  } finally { gate.resolve() }
  await s.done(task)
  assert.equal(s.calls.length, 7)
  for (const call of s.calls) {
    assert.match(submitted(call), /ORIGINAL_RULES/)
    assert.match(submitted(call), /ORIGINAL_REFERENCE/)
    assert.doesNotMatch(submitted(call), /UPDATED_|DISABLED/)
  }
  await s.done(await s.start(s.a))
  assert.match(submitted(s.calls.at(-1)), /UPDATED_RULES/)
  assert.match(submitted(s.calls.at(-1)), /UPDATED_REFERENCE/)
  assert.doesNotMatch(submitted(s.calls.at(-1)), /ORIGINAL_|DISABLED/)
})
