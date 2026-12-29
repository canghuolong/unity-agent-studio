// Project inspection only. Never opens an editor, switches an instance or changes a branch.
import path from 'node:path';
import fs from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import childProcess from 'node:child_process';
import { projectInput, resolveUnity } from './platform.mjs';

const windows = process.platform === 'win32';
function localPath(raw) {
  if (typeof raw !== 'string' || /[\x00-\x1f]/.test(raw) || /^[\\/]{2}/.test(raw)) return '';
  if (windows ? !/^[a-z]:[\\/]/i.test(raw) || raw.slice(2).includes(':') : !path.isAbsolute(raw)) return '';
  return path.resolve(raw);
}

const unavailable = '无法读取 Unity CLI 状态，请检查本机 CLI 和项目的 Pipeline 连接';
const missing = '未找到本机 Unity CLI，可手动连接项目。实时查询请检查安装路径或 UNITY_CLI_HOME。';

function runUnity(args, signal) {
  signal?.throwIfAborted();
  const cli = resolveUnity();
  if (!cli) throw Error(missing);
  const env = { ...process.env };
  delete env.UNITY_PROJECT_PATH;
  return new Promise((resolve, reject) => {
    childProcess.execFile(cli, ['--non-interactive', '--no-banner', '--json', ...args], {
      // With several open Editors the CLI may spend 10+ seconds discovering
      // instances even with an exact --project-path. Commands keep their short limit.
      cwd: path.dirname(cli), env, signal, shell: false, windowsHide: true, timeout: args[0]==='status'?25000:9000,
      maxBuffer: 512 * 1024, encoding: 'utf8'
    }, (err, out) => {
      if (signal?.aborted) return reject(signal.reason);
      if (err) return reject(Error(err.code === 'ENOENT' ? missing : unavailable));
      try {
        const response = JSON.parse(out);
        if (response?.success === false) throw Error();
        resolve(response);
      } catch { reject(Error(unavailable)); }
    });
  });
}

// The CLI may also return partial matches. Only select an exact main Editor.
async function instances(root, signal) {
  const { success, command, data } = await runUnity(['status', ...(root ? ['--project-path', root] : [])], signal);
  if (!success || command !== 'status' || !Array.isArray(data?.instances) || data.partial || data.nextPage != null)
    throw Error(unavailable);
  return data.instances.filter(i => i?.role === 'main' && localPath(i.projectPath))
    .map(i => ({...i, projectPath: editorPath(i.projectPath)}));
}

// macOS may report /var while realpath uses /private/var. Only the same
// physical directory may match. Never fold case on case-sensitive volumes.
function editorPath(value) {
  const root = localPath(value);
  if (root && process.platform === 'darwin') {
    try { return realpathSync.native(root); } catch {}
  }
  return root;
}
const samePath = (a, b) => path.relative(a, b) === '';
// A verification is pinned to both the physical project and the Editor PID.
export function sameEditorPath(expected,reported) {
  const a=editorPath(expected),b=editorPath(reported)
  return !!a&&!!b&&samePath(a,b)
}
export async function identifyEditor(projectPath,signal) {
  const root=editorPath(projectPath)
  if(!root)throw Error('请先连接本机 Unity 项目')
  const hits=(await instances(root,signal)).filter(i=>samePath(root,i.projectPath))
  if(hits.length!==1||hits[0].state!=='ready'||!Number.isSafeInteger(hits[0].pid)||hits[0].pid<=0)
    throw Error('没有唯一匹配且已就绪的主编辑器，请检查 Unity CLI 与 Pipeline 连接')
  return {pid:hits[0].pid,version:hits[0].editorVersion||hits[0].version}
}
export async function discoverUnity() {
  try {
    const all = await instances('');
    return all.filter(i => i.state === 'ready' && all.filter(j => samePath(j.projectPath, i.projectPath)).length === 1)
      .map(i => localPath(i.projectPath));
  } catch { return []; }
}

