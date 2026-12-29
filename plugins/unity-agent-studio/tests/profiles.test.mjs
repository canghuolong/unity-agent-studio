import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createProfiles } from '../lib/profiles.mjs'

const roles = { lead: '拆解任务。', code: '实现功能。', art: '规划美术。', review: '审查代码。' }
const empty = { models: [], skills: [], mcp: [] }
const catalog = () => ({
  models: [{ id: 'dev', label: '示例模型', efforts: ['low', 'high'] }],
  skills: [{ id: 's1', name: 'read-playbook', label: '规范', description: '本地示例', path: '/mock/规范/SKILL.md' }],
  mcp: [{ name: 'opengame', tools: ['read_console', 'get_status'], internal: '不对外提供' }]
})
const choice = () => ({
  prompt: '按优先级审查。', model: 'dev', effort: 'high', serviceTier: '', skills: ['s1'], mcp: ['opengame'], access: 'read', pipeline: false
})

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  return { db, store: createProfiles(db, roles) }
}

test('offline defaults do not need a catalog and all returned lists are independent', t => {
  const { store } = fixture(t)
  const defaults = store.defaults()
  assert.deepEqual(store.all(), defaults)
  assert.deepEqual(Object.keys(defaults), Object.keys(roles))
  for (const role of Object.keys(roles)) {
    assert.deepEqual(store.resolve(role, empty), {
      prompt: roles[role], model: '', effort: '', serviceTier: '', skills: [], mcp: [], pipeline: false,
      access: role === 'code' ? 'write' : 'read', revision: 0
    })
  }
  defaults.code.skills.push('s1')
  defaults.code.prompt = '不应保存'
  assert.deepEqual(store.defaults().code.skills, [])
  assert.equal(store.all().code.prompt, roles.code)
  assert.deepEqual(store.resolve('code'), store.defaults().code)
})

test('architect profiles ignore stale write grants and retain independent model settings',t=>{
  const {db}=fixture(t)
  const upgraded={...roles,architect:'架构师。分析设计。'}
  db.prepare('INSERT INTO role_profiles VALUES (?,?,?)').run('architect',4,JSON.stringify({...choice(),access:'full'}))
  const global=createProfiles(db,upgraded)
  const project=createProfiles(db,upgraded,'/game')
  for(const scope of [global,project]){
    assert.deepEqual(scope.all().architect,{...choice(),revision:4})
    assert.equal(scope.resolve('architect',catalog()).access,'read')
    assert.equal(scope.all().code.access,'write')
    assert.throws(()=>scope.save('architect',{...choice(),access:'write'},4,catalog()),/只读/)
  }
  const revised={...choice(),prompt:'核对共享数据和存档',effort:'low'}
  project.save('architect',revised,4,catalog())
  assert.deepEqual(project.all().architect,{...revised,revision:5})
  assert.deepEqual(global.all().architect,{...choice(),revision:4})
  assert.equal(project.reset('architect',5).access,'read')
})

test('old profiles inherit Codex speed without a database rewrite, explicit Standard survives a restart', t => {
  const { db, store } = fixture(t)
  const { serviceTier, ...legacy } = store.defaults().code
  const body = JSON.stringify(legacy)
  db.prepare('INSERT INTO role_profiles VALUES (?,?,?)').run('code', 3, body)
  assert.equal(store.resolve('code', empty).serviceTier, '')
  assert.equal(db.prepare('SELECT body FROM role_profiles').get().body, body)
  store.save('code', { ...store.all().code, serviceTier: 'default' }, 3, empty)
  assert.equal(createProfiles(db, roles).resolve('code', empty).serviceTier, 'default')
  assert.equal(store.reset('code', 4).serviceTier, '')
})

test('accelerated tiers require the selected or default model to advertise support on save and resolve', t => {
  const { store } = fixture(t)
  const inventory = catalog()
  inventory.models[0].serviceTiers = ['priority']
  inventory.models.push({ id: 'other', isDefault: true, serviceTiers: ['ultrafast'] })
  const dev = { ...choice(), serviceTier: 'priority' }
  const auto = { ...store.defaults().art, serviceTier: 'ultrafast' }
  for (const tier of ['fast', 'ultrafast', 'flex', null, 1, ['priority'], {}]) {
    assert.throws(() => store.save('code', { ...dev, serviceTier: tier, serviceTiers: [tier] }, 0, inventory), /速度/)
  }
  assert.throws(() => store.save('art', { ...auto, serviceTier: 'priority' }, 0, inventory), /速度/)
  assert.throws(() => store.save('art', auto, 0, empty), /模型|速度/)
  store.save('code', dev, 0, inventory)
  store.save('art', auto, 0, inventory)
  assert.equal(store.resolve('code', inventory).serviceTier, 'priority')
  assert.equal(store.resolve('art', inventory).model, '')
  assert.equal(store.resolve('art', inventory).serviceTier, 'ultrafast')
  inventory.models[0].serviceTiers = []
  inventory.models[1].isDefault = false
  assert.throws(() => store.resolve('code', inventory), /速度/)
  assert.throws(() => store.resolve('art', inventory), /模型|速度/)
  assert.equal(store.all().art.revision, 1)
})

