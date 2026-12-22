import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'

const maxBytes = 1024 * 1024
const controls = /[\x00-\x1f\x7f-\x9f\u2028\u2029]/
const device = /^(?:aux|con|prn|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³]) *(?:\.|$)/i
const privateFolder = /^(?:private|secrets?|credentials?)$/i

function split(source) {
  const at = source.indexOf('#')
  return at < 0 ? [source.trim()] : [source.slice(0, at).trim(), source.slice(at + 1).trim()]
}

export function normalizeSources(sources = []) {
  if (!Array.isArray(sources)) throw new Error('Markdown 引用应为路径列表')
  const unique = new Set()
  for (const source of sources) {
    if (typeof source !== 'string' || source.length > 2048 || controls.test(source)) {
      throw new Error('Markdown 引用必须是 2048 字以内的单行路径')
    }
    const [raw, heading] = split(source)
    const file = raw.replaceAll('\\', '/').replace(/^\.\//, '')
    const parts = file.split('/')
    if (!/\.(?:md|markdown)$/i.test(file) || /[:<>"|?*]/.test(file) ||
        parts.some((part, i) => !part || part.trim() !== part || part.endsWith('.') ||
          (part.startsWith('.') && !(i === 0 && part === '.unity-agent')) ||
          device.test(part) || privateFolder.test(part))) {
      throw new Error('请填写项目内公开的 Markdown 相对路径，例如 docs/guide.md。不能使用绝对路径、上级目录或私密目录')
    }
    if (heading === '') throw new Error('请在 # 后填写完整的 Markdown 章节标题')
    unique.add(heading ? file + '#' + heading : file)
    if (unique.size > 8) throw new Error('每条知识最多引用 8 个 Markdown 文件或章节')
  }
  return [...unique]
}

// Reject redirects at every component before opening any file. Verify the open
// descriptor as well, and never allocate an unbounded buffer if an editor saves.
function readMarkdown(root, file) {
  let fd
  try {
    let path = root, stat = lstatSync(root)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('项目根目录无效或为链接')
    for (const part of file.split('/')) {
      path = join(path, part)
      stat = lstatSync(path)
      if (stat.isSymbolicLink()) throw new Error('不能引用链接或重定向目录')
    }
    if (!stat.isFile()) throw new Error('只能引用普通文件')
    if (stat.nlink !== 1 || relative(join(realpathSync.native(root), file), realpathSync.native(path))) {
      throw new Error('不能引用链接或重定向文件')
    }
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const opened = fstatSync(fd)
    if (!opened.isFile() || opened.ino !== stat.ino || opened.dev !== stat.dev || opened.nlink !== 1) {
      throw new Error('文件已变更，请重新读取')
    }
    if (opened.size > maxBytes) throw new Error('文件超过 1 MiB，请拆分文档')
    const data = Buffer.alloc(opened.size)
    let pos = 0
    while (pos < data.length) {
      const bytes = readSync(fd, data, pos, data.length - pos, null)
      if (!bytes) throw new Error('文件已变更，请重新读取')
      pos += bytes
    }
    const after = fstatSync(fd)
    if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw new Error('文件已变更，请重新读取')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data).replace(/\r\n?/g, '\n')
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text)) throw new Error('文件不是有效的 Markdown 文本')
    if (!text.trim()) throw new Error('文档内容为空')
    return text
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') throw new Error('文件不存在')
    if (e.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') throw new Error('文档需使用 UTF-8 编码')
    if (e.code) throw new Error('无法读取 Markdown 文件，请检查路径与权限')
    throw e
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

function section(text, heading) {
  const lines = text.split('\n')
  let fence, start, depth, end
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined
      continue
    }
    if (marker && (marker[1][0] !== '`' || !marker[2].includes('`'))) {
      fence = marker[1]
      continue
    }
    const title = /^ {0,3}(#{1,6})(?=[ \t]|$)/.exec(line)
    if (!title) continue
    const level = title[1].length
    if (start !== undefined && level <= depth && end === undefined) end = i
    const name = line.slice(title[0].length).trimEnd().replace(/[ \t]#+$/, '').trim()
    if (name === heading) {
      if (start !== undefined) throw new Error('章节标题重复，请改用唯一的标题')
      start = i
      depth = level
    }
  }
  if (start === undefined) throw new Error('未找到对应的 Markdown 章节标题')
  const result = lines.slice(start, end).join('\n').trimEnd()
  if (!result.includes('\n')) throw new Error('章节内容为空')
  return result
}

// Share reads only for this snapshot, never across a checkout or a new task.
export function markdownReader(root) {
  const cache = new Map()
  let chars = 0
  return sources => expand(root,sources,file => {
    if (cache.has(file)) return cache.get(file)
    if (chars > 16*maxBytes) throw new Error('本次引用的原文总量过大，请拆分文档')
    const text = readMarkdown(root,file)
    chars += text.length
    cache.set(file,text)
    return text
  })
}

export function resolveSources(root, sources) {
  return markdownReader(root)(sources)
}

function expand(root, sources, read) {
  const list = normalizeSources(sources)
  if (list.length && (typeof root !== 'string' || !isAbsolute(root) || /^[/\\]{2}/.test(root))) {
    throw new Error('请先连接本地项目')
  }
  let total = 0
  return list.map(source => {
    const [file, heading] = split(source)
    try {
      const doc = read(file)
      const text = heading ? section(doc, heading) : doc
      total += text.length
      if (total > 32000) throw new Error('引用正文合计超过 32000 字，请指定章节或拆分引用')
      return { source, text }
    } catch (error) {
      throw new Error(source + '　' + error.message)
    }
  })
}
