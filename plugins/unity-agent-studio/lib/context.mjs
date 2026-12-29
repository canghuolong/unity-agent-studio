import { createHash } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { scopeOf, originOf } from './knowledge.mjs'
import { normalizeSources, resolveSources, markdownReader } from './markdown.mjs'

function check(ok, message) {
  if (!ok) throw new Error(message)
}

const record = value => value && typeof value === 'object' && !Array.isArray(value)
const singleLine = /[\x00-\x1f\x7f-\x9f]/
const multiline = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/
const stat = file => lstatSync(file, {throwIfNoEntry:false})
const changed = '项目知识库、引用或开发规范已变更，请先载入最新版本'
const versionOK = n => Number.isSafeInteger(n) && n >= 0 && n < Number.MAX_SAFE_INTEGER
const digest = text => createHash('sha256').update(text).digest('hex')
function checkEntryId(id) {
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id), '知识条目标识无效')
}
const ownedRefs = (entryId, items) => items.map(({source,text}) => ({entryId,source,text}))

function locations(path) {
  check(typeof path === 'string' && isAbsolute(path) && !singleLine.test(path) && !/^[\\/]{2}/.test(path),
    '请先连接本机 Unity 项目')
  const start = resolve(path)
  // Worktrees and submodules may use a regular file as their .git marker.
  let root = start
  for (let dir = start; ; dir = dirname(dir)) {
    const marker = stat(join(dir,'.git'))
    if (marker?.isFile() || marker?.isDirectory()) { root = dir; break }
    if (dir === dirname(dir)) break
  }
  const unity = relative(root,start).split(sep).join('/') || '.'
  const home = unity === 'Unity' && !stat(join(root,'ProjectSettings')) ? root : start
  const folder = join(home,'.unity-agent')
  const file = join(folder,'knowledge.json')
  if (stat(start)) check(!relative(start,realpathSync.native(start)), '项目实际路径已变更，请重新连接')
  const dir = stat(folder)
  if (dir) check(dir.isDirectory() && !relative(folder,realpathSync.native(folder)), '知识库目录不能是链接或重定向目录')
  const info = stat(file)
  if (info) {
    check(info.isFile() && info.nlink === 1 && !relative(file,realpathSync.native(file)), '知识库必须为项目内普通文件')
    check(info.size <= 512*1024, '知识库索引超过 512 KiB，请精简后重新加载')
  }
  return {root,unity,folder,file,exists:!!info}
}

function normalize(input) {
  check(record(input) && Array.isArray(input.entries), '项目知识库格式无效')
  check(input.entries.length <= 40, '每个项目最多保存 40 条知识')
  const { rules = '' } = input
  check(typeof rules === 'string' && rules.length <= 8000 && !multiline.test(rules),
    '开发规范必须为不超过 8000 字的有效文本')
  const entries = [], ids = new Set()
  let length = 0, refs = 0
  for (const item of input.entries) {
    check(record(item), '知识条目格式无效')
    const { id, title, body = '', enabled } = item
    checkEntryId(id)
    check(!ids.has(id), '知识条目标识不能重复')
    ids.add(id)
    check(typeof title === 'string' && title.trim() && title.length <= 80 && !singleLine.test(title),
      '知识标题应为 1 至 80 字的单行文本')
    const sources = normalizeSources(item.sources)
    check(typeof body === 'string' && (body.trim() || sources.length) && body.length <= 8000 && !multiline.test(body),
      '请填写有效正文或 Markdown 引用，正文最多 8000 字')
    check(typeof enabled === 'boolean', '知识条目启用状态无效')
    length += title.length + body.length
    refs += sources.reduce((sum,s) => sum+s.length,0)
    check(length <= 32000, '知识库标题和正文合计不能超过 32000 字')
    check(refs <= 16000, '引用路径总长超过 16000 字，请精简')
    entries.push({id,title,body,enabled,...(sources.length ? {sources} : {}),...scopeOf(item.roles),...originOf(item.origin)})
  }
  return { entries, rules }
}

// Expanded text lives only in the immutable per-run snapshot, never in the index.
function materialize(root, entries) {
  const result = [], issues = []
  const resolveEntry = markdownReader(root)
  let used = 0
  for (const {id,title,body,enabled,sources,roles} of entries) {
    if (!enabled) continue
    try {
      // Bind after resolution so two entries can share the same cached source.
      const refs = ownedRefs(id,resolveEntry(sources))
      // Preserve the 1.4 content budget, including the old citation labels and separators.
      used += title.length + body.length
      for (const [i,{source,text}] of refs.entries()) {
        used += (body || i ? 2 : 0) + '引用 \n'.length + source.length + text.length
      }
      if (used > 32000) {
        issues.push('启用条目连同 Markdown 展开后超过 32000 字，请改为引用指定章节')
        break
      }
      result.push({id,title,body,refs,...(roles&&{roles})})
    } catch (error) {
      issues.push('「'+title+'」'+error.message)
    }
  }
  return {result,issues}
}

