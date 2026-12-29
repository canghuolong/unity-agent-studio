// Store only user choices. Paths and tool grants are resolved from the current
// server-side catalog on every run and never accepted from the UI.
import { defaultSpeedModel, isSpeed, supportsSpeed } from './speeds.mjs'

function check(value, message) {
  if (!value) throw new Error(message)
}

function identifier(value, max = 512) {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value)
}

function selection(values, label) {
  check(Array.isArray(values) && values.length <= 32, label + '最多选择 32 项')
  for (const value of values) check(identifier(value), label + '标识无效，请重新选择')
  check(new Set(values).size === values.length, label + '不能重复选择')
  return [...values]
}

function normalize(input) {
  check(input && typeof input === 'object' && !Array.isArray(input), '角色配置格式无效')
  const { model, effort, serviceTier = '', access, pipeline = false } = input
  check(typeof pipeline === 'boolean', 'Unity CLI 设置无效')
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : ''
  check(prompt.length > 0 && prompt.length <= 6000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(prompt),
    '角色提示词应为 1 至 6000 字的有效文本')
  check(['isolated', 'read', 'write', 'full'].includes(access), '项目访问权限无效')
  check(model === '' || identifier(model), '模型标识无效')
  check(effort === '' || identifier(effort, 64), '推理强度无效')
  check(model || !effort, '使用默认模型时请同时使用默认推理强度')
  check(isSpeed(serviceTier), '速度设置无效，请重新选择')
  const skills = selection(input.skills, '技能')
  const mcp = selection(input.mcp, 'MCP 服务')
  check(!mcp.includes('unityMCP'), '请改用工具中的 Unity CLI，旧版 Unity MCP 已停用')
  check(access !== 'isolated' || (!mcp.length && !pipeline), '独立目录不能启用 Unity CLI 或 MCP 服务')
  return { prompt, model, effort, serviceTier, skills, mcp, access, pipeline }
}

function lookup(entries, key, id, label) {
  const matches = Array.isArray(entries) ? entries.filter(item => item?.[key] === id) : []
  check(matches.length === 1 && matches[0].enabled !== false && matches[0].disabled !== true,
    label + '不可用或标识冲突，请刷新角色配置并重新选择')
  return matches[0]
}

function bind(config, catalog) {
  let model
  if (config.model) {
    model = lookup(catalog?.models, 'id', config.model, '模型')
    check(!config.effort || (Array.isArray(model.efforts) && model.efforts.includes(config.effort)),
      '所选模型不支持该推理强度，请重新选择')
  } else model = defaultSpeedModel(catalog, config.access)
  check(supportsSpeed(config.serviceTier, model), '当前模型不支持该速度，请刷新列表并重新选择')
  const fastMultiplier = config.serviceTier === 'priority' && model?.fastMultiplier
  const skills = config.skills.map(id => {
    const { name, path, source, relativePath, mode } = lookup(catalog?.skills, 'id', id, '技能')
    check(identifier(name) && identifier(path, 32767), '技能名称或路径无效，请刷新技能目录')
    if (source === 'project') {
      check(config.access !== 'isolated', '独立目录不能使用项目技能，请取消勾选或切换为项目只读')
      return { name, path, source, relativePath, mode }
    }
    return { name, path }
  })
  const mcp = config.mcp.map(id => {
    const { name, tools, approved } = lookup(catalog?.mcp, 'name', id, 'MCP 服务')
    check(approved !== false && Array.isArray(tools) && tools.length > 0
      && Array.from(tools).every(tool => identifier(tool)) && new Set(tools).size === tools.length,
      '所选 MCP 服务没有有效的已批准工具，请重新选择')
    return { name, tools: [...tools] }
  })
  return { ...config, skills, mcp, ...(fastMultiplier && { fastMultiplier }) }
}

// Copy each template exactly once, including roles that still use the built-in
// defaults. The savepoint also works inside the project switch transaction.
function seedProject(db, project, initial) {
  db.exec('SAVEPOINT seed_project_roles')
  try {
    const known = new Set(db.prepare('SELECT role FROM project_role_profiles WHERE project=?')
      .all(project).map(row => row.role))
    const missing = [...initial].filter(([role]) => !known.has(role))
    if (missing.length) {
      const template = db.prepare('SELECT revision, body FROM role_profiles WHERE role=?')
      const seed = db.prepare('INSERT INTO project_role_profiles(project,role,revision,body) VALUES (?,?,?,?)')
      for (const [role, defaults] of missing) {
        const row = template.get(role)
        seed.run(project, role, row?.revision ?? 0, row?.body ?? JSON.stringify(defaults))
      }
    }
    db.exec('RELEASE seed_project_roles')
  } catch (err) {
    db.exec('ROLLBACK TO seed_project_roles; RELEASE seed_project_roles')
    throw err
  }
}