test('save keeps only approved fields and returns IDs, resolve supplies fresh server-side capabilities', t => {
  const { store, db } = fixture(t)
  const config = { ...choice(), revision: 0, prompt: '  按优先级审查。\n', tools: ['arbitrary'], path: '/forged/path' }
  const known = catalog()
  const saved = store.save('review', config, 0, known)
  assert.deepEqual(saved, { ...choice(), revision: 1 })
  config.skills.length = 0
  saved.skills.length = 0
  saved.mcp.length = 0
  const reopened = createProfiles(db, roles)
  assert.deepEqual(reopened.all().review, { ...choice(), revision: 1 })
  assert.equal(reopened.all().lead.revision, 0)
  known.skills[0].path = '/updated/规范/SKILL.md'
  known.mcp[0].tools = ['read_console']
  const resolved = reopened.resolve('review', known)
  assert.deepEqual(resolved, {
    ...choice(), revision: 1, skills: [{ name: 'read-playbook', path: '/updated/规范/SKILL.md' }],
    mcp: [{ name: 'opengame', tools: ['read_console'] }]
  })
  resolved.mcp[0].tools.push('unapproved')
  assert.deepEqual(known.mcp[0].tools, ['read_console'])
  const row = db.prepare('SELECT body FROM role_profiles WHERE role=?').get('review')
  assert.deepEqual(JSON.parse(row.body), choice())
})

test('optimistic locking covers first saves, stale edits and resets without locking other roles', t => {
  const { db, store } = fixture(t)
  const peer = createProfiles(db, roles)
  store.save('lead', choice(), 0, catalog())
  assert.throws(() => peer.save('lead', choice(), 0, catalog()), /已变更/)
  assert.throws(() => peer.reset('lead', 0), /已变更/)
  assert.equal(peer.save('code', choice(), 0, catalog()).revision, 1)
  const next = peer.save('lead', { ...choice(), revision: 1 }, 1, catalog())
  assert.equal(next.revision, 2)
  assert.throws(() => store.save('lead', { ...choice(), revision: 1 }, 2, catalog()), /已变更/)
  assert.throws(() => store.reset('lead', 1), /已变更/)
  const reset = store.reset('lead', 2)
  assert.deepEqual(reset, { ...store.defaults().lead, revision: 3 })
  assert.deepEqual(peer.resolve('lead', empty), reset)
  assert.throws(() => peer.save('lead', choice(), 2, catalog()), /已变更/)
  assert.equal(peer.all().code.revision, 1)
  assert.equal(store.reset('art', 0).revision, 1)
  const upgraded = createProfiles(db, { ...roles, lead: '新版默认提示词' })
  assert.equal(upgraded.all().lead.prompt, '新版默认提示词')
  assert.equal(upgraded.all().lead.revision, 3)
})

test('invalid roles, revisions and field types cannot create a profile', t => {
  const { store } = fixture(t)
  for (const role of ['constructor', '__proto__', '', 'invalid', ['code'], null]) {
    assert.throws(() => store.resolve(role, empty), /角色/)
    assert.throws(() => store.reset(role, 0), /角色/)
    assert.throws(() => store.save(role, choice(), 0, catalog()), /角色/)
  }
  for (const revision of [undefined, null, NaN, '0', 1.2, -1, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => store.save('lead', choice(), revision, catalog()), /版本/)
    assert.throws(() => store.reset('lead', revision), /版本/)
  }
  for (const input of [null, [], 3, undefined]) {
    assert.throws(() => store.save('art', input, 0, empty), /配置/)
  }
  for (const partial of [
    { prompt: '  ' }, { prompt: 'a'.repeat(6001) }, { prompt: 'a\0b' }, { prompt: 1 },
    { pipeline: 'true' }, { pipeline: 1 }, { pipeline: null }, { model: null }, { model: [] }, { effort: 1 }, { access: 'admin' }, { access: {} },
    { skills: 's1' }, { mcp: null }, { skills: [null] }, { mcp: [{ name: 'opengame' }] },
    { skills: ['s1', 's1'] }, { mcp: ['opengame', 'opengame'] },
    { skills: Array(33).fill('s1') }, { mcp: Array(33).fill('opengame') }
  ]) assert.throws(() => store.save('lead', { ...choice(), ...partial }, 0, catalog()), /[\u4e00-\u9fff]/)
  assert.deepEqual(store.all(), store.defaults())
})