export async function probeUnity(projectPath = '', signal) {
  const root = editorPath(projectPath);
  const offline = { online: false, matched: false, multiple: false };
  if (projectPath && !root) return { ...offline, detail: 'Unity 项目路径无效' };
  try {
    const all = await instances(root, signal);
    const matches = root ? all.filter(i => samePath(i.projectPath, root)) : [];
    const multiple = matches.length > 1;
    const matched = matches.length === 1 && matches[0].state === 'ready';
    const detail = matched ? 'Unity CLI · 当前项目的 Pipeline 已就绪'
      : multiple ? '同一项目有多个主编辑器，无法确定 Pipeline 目标'
      : matches.length ? 'Unity CLI · 当前项目的编辑器尚未就绪'
      : root ? 'Unity CLI · 当前项目未连接 Pipeline'
      : all.length ? 'Unity CLI · 检测到 ' + all.length + ' 个主编辑器'
      : 'Unity CLI · 未检测到 Pipeline 连接';
    const editorVersion = matches[0]?.editorVersion ?? matches[0]?.version;
    const version = matched && typeof editorVersion === 'string' && /^\d+\.\d+\.\d+[a-z0-9.-]*$/i.test(editorVersion)
      ? editorVersion : '';
    return { online: all.length > 0, matched, multiple, detail, version, count: all.length };
  } catch (err) {
    signal?.throwIfAborted();
    return { ...offline, detail: err.message.startsWith('未找到本机 Unity CLI') ? err.message : unavailable };
  }
}

async function readyEditor(projectPath, signal) {
  const root = editorPath(projectPath);
  if (!root) throw Error('需要连接本机 Unity 项目');
  const status = await probeUnity(root, signal);
  if (!status.matched) throw Error(status.detail);
  // --result-only keeps arrays as JSON. Without it, a single item is flattened
  // and the CLI can print nothing for an empty list.
  const command = (group, verb, args = []) =>
    runUnity(['command', group, verb, '--project-path', root, '--timeout', '5', '--result-only', ...args], signal);
  return { version: status.version, command };
}

export async function findGameObjects(projectPath, name, signal) {
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || /^\s*-|[\x00-\x1f\x7f-\x9f]/.test(name))
    throw Error('请输入 1 到 100 字的对象名称，不能以 - 开头或含有控制字符');
  const { command } = await readyEditor(projectPath, signal);
  const rows = (await command('gameobject', 'find', ['--', '--name', name])) ?? [];
  if (!Array.isArray(rows)) throw Error('无法读取 Unity 对象列表');
  let total = 0;
  const items = [];
  for (const row of rows) {
    const p = row?.hierarchyPath;
    if (typeof p !== 'string' || p.length > 1024 || /[\x00-\x1f\x7f-\x9f]/.test(p)) continue;
    if (p.slice(p.lastIndexOf('/') + 1) !== name) continue;
    const id = row.instanceId;
    if (!(Number.isSafeInteger(id) || (typeof id === 'string' && /^-?\d{1,20}$/.test(id)))) continue;
    total++;
    if (items.length < 20) items.push({ name, hierarchyPath: p, instanceId: String(id) });
  }
  return { total, items };
}

// Console history can contain secrets. Keep only the current Editor counters.
export async function readPipeline(projectPath, signal) {
  const { version, command } = await readyEditor(projectPath, signal);
  const result = { version, state: 'ready', errors: null, warnings: null };
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
  try {
    const response = await command('console', 'status');
    const current = response?.groundTruth;
    result.errors = count(current?.consoleErrors);
    result.warnings = count(current?.consoleWarnings);
  } catch { signal?.throwIfAborted(); }
  return result;
}

