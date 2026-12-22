import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createContext } from '../lib/context.mjs'

const empty = { revision: 0, entries: [], rules: '' }
const blank = { revision: 0, count: 0, enabled: 0, hasRules: false }
const entry = { id: 'item_1-A', title: '角色技能', body: '冷却反馈\n\t不重复触发。', enabled: true }
const input = { revision: 0, entries: [entry, { ...entry, id: '2', enabled: false }], rules: '保留 .meta\r\n\t只改脚本。' }

function projects(dir) {
  const a = join(dir, '项目 A', 'Unity'), b = join(dir, "B's", 'Unity')
  for (const root of [a, b]) {
    mkdirSync(join(root, 'Assets'), { recursive: true })
    mkdirSync(join(root, 'ProjectSettings'))
    writeFileSync(join(root, 'ProjectSettings', 'ProjectVersion.txt'), 'm_EditorVersion: 6000.3.24f1\n')
  }
  return { a, b }
}

function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'studio-context-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => { db.close(); dir.remove() })
  return { ...projects(dir.path), db, store: createContext(db) }
}

function checkDocument(doc, root, expected) {
  const { revision, entries, rules } = doc
  assert.deepEqual({ revision, entries, rules }, expected)
  assert.equal(doc.storage, revision ? 'file' : 'empty')
  assert.equal(doc.root, root)
  assert.equal(doc.file, join(root, '.unity-agent', 'knowledge.json'))
  assert.equal(typeof doc.token, 'string')
  assert.ok(doc.token.length)
  assert.deepEqual(doc.issues, [])
}

function checkSummary(store, path, expected) {
  const summary = store.summary(path)
  const { revision, count, enabled, hasRules } = summary
  assert.deepEqual({ revision, count, enabled, hasRules }, expected)
  assert.equal(summary.storage, revision ? 'file' : 'empty')
  assert.equal(summary.token, store.get(path).token)
  assert.deepEqual(summary.issues, [])
  assert.ok(!('entries' in summary) && !('rules' in summary))
}

test('two projects with identical folder names keep their entries, rules and counts after reopening', () => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'studio-context-'))
  try {
    const { a, b } = projects(dir.path)
    const filename = join(dir.path, 'studio.sqlite')
    const db = new DatabaseSync(filename)
    try {
      const store = createContext(db)
      const initial = store.get(a)
      checkDocument(initial, a, empty)
      assert.deepEqual(store.summary(''), blank)
      const saved = store.save(a, { ...input, path: a, token: initial.token })
      checkDocument(saved, a, { ...input, revision: 1 })
      assert.notEqual(saved.token, initial.token)
      checkDocument(store.get(b), b, empty)
      checkSummary(store, b, blank)
      store.save(b, { ...empty, token: store.get(b).token, rules: '仅项目 B' })
    } finally { db.close() }
    const reopened = new DatabaseSync(filename)
    try {
      const store = createContext(reopened)
      checkDocument(store.get(a), a, { ...input, revision: 1 })
      checkDocument(store.get(b), b, { ...empty, rules: '仅项目 B', revision: 1 })
      checkSummary(store, a, { revision: 1, count: 2, enabled: 1, hasRules: true })
      checkSummary(store, b, { ...blank, revision: 1, hasRules: true })
    } finally { reopened.close() }
  } finally { dir.remove() }
})

test('stale inserts, edits, deletes and mismatched project paths never overwrite the current documents', t => {
  const { a, b, db, store } = fixture(t)
  const peer = createContext(db)
  const initial = peer.get(a)
  const first = store.save(a, { ...input, token: initial.token })
  assert.throws(() => peer.save(a, initial), /变更|更新/)
  const next = peer.save(a, { ...first, rules: '更新规范' })
  assert.throws(() => store.save(a, { ...first, entries: [] }), /变更|更新/)
  assert.throws(() => store.save(a, { ...next, token: first.token }), /变更|更新/)
  assert.throws(() => store.save(a, { ...next, token: undefined }))
  assert.throws(() => store.save(a, { ...next, path: b }), /项目/)
  assert.deepEqual(store.get(a), next)
  checkDocument(store.get(b), b, empty)
  const cleared = store.save(a, { ...empty, revision: next.revision, token: next.token })
  assert.equal(cleared.revision, 3)
  checkSummary(peer, a, { ...blank, revision: 3 })
  assert.throws(() => peer.save(a, { ...input, token: initial.token }), /变更|更新/)
  assert.throws(() => peer.save(a, next), /变更|更新/)
})