test('isolated access forbids MCP and accepts offline skills, while model defaults require empty effort', t => {
  const { store } = fixture(t)
  assert.throws(() => store.save('art', { ...choice(), access: 'isolated' }, 0, catalog()), /MCP/)
  assert.throws(() => store.save('art', { ...choice(), model: '' }, 0, catalog()), /推理强度/)
  const isolated = { ...choice(), access: 'isolated', mcp: [], model: '', effort: '' }
  assert.equal(store.save('art', isolated, 0, catalog()).access, 'isolated')
  const resolved = store.resolve('art', catalog())
  assert.deepEqual(resolved.mcp, [])
  assert.equal(resolved.skills[0].name, 'read-playbook')
  const offline = { ...store.defaults().review, access: 'write', prompt: 'a'.repeat(6000) }
  assert.equal(store.save('review', offline, 0, empty).prompt.length, 6000)
  assert.equal(store.save('code', { ...choice(), effort: '' }, 0, catalog()).effort, '')
})

test('save and resolve both reject missing, ambiguous or disabled capabilities without changing the saved revision', t => {
  const { store } = fixture(t)
  store.save('code', choice(), 0, catalog())
  const mutations = [
    [c => { c.models = [] }, /模型/],
    [c => { c.models[0].efforts = ['low'] }, /推理强度/],
    [c => { c.skills[0].id = 's2' }, /技能/],
    [c => { c.skills[0].path = '' }, /技能/],
    [c => { c.skills.push(c.skills[0]) }, /技能/],
    [c => { c.mcp = [] }, /MCP/],
    [c => { c.mcp[0].approved = false }, /MCP/],
    [c => { c.mcp[0].enabled = false }, /MCP/],
    [c => { c.mcp[0].tools = [] }, /MCP/],
    [c => { c.mcp[0].tools = ['read', 'read'] }, /MCP/],
    [c => { c.mcp[0].tools = [''] }, /MCP/]
  ]
  for (const [mutate, expected] of mutations) {
    const stale = catalog()
    mutate(stale)
    assert.throws(() => store.save('code', choice(), 1, stale), expected)
    assert.throws(() => store.resolve('code', stale), expected)
  }
  assert.equal(store.all().code.revision, 1)
  assert.equal(store.resolve('code', catalog()).model, 'dev')
})

test('legacy editor opt-in maps to Pipeline without re-enabling the old server or altering other settings', t => {
  const { db, store } = fixture(t)
  const { pipeline, ...old } = choice()
  const insert = db.prepare('INSERT INTO role_profiles VALUES (?,?,?)')
  insert.run('code', 4, JSON.stringify({ ...old, mcp: ['unityMCP','opengame'] }))
  insert.run('art', 8, JSON.stringify(old))
  const migrated = store.all().code
  assert.deepEqual(migrated, { ...choice(), revision: 4, pipeline: true })
  assert.deepEqual(store.all().art, { ...choice(), revision: 8 })
  assert.equal(store.resolve('code',catalog()).pipeline,true)
  assert.equal(store.save('code', migrated, 4, catalog()).pipeline,true)
  assert.doesNotMatch(db.prepare("SELECT body FROM role_profiles WHERE role='code'").get().body, /unityMCP/)
  assert.throws(()=>store.save('lead', { ...old, mcp: ['unityMCP'] }, 0, catalog()), /CLI/)
  assert.throws(()=>store.save('lead', { ...old, mcp: [], pipeline:true, access:'isolated' }, 0, catalog()), /独立目录/)
})