export function createContext(db, { overlay } = {}) {
  // The development launcher supplies its own storage root. Keep resolving
  // Markdown against the project, but never create a project directory on save.
  function locate(path) {
    const original=locations(path)
    if (!overlay) return original
    const folder=join(overlay,'knowledge')
    const file=join(folder,digest(resolve(path))+'.json')
    const dir=stat(folder), info=stat(file)
    if (dir) check(dir.isDirectory() && !relative(folder,realpathSync.native(folder)), '开发知识库目录不能是链接')
    if (info) {
      check(info.isFile() && info.nlink===1 && !relative(file,realpathSync.native(file)), '开发知识库必须为普通文件')
      check(info.size<=512*1024, '开发知识库索引超过 512 KiB')
    }
    return {...original,file,folder,sourceFile:original.file,exists:!!info,
      baseline:!info && original.exists}
  }
  // Never replace the v1.3 rows. Once moved, a branch without the project file
  // must not bring back stale local entries from before the migration.
  db.exec('CREATE TABLE IF NOT EXISTS project_context (' +
    'project TEXT PRIMARY KEY NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), ' +
    'body TEXT NOT NULL, entry_count INTEGER NOT NULL, enabled_count INTEGER NOT NULL, has_rules INTEGER NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS project_context_migrated (project TEXT PRIMARY KEY NOT NULL)')
  const legacy = db.prepare('SELECT revision,body FROM project_context WHERE project=? AND project NOT IN (SELECT project FROM project_context_migrated)')
  const remember = db.prepare('INSERT OR IGNORE INTO project_context_migrated VALUES(?)')

  function read(path) {
    const {root,unity,file,exists,sourceFile,baseline} = locate(path)
    let storage='empty', revision=0, raw='', value={entries:[],rules:''}
    if (exists || baseline) {
      storage='file'
      let data
      try {
        raw=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(baseline?sourceFile:file))
        data=JSON.parse(raw)
      } catch {throw Error('项目知识库读取失败，请检查 UTF-8 和 JSON 格式。文件位于 '+file)}
      check(record(data) && data.schemaVersion===1 && data.project===unity, '知识库格式版本或所属项目不匹配，请检查 '+file)
      check(versionOK(data.revision) && data.revision>0, '知识库文件版本无效')
      revision=data.revision
      value=normalize(data)
      if (legacy.get(path)) remember.run(path)
    } else {
      const row=legacy.get(path)
      if (row) {
        storage='legacy'
        revision=row.revision
        raw=row.body
        try {value=normalize(JSON.parse(raw))}
        catch {throw Error('本机旧版项目资料损坏，请检查备份')}
      }
    }
    const {result,issues}=materialize(root,value.entries)
    const token=digest(JSON.stringify([file,storage,revision,raw,result,issues,!!baseline]))
    const doc={revision,...value,storage,root,file,token,issues,...(sourceFile&&{sourceFile,baseline})}
    return {doc,result}
  }

  const get = path => read(path).doc
  function summary(path) {
    const blank={revision:0,count:0,enabled:0,hasRules:false}
    if (!path) return blank
    try {
      const {revision,entries,rules,storage,token,issues}=get(path)
      return {revision,count:entries.length,enabled:entries.filter(e=>e.enabled).length,
        hasRules:!!rules.trim(),storage,token,issues}
    } catch(error) {return {...blank,error:error.message}}
  }
  function preview(path,sources,entryId) {
    const {root}=locations(path)
    // An unsaved draft can be previewed. Never use its ID to prepare a real task.
    if (entryId!==undefined) checkEntryId(entryId)
    const items=resolveSources(root,sources)
    return {items:entryId===undefined ? items : ownedRefs(entryId,items)}
  }
  function forTask(path,{ids,participants,common=false,allowMissing=false}={}) {
    const {doc,result}=read(path)
    // Keep the full document token for concurrency checks. When an enabled
    // reference breaks, recheck just the material that could reach this run.
    let entries=result
    if(doc.issues.length) {
      const relevant=doc.entries.filter(e=>
        (!Array.isArray(ids)||ids.includes(e.id))&&
        (!participants||!e.roles||(common?participants.every(role=>e.roles.includes(role)):e.roles.some(role=>participants.includes(role)))))
      const scoped=materialize(doc.root,relevant)
      if(!allowMissing)check(!scoped.issues.length,scoped.issues.join('；'))
      entries=scoped.result
    }
    return {revision:doc.revision,token:doc.token,entries,rules:doc.rules}
  }

  function save(path,input) {
    check(record(input), '项目内容格式无效')
    check(!Object.hasOwn(input,'path') || input.path===path,'项目已变更，请刷新后重试')
    check(versionOK(input.revision),'项目内容版本无效，请刷新后重试')
    const loc=locate(path)
    check(stat(join(path,'Assets'))?.isDirectory() && stat(join(path,'ProjectSettings'))?.isDirectory(),
      '项目路径失效，请重新连接 Unity 项目')
    const value=normalize(input)
    function recheck() {
      const current=get(path)
      check(current.file===loc.file && current.revision===input.revision && current.token===input.token,changed)
    }
    recheck()
    const {issues}=materialize(loc.root,value.entries)
    check(!issues.length,issues.join('；'))
    const revision=input.revision+1
    check(versionOK(revision),'版本号超出允许范围')
    const raw=JSON.stringify({schemaVersion:1,project:loc.unity,revision,...value},null,2)+'\n'
    check(Buffer.byteLength(raw)<=512*1024,'知识库索引超过 512 KiB')
    if (!stat(loc.folder)) mkdirSync(loc.folder)
    check(locate(path).file===loc.file,changed)
    // The same-directory exclusive temp file serializes writers, and the final
    // rename keeps the previous index intact on a failed validation or write.
    const temp=loc.file+'.tmp'
    let created=false
    try {
      const fd=openSync(temp,'wx',0o600)
      created=true
      try {writeFileSync(fd,raw,'utf8');fsyncSync(fd)} finally {closeSync(fd)}
      recheck()
      renameSync(temp,loc.file)
      created=false
    } catch(e) {
      if (e.code==='EEXIST') throw Error('知识库正在保存，或存在未完成的 knowledge.json.tmp，请检查后重试')
      throw e
    } finally {
      if(created) unlinkSync(temp)
    }
    return get(path)
  }
  return {get,summary,save,preview,forTask,snapshot:read}
}
