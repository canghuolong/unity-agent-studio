import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, mkdirSync, writeFileSync, symlinkSync, linkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeSources, resolveSources } from '../lib/markdown.mjs'

function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'studio-markdown-'))
  t.after(() => dir.remove())
  const root = join(dir.path, 'project')
  mkdirSync(join(root, 'docs'), { recursive: true })
  return { root, write: (file, data) => writeFileSync(join(root, file), data) }
}

test('references normalize separators and whitespace, preserving exact heading text and order', () => {
  assert.deepEqual(normalizeSources(), [])
  assert.deepEqual(normalizeSources([' ./docs\\设计稿.MD # 2. 标准 ', 'docs/设计稿.MD#2. 标准',
    'Guide.markdown#C#', '.unity-agent/README.md']), ['docs/设计稿.MD#2. 标准', 'Guide.markdown#C#', '.unity-agent/README.md'])
  assert.throws(() => normalizeSources(Array.from({ length: 9 }, (_, i) => i + '.md')), /8/)
  for (const sources of [null, 42, 'a.md', [null], [''], ['a.md#'], ['a.md\n#123'], ['a.md#\0']]) {
    assert.throws(() => normalizeSources(sources))
  }
})

test('only regular local Markdown references inside the project are allowed', () => {
  for (const source of ['file:///home/me/a.md', '/a.md', 'C:/a.md', 'C:README.md', '\\\\server\\a.md',
    '//server/docs/a.md', 'docs/../notes.md', 'docs\\..\\notes.md', 'docs//notes.md', 'docs/.. /notes.md',
    'docs/a.md:payload.md', 'docs/.git/config.md', '.ssh/key.md', 'secrets/production.md', 'docs/name.',
    'docs/CON.md', 'COM1.md', 'docs/file.json', 'docs/a.md.exe', 'docs/README.md#topic\r\nanything']) {
    assert.throws(() => normalizeSources([source]), Error, source)
  }
})

test('UTF-8 BOM, CRLF, ATX subheadings and both code fence forms', t => {
  const { root, write } = fixture(t)
  const section = ['  ## 2. 色板与文字 ###', '正文', '### 2.1 标题', '~~~md', '# 代码标题', '~~~',
    '    # 缩进代码', '####C# 无空格', '补充内容'].join('\n')
  const doc = ['# 说明', '正文', '````markdown', '## 2. 色板与文字', '```', '# 围栏未结束', '````',
    section, '## 3. 说明', '其他内容'].join('\n')
  write('docs/规范.md', '\ufeff' + doc.replaceAll('\n', '\r\n'))
  assert.deepEqual(resolveSources(root, ['docs/规范.md#2. 色板与文字', 'docs/规范.md']), [
    { source: 'docs/规范.md#2. 色板与文字', text: section }, { source: 'docs/规范.md', text: doc }
  ])
  for (const title of ['代码标题', '缩进代码', '围栏未结束', '色板与文字']) {
    assert.throws(() => resolveSources(root, ['docs/规范.md#' + title]), /未找到/)
  }
})

test('reading again sees edits, including when a heading becomes empty or ambiguous', t => {
  const { root, write } = fixture(t)
  const read = () => resolveSources(root, ['guide.md#C#'])
  assert.throws(read, /不存在/)
  write('guide.md', '# C#\n第一版\n# 结束')
  assert.equal(read()[0].text, '# C#\n第一版')
  write('guide.md', '# C#\n第二版\n# 结束')
  assert.equal(read()[0].text, '# C#\n第二版')
  write('guide.md', '# C#\n\n# 相邻')
  assert.throws(read, /为空/)
  write('guide.md', '# C#\n甲\n## C#\n乙')
  assert.throws(read, /重复/)
  write('guide.md', '#\n空标题\n## C#\n乙\n##\n后文')
  assert.throws(() => resolveSources(root, ['guide.md##']), /未找到/)
  assert.equal(read()[0].text, '## C#\n乙')
})

test('reject empty, invalid UTF-8, binary and oversized inputs before dispatch', t => {
  const { root, write } = fixture(t)
  const read = () => resolveSources(root, ['guide.md'])
  write('guide.md', ' \t\r\n')
  assert.throws(read, /为空/)
  write('guide.md', Buffer.from([0xff, 0xfe]))
  assert.throws(read, /UTF-8/)
  write('guide.md', 'abc\0def')
  assert.throws(read, /文本/)
  write('guide.md', 'x'.repeat(1024 * 1024 + 1))
  assert.throws(read, /1 MiB/)
  write('guide.md', '# 早期\n' + 'x'.repeat(40000) + '\n# 摘要\n摘要正文')
  assert.throws(read, /32000/)
  assert.equal(resolveSources(root, ['guide.md#摘要'])[0].text, '# 摘要\n摘要正文')
  write('guide.md', 'y'.repeat(32000))
  write('more.md', 'z')
  assert.equal(read()[0].text.length, 32000)
  assert.throws(() => resolveSources(root, ['guide.md', 'more.md']), /32000/)
})

test('reject non-files, redirected directories and aliases of private files', t => {
  const { root, write } = fixture(t)
  mkdirSync(join(root, 'folder.md'))
  assert.throws(() => resolveSources(root, ['folder.md']), /普通文件/)
  write('../outside.md', 'outside')
  symlinkSync(join(root, '..'), join(root, 'link'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.throws(() => resolveSources(root, ['link/outside.md']), /链接/)
  if (process.platform !== 'win32') {
    symlinkSync(join(root, '../outside.md'), join(root, 'file.md'))
    assert.throws(() => resolveSources(root, ['file.md']), /链接/)
  }
  linkSync(join(root, '../outside.md'), join(root, 'hardlink.md'))
  assert.throws(() => resolveSources(root, ['hardlink.md']), /链接/)
})