export function createProfiles(db, roles, path = '') {
  check(path === '' || identifier(path, 32767), '项目路径无效')
  const ids = Object.keys(roles)
  const initial = new Map(ids.map(role => [role, normalize({
    prompt: roles[role], model: '', effort: '', skills: [], mcp: [], access: role === 'code' ? 'write' : 'read'
  })]))
  db.exec(`CREATE TABLE IF NOT EXISTS role_profiles(
    role TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision > 0), body TEXT
  )`)
  db.exec(`CREATE TABLE IF NOT EXISTS project_role_profiles(
    project TEXT NOT NULL, role TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 0),
    body TEXT, PRIMARY KEY(project,role)
  )`)
  if (path) seedProject(db, path, initial)
  const table = path ? 'project_role_profiles' : 'role_profiles'
  const where = path ? 'project=? AND role=?' : 'role=?'
  const key = role => path ? [path, role] : [role]
  const read = db.prepare(`SELECT revision, body FROM ${table} WHERE ${where}`)
  // A reset stores NULL and advances the revision, so an old tab cannot undo
  // a reset. The next read picks up the current built-in prompt for that role.
  const insert = db.prepare('INSERT INTO role_profiles(role,revision,body) VALUES (?,1,?) ON CONFLICT(role) DO NOTHING')
  const update = db.prepare(`UPDATE ${table} SET revision=revision+1, body=? WHERE ${where} AND revision=?`)
  const conflict = '角色配置已变更，请刷新后重试'

  function requireRole(role) {
    check(typeof role === 'string' && initial.has(role), '请选择有效的角色')
  }
  // Early 1.6 profiles can have a frozen copy of this exact built-in prompt.
  // Leave custom prompts, saved revisions and database rows untouched.
  const oldAudioPrompt='音效。根据游戏事件的材质、动作、反馈时长和听感设计原创音效。使用工作台合成器制作可试听的 WAV，说明变体差异、触发时机、Unity 导入与混音建议。不得虚构音频、调用外部音频服务或修改工程。'
  function currentPrompt(role,value) {
    return role==='audio' && value.prompt===oldAudioPrompt ? {...value,prompt:roles.audio} : value
  }
  function get(role, original = false) {
    requireRole(role)
    const row = original ? null : read.get(...key(role))
    let value = initial.get(role)
    if (row?.body != null) {
      try { value = JSON.parse(row.body) } catch { throw Error('角色配置损坏，请恢复默认设置') }
    }
    // Preserve the previous editor opt-in only for profiles saved before 1.1.1.
    // New saves reject the old service, and no global Codex settings are changed.
    if (value.pipeline === undefined && Array.isArray(value.mcp) && value.mcp.includes('unityMCP')) {
      value = { ...value, mcp: value.mcp.filter(name => name !== 'unityMCP'), pipeline: true }
    }
    // Never inherit a write grant for architecture assessment, even from an
    // old template or a profile imported from a different installation.
    if (role === 'architect') value = { ...value, access: 'read' }
    return { ...currentPrompt(role,normalize(value)), revision: row?.revision ?? 0 }
  }
  function persist(role, value, revision) {
    requireRole(role)
    check(Number.isSafeInteger(revision) && revision >= 0 && revision < Number.MAX_SAFE_INTEGER, '角色配置版本无效，请刷新后重试')
    const body = value === null ? null : JSON.stringify(value)
    const result = !path && revision === 0 ? insert.run(role, body) : update.run(body, ...key(role), revision)
    check(result.changes === 1, conflict)
    return { ...normalize(value ?? initial.get(role)), revision: revision + 1 }
  }
  return {
    has: role => initial.has(role),
    all: () => Object.fromEntries(ids.map(role => [role, get(role)])),
    defaults: () => Object.fromEntries(ids.map(role => [role, get(role, true)])),
    save(role, config, revision, catalog) {
      requireRole(role)
      const clean = currentPrompt(role,normalize(config))
      check(role !== 'architect' || clean.access === 'read', '内置架构师只允许只读项目权限')
      if (Object.hasOwn(config, 'revision')) check(config.revision === revision, conflict)
      bind(clean, catalog)
      return persist(role, clean, revision)
    },
    reset: (role, revision) => persist(role, null, revision),
    resolve: (role, catalog) => bind(get(role), catalog)
  }
}
