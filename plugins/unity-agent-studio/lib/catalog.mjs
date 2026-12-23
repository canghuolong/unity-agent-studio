import manifest from '../plugin.json' with {type:'json'};
// Discover what *this* Codex installation offers. No thread, tool or turn is started.
import cp from 'node:child_process';
import { createHash } from 'node:crypto';
import { accessSync, constants, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, normalize, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { codexEnvironment, executable } from './runner.mjs';
import { projectLocation } from './skill-path.mjs';

const CLIENT = { name: 'unity_agent_studio', title: 'Unity Agent Studio', version: manifest.version };
const idPattern = /^[\p{L}\p{N}_.-]{1,128}$/u;
const credential = /\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_\w+|Bearer\s+\S+)|(?:password|passwd|api[_-]?key|secret|token|authorization|cookie)\s*[:=]|PRIVATE KEY/i;
const safeId = value => typeof value === 'string' && idPattern.test(value) && !credential.test(value);
const localPath = path => typeof path === 'string' && isAbsolute(path) && !/^[\\/]{2}/.test(path);
const configuredModelId = config => config.model ?? config.models?.new_thread?.model;

// Metadata only. Never forward config objects, protocol errors or subprocess logs.
function caption(text, limit) {
  if (typeof text !== 'string' || credential.test(text)) return '';
  return text.replace(/\b[a-z][\w+.-]*:\/\/\S+|`[^`]*`/gi, '')
    .replace(/\s+/g, ' ').trim().slice(0, limit);
}

function localServers(config) {
  return Object.entries(config.mcp_servers ?? {})
    .filter(([name, server]) => safeId(name) && !/^(?:unity_studio|codex_apps|unity[-_]?mcp|mcp[-_]?for[-_]?unity)$/i.test(name) &&
      server && server.enabled !== false && !server.plugin_id && !server.pluginId &&
      (server.environment_id ?? server.environmentId ?? 'local') === 'local' &&
      (server.enabled_tools?.length !== 0) &&
      [server.url, server.command].some(s => typeof s === 'string' && s.trim()))
    .map(([name]) => ({ name })).sort((a, b) => a.name.localeCompare(b.name));
}

function normalizeSkills(skills) {
  const entries = new Map(), counts = new Map();
  for (const skill of skills) {
    const { name, path } = skill;
    if (skill.enabled !== true || skill.pluginId || skill.scope === 'plugin' || !safeId(name) ||
        /^(?:unity-agent-studio|unity-studio|unity-mcp-orchestrator)$/i.test(name) || !localPath(path) ||
        basename(path).toLowerCase() !== 'skill.md') continue;
    try {
      if (!statSync(path).isFile()) continue;
      accessSync(path, constants.R_OK);
    } catch { continue; }
    const dir = normalize(dirname(path));
    const key = process.platform === 'win32' ? dir.toLowerCase() : dir;
    const id = 'skill-' + createHash('sha256').update(name + '\0' + key).digest('hex').slice(0, 20);
    if (entries.has(id)) continue;
    counts.set(name, (counts.get(name) ?? 0) + 1);
    entries.set(id, { id, name, path, label: caption(skill.interface?.displayName, 80) || name,
      description: caption(skill.description, 320) });
  }
  for (const skill of entries.values()) {
    if (counts.get(skill.name) > 1) {
      const root = skill.path.match(/[\\/](\.(?:agents|codex))[\\/]skills[\\/]/i)?.[1];
      skill.label += ' · ' + (root || '项目') + ' ' + skill.id.slice(-4);
    }
  }
  return [...entries.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

function modelSpeeds(model) {
  // An explicit serviceTiers list supersedes the legacy aliases, even when empty.
  const legacy = Array.isArray(model.additionalSpeedTiers) ? model.additionalSpeedTiers : [];
  const tiers = Array.isArray(model.serviceTiers) ? model.serviceTiers : legacy.map(id => ({ id }));
  const fast = tiers.find(tier => tier?.id === 'priority' || tier?.id === 'fast');
  const serviceTiers = [];
  if (fast) serviceTiers.push('priority');
  if (tiers.some(tier => tier?.id === 'ultrafast')) serviceTiers.push('ultrafast');
  // The rate can differ across models. Don't forward free-form descriptions or parse usage multipliers.
  const fastMultiplier = caption(fast?.description, 80).match(/^([1-9]\d?(?:\.\d{1,2})?)\s*[x×]\s*speed\b/i)?.[1];
  return { serviceTiers, ...(Number(fastMultiplier) > 1 && { fastMultiplier }) };
}

async function models(request) {
  const found = new Map(), cursors = new Set();
  let cursor;
  do {
    const page = await request('model/list', { limit: 100, includeHidden: false, cursor });
    for (const model of page.data) {
      const id = model.id ?? model.model;
      if (model.hidden || !safeId(id)) continue;
      const efforts = (model.supportedReasoningEfforts ?? []).map(x => x?.reasoningEffort).filter(safeId);
      found.set(id, { id, label: caption(model.displayName, 80) || id, efforts: [...new Set(efforts)],
        isDefault: model.isDefault === true, ...modelSpeeds(model) });
    }
    cursor = page.nextCursor;
    if (cursor && (cursors.has(cursor) || cursors.size >= 100)) throw new Error();
    cursors.add(cursor);
  } while (cursor);
  return [...found.values()];
}

function openClient(cwd) {
  const child = cp.spawn(executable(), [
    'app-server', '--stdio', '--disable', 'plugins', '--disable', 'apps',
    '-c', 'web_search="disabled"', '-c', 'approval_policy="never"', '-c', 'sandbox_mode="read-only"',
  ], { cwd, env: codexEnvironment(), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const pending = new Map();
  let nextId = 0, closed = false;
  const timeout = setTimeout(close, 12000);
  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    lines.close();
    child.stdin.end();
    const fallback = setTimeout(() => { if (child.exitCode === null) child.kill(); }, 1500);
    fallback.unref();
    child.once('close', () => clearTimeout(fallback));
    for (const rpc of pending.values()) rpc.reject(new Error());
    pending.clear();
  }
  child.on('error', close);
  child.on('close', close);
  child.stdin.on('error', close);
  lines.on('error', close);
  lines.on('line', line => {
    if (!line.trim()) return;
    try {
      const msg = JSON.parse(line);
      if (msg.method) {
        if (msg.id != null) close(); // Never service interactive requests during discovery.
        return;
      }
      const rpc = pending.get(msg.id);
      if (!rpc) return;
      pending.delete(msg.id);
      if (msg.error || !msg.result) rpc.reject(new Error());
      else rpc.resolve(msg.result);
    } catch { close(); }
  });
  function send(method, params, id) {
    if (closed) throw new Error();
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      if (closed) return reject(new Error());
      pending.set(id, { resolve, reject });
      send(method, params, id);
    });
  }
  return { request, close, send };
}

export async function getCatalog(cwd = process.cwd()) {
  const catalog = { models: [], skills: [], mcp: [], warnings: [] };
  let client;
  try {
    if (!localPath(cwd) || !statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
      catalog.warnings.push('请选择有效的本机项目目录后重试。');
      return catalog;
    }
    cwd = resolve(cwd);
    client = openClient(cwd);
    const { request } = client;
    await request('initialize', { clientInfo: CLIENT, capabilities: {} });
    client.send('initialized', {});
    // Keep usable sections if one provider times out or is unsupported.
    let configuredModel;
    const [modelList, skillList, serverList] = await Promise.allSettled([
      models(request),
      request('skills/list', { cwds: [cwd], forceReload: true }).then(({ data }) => {
        const entry = data[0];
        if (entry.errors?.length) catalog.warnings.push('部分技能无法加载，已跳过。');
        // A temporary folder below a repo must never turn that repo's skills
        // into globally reusable template grants.
        return normalizeSkills(entry.skills.filter(s => s.scope !== 'repo'));
      }),
      request('config/read', { cwd, includeLayers: false }).then(({ config }) => {
        configuredModel = configuredModelId(config);
        return localServers(config);
      }),
    ]);
    for (const [key, name, result] of [
      ['models', '模型', modelList], ['skills', '技能', skillList], ['mcp', 'MCP 配置', serverList],
    ]) {
      if (result.status === 'fulfilled') catalog[key] = result.value;
      else catalog.warnings.push('未能读取' + name + '，请刷新后重试。');
    }
    // Never infer speed support from a different default if the configured model is unavailable.
    const defaults = catalog.models.filter(m => configuredModel == null ? m.isDefault : m.id === configuredModel);
    for (const model of catalog.models) model.isDefault = defaults.length === 1 && model === defaults[0];
  } catch {
    catalog.warnings.push('无法连接本机 Codex。请检查 CLI 与项目目录后重试。');
  } finally { client?.close(); }
  return catalog;
}

// The trusted model list and MCP grants always come from the neutral scratch
// directory. A project can select an existing model, never supply its capabilities.
export async function getProjectSkills(project, scratch, { skills: readSkills = true, defaultModel = false } = {}) {
  const warnings = [];
  const result = { skills: [], warnings, ...(defaultModel && { projectDefaultModel: null }) };
  let client;
  try {
    if (!localPath(project) || !statSync(project, { throwIfNoEntry: false })?.isDirectory()) throw Error();
    const cwd = resolve(project);
    client = openClient(scratch || cwd);
    await client.request('initialize', { clientInfo: CLIENT, capabilities: {} });
    client.send('initialized', {});
    if (defaultModel) {
      try {
        const { config } = await client.request('config/read', { cwd, includeLayers: false });
        const id = configuredModelId(config);
        if (id == null) delete result.projectDefaultModel;
        else if (safeId(id)) result.projectDefaultModel = id;
      } catch {
        warnings.push('无法读取项目默认模型。请刷新列表或指定模型后选择加速档位。');
      }
    }
    if (!readSkills) return result;
    const { data } = await client.request('skills/list', { cwds: [cwd], forceReload: true });
    const entry = data[0];
    if (entry.cwd && normalize(entry.cwd) !== cwd) throw Error();
    if (entry.errors?.length) warnings.push('部分项目技能无法读取，请检查 SKILL.md 格式后刷新。');
    const key = process.platform === 'win32' ? cwd.toLowerCase() : cwd;
    const skills = [];
    for (const skill of normalizeSkills(entry.skills.filter(s => s.scope === 'repo'))) {
      const relativePath = projectLocation(cwd, skill.path);
      if (!relativePath) {
        if (!warnings.includes('已跳过项目目录外或路径异常的技能。')) warnings.push('已跳过项目目录外或路径异常的技能。');
        continue;
      }
      const id = 'project-' + createHash('sha256').update(key + '\0' + skill.id).digest('hex').slice(0, 20);
      skills.push({ ...skill, id, relativePath, source: 'project', mode: 'native' });
    }
    return { ...result, skills };
  } catch {
    warnings.push(readSkills ? '无法获取项目技能，请检查工程路径和本机 Codex 后刷新。' : '无法读取项目默认模型，请刷新后重试。');
    return result;
  } finally { client?.close(); }
}