test('only whitelisted fields persist and read results do not alias snapshots', t => {
  const { a, db, store } = fixture(t)
  const dirty = { ...input, path: a, token: store.get(a).token, extra: 'private', entries: [{ ...entry, extra: 'private' }] }
  const saved = store.save(a, dirty)
  saved.entries[0].body = 'not persisted'
  dirty.entries[0].title = 'not persisted'
  store.get(a).entries.pop()
  checkDocument(store.get(a), a, { revision: 1, entries: [entry], rules: input.rules })
  const persisted = JSON.parse(readFileSync(saved.file, 'utf8'))
  assert.deepEqual(persisted.entries, [entry])
  assert.equal(persisted.rules, input.rules)
  assert.equal(persisted.revision, 1)
  assert.ok(!('extra' in persisted) && !('path' in persisted))
  assert.equal(db.prepare('SELECT body FROM project_context').get(), undefined)
})

test('invalid paths, malformed documents and control characters are rejected without changing revisions', t => {
  const { a, store } = fixture(t)
  const initial = store.get(a)
  const { token } = initial
  for (const path of [undefined, '', ' ', null, {}, [], a + '\0']) {
    assert.throws(() => store.get(path), /项目/)
    assert.throws(() => store.save(path, { ...input, token }), /项目/)
  }
  for (const revision of [undefined, null, '0', -1, 0.3, false, NaN, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => store.save(a, { ...input, token, revision }), /版本/)
  }
  for (const invalid of [null, [], 'x', { ...empty, rules: 9 }, { ...empty, rules: '\u007f' },
    { ...empty, rules: 'x'.repeat(8001) }, { ...empty, entries: {} }, { ...empty, entries: [entry, entry] },
    { ...empty, entries: [null] }, { ...empty, entries: Array.from({ length: 41 }, (_, i) => ({ ...entry, id: String(i) })) }
  ]) assert.throws(() => store.save(a, invalid && !Array.isArray(invalid) && typeof invalid === 'object'
    ? { ...invalid, token } : invalid))
  for (const partial of [
    { id: '' }, { id: '1 2' }, { id: 'X'.repeat(65) }, { id: 1 }, { enabled: 1 }, { enabled: undefined },
    { title: null }, { title: '  ' }, { title: 'a\nb' }, { title: 'x'.repeat(81) }, { title: '\tX' },
    { body: '\n \t' }, { body: false }, { body: 'a\0b' }, { body: 'a\u0080b' }, { body: 'x'.repeat(8001) }
  ]) assert.throws(() => store.save(a, { ...empty, token, entries: [{ ...entry, ...partial }] }))
  assert.deepEqual(store.get(a), initial)
})

test('exact limits are accepted and disabled entries still count toward the total', t => {
  const { a, b, store } = fixture(t)
  const entries = Array.from({ length: 40 }, (_, i) => ({
    id: String(i).padStart(64, 'a'), title: '名'.repeat(80), body: '字'.repeat(720), enabled: false
  }))
  const first = store.save(a, { revision: 0, token: store.get(a).token, entries, rules: '规'.repeat(8000) })
  checkSummary(store, a, { revision: 1, count: 40, enabled: 0, hasRules: true })
  entries[0].body += '字'
  assert.throws(() => store.save(a, { ...first, entries }), /32000/)
  assert.deepEqual(store.get(a), first)
  store.save(b, { ...empty, token: store.get(b).token, entries: [{ ...entry, body: '字'.repeat(8000) }] })
})