test('projects with the same folder name take independent snapshots of all global roles on first use', t => {
  const { db, store } = fixture(t)
  const a = 'D:/ProjectA/Unity', b = 'D:/ProjectB/Unity'
  const first = store.save('lead', { ...choice(), pipeline: true }, 0, catalog())
  const projectA = createProfiles(db, roles, a)
  assert.deepEqual(projectA.all(), store.all())
  const second = store.save('lead', { ...choice(), prompt: '模板更新' }, 1, catalog())
  store.save('art', choice(), 0, catalog())
  const projectB = createProfiles(db, roles, b)
  assert.deepEqual(projectB.all(), store.all())
  assert.deepEqual(projectA.all().lead, first)
  assert.deepEqual(projectA.all().art, store.defaults().art)

  const peerA = createProfiles(db, roles, a)
  const edited = projectA.save('code', { ...choice(), prompt: 'A 专用' }, 0, catalog())
  assert.throws(() => peerA.reset('code', 0), /已变更/)
  assert.throws(() => peerA.save('code', choice(), 0, catalog()), /已变更/)
  const another = projectB.save('code', { ...choice(), prompt: 'B 专用' }, 0, catalog())
  const reset = projectB.reset('lead', second.revision)
  assert.deepEqual(reset, { ...store.defaults().lead, revision: second.revision + 1 })
  assert.deepEqual(store.all().lead, second)
  assert.equal(store.all().code.revision, 0)
  assert.equal(projectA.resolve('lead', catalog()).pipeline, true)
  assert.equal(projectB.resolve('lead', empty).pipeline, false)
  store.reset('lead', second.revision)
  const writes = () => db.prepare('SELECT total_changes() AS n').get().n
  const before = writes()
  const reopenedA = createProfiles(db, roles, a).all()
  const reopenedB = createProfiles(db, roles, b).all()
  assert.equal(writes(), before)
  assert.deepEqual(reopenedA.lead, first)
  assert.deepEqual(reopenedA.code, edited)
  assert.deepEqual(reopenedB.code, another)
  assert.deepEqual(reopenedB.lead, reset)
  assert.deepEqual(reopenedA.art, store.defaults().art)
})

test('a later role is initialized once without refreshing the other project roles', t => {
  const { db, store } = fixture(t)
  const original = createProfiles(db, roles, '/project').all()
  store.save('lead', choice(), 0, catalog())
  const expanded = { ...roles, test: '测试交付物。' }
  const global = createProfiles(db, expanded)
  const testRole = global.save('test', choice(), 0, catalog())
  const next = createProfiles(db, expanded, '/project')
  assert.deepEqual(next.all(), { ...original, test: testRole })
  global.reset('test', testRole.revision)
  assert.deepEqual(createProfiles(db, expanded, '/project').all(), { ...original, test: testRole })
})

test('a pre-existing global database seeds project roles without rewriting templates, preferences or history', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE role_profiles(role TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0), body TEXT);
    CREATE TABLE prefs(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO prefs VALUES ('project','D:/Old/Unity');
    CREATE TABLE tasks(id TEXT PRIMARY KEY, project TEXT, created INTEGER, body TEXT);
    INSERT INTO tasks VALUES ('task1','D:/Old/Unity',1,'{}')`)
  const { pipeline, ...old } = choice()
  const encoded = JSON.stringify({ ...old, mcp: ['unityMCP', 'opengame'] })
  db.prepare('INSERT INTO role_profiles VALUES (?,?,?)').run('review', 7, encoded)
  const original = createProfiles(db, roles, 'D:/Old/Unity')
  assert.deepEqual(original.all().review, { ...choice(), pipeline: true, revision: 7 })
  original.reset('review', 7)
  assert.equal(db.prepare('SELECT body FROM role_profiles').get().body, encoded)
  assert.equal(db.prepare('SELECT id FROM tasks').get().id, 'task1')
  assert.equal(db.prepare('SELECT value FROM prefs').get().value, 'D:/Old/Unity')
  assert.equal(createProfiles(db, roles).all().review.revision, 7)
  assert.equal(createProfiles(db, roles, 'D:/Old/Unity').all().review.revision, 8)
})

test('project seeding is atomic and respects an enclosing transaction', t => {
  const { db, store } = fixture(t)
  createProfiles(db, roles, '/ready')
  db.exec(`CREATE TRIGGER stop_seeding BEFORE INSERT ON project_role_profiles
    WHEN NEW.role = 'art' BEGIN SELECT RAISE(ABORT, 'stop seeding'); END;`)
  db.exec('BEGIN')
  store.save('code', choice(), 0, catalog())
  assert.throws(() => createProfiles(db, roles, '/broken'), /stop seeding/)
  assert.equal(db.prepare("SELECT count(*) n FROM project_role_profiles WHERE project='/broken'").get().n, 0)
  assert.equal(store.all().code.revision, 1)
  db.exec('DROP TRIGGER stop_seeding')
  const nested = createProfiles(db, roles, '/nested')
  assert.deepEqual(nested.all(), store.all())
  db.exec('ROLLBACK')
  assert.equal(db.prepare("SELECT count(*) n FROM project_role_profiles WHERE project='/nested'").get().n, 0)
  assert.equal(store.all().code.revision, 0)
})

test('invalid project keys cannot fall back to global templates', t => {
  const { db } = fixture(t)
  for (const bad of [null, false, [], {}, ' ', 'p\0x']) {
    assert.throws(() => createProfiles(db, roles, bad), /项目/)
  }
})