async function inspectGit(cwd, forceText, withBaseline, tracked, creatable) {
  // Do not inherit a different repository from a calling Git hook or IDE.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
  Object.assign(env, { LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' });
  const run = args => new Promise(resolve => {
    // Use -C rather than launching in the project, where Windows might find a local git.exe.
    childProcess.execFile('git', ['--no-pager', '-C', cwd, '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args],
      { cwd: path.dirname(process.execPath), env, windowsHide: true, timeout: 5500, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8' },
      (err, out, stderr) => resolve({ ok: !err, code:err?.code, out: err ? '' : out, notRepo: /not a git repository/i.test(stderr) }));
  });
  const [status,head,commit,index,root,ignored] = await Promise.all([
    run(['status', '--short', '--no-branch', withBaseline?'--untracked-files=all':'--untracked-files=normal', '--ignore-submodules=none']),
    run(['branch', '--show-current']), withBaseline && run(['rev-parse','--verify','HEAD']),
    tracked && run(['--literal-pathspecs','ls-files',...(creatable?[]:['--error-unmatch']),'-v','-z','--',...tracked,...(creatable||[])]),
    tracked && run(['rev-parse','--show-toplevel']),
    creatable && run(['check-ignore','--no-index','--',...creatable])
  ]);
  const branch = head.out.trim();
  const files = status.out.split(/\r?\n/).filter(Boolean);
  const repo = status.ok || head.ok;
  const dirty = files.length > 0;
  const warnings = [];
  if (status.notRepo && head.notRepo) warnings.push('项目未纳入 Git 管理');
  else {
    if (!status.ok || !head.ok) warnings.push('无法确认 Git 状态，请检查 Git 环境与仓库权限');
    if (dirty) warnings.push('工作区有未提交改动（' + files.length + ' 项）');
    if (head.ok && !branch) warnings.push('当前处于分离 HEAD 状态');
    else if (/^(main|master|develop)$/i.test(branch)) warnings.push('当前位于受保护分支 ' + branch);
    else if (branch && !/^(feat|fix|chore|agent)\/.+/.test(branch)) warnings.push('分支未使用 feat/、fix/、chore/ 或 agent/ 前缀');
  }
  if (!forceText) warnings.push('未确认 Unity 资源序列化为 Force Text');
  const reason = warnings.join('。');
  // "H" is a normal tracked file. Ignore rules, unresolved merges, sparse
  // checkouts and assume-unchanged entries cannot establish write authority.
  const verified=tracked&&index.ok&&root.ok&&status.ok&&head.ok&&commit.ok&&
    JSON.stringify(index.out.split('\0').filter(Boolean).sort())===JSON.stringify(tracked.map(p=>'H '+p).sort());
  return { repo, branch, dirty, files, writable: !reason, reason, ...(withBaseline&&{head:commit.out.trim()}),
    ...(tracked&&{tracked:verified,root:root.out.trim()}),
    ...(creatable&&{creatable:!!verified&&ignored.code===1}) };
}

async function readSetting(root, file) {
  const target = path.join(root, 'ProjectSettings', file);
  const stat = await fs.lstat(target);
  if (!stat.isFile() || stat.size > 256 * 1024) throw new Error();
  return fs.readFile(target, 'utf8');
}

export async function inspectProject(input,{offline=false,tracked,creatable}={}) {
  const selected = localPath(projectInput(input));
  if (!selected) throw new Error('请输入本机 Unity 项目根目录的绝对路径');
  let root, version;
  try {
    root = localPath(await fs.realpath(selected));
    if (!root || !(await fs.lstat(path.join(root, 'Assets'))).isDirectory()
        || !(await fs.lstat(path.join(root, 'ProjectSettings'))).isDirectory()) throw new Error();
    const file = await readSetting(root, 'ProjectVersion.txt');
    version = file.match(/^\s*m_EditorVersion:\s*(\d+\.\d+\.\d+[a-z0-9.-]*)\s*$/im)?.[1];
    if (!version) throw new Error();
  } catch {
    throw new Error('无法识别 Unity 项目，请选择包含 Assets 和 ProjectSettings/ProjectVersion.txt 的根目录');
  }
  const settings = await readSetting(root, 'EditorSettings.asset').catch(() => '');
  const modes = settings.split(/\r?\n/).filter(line => /^\s*m_SerializationMode:/.test(line));
  const forceText = modes.length === 1 && /^\s*m_SerializationMode:\s*2\s*$/.test(modes[0]);
  const [git, unity] = await Promise.all([inspectGit(root, forceText, offline, tracked, creatable), offline ? undefined : probeUnity(root)]);
  return { path: root, name: path.basename(root), version, forceText, git, unity };
}
