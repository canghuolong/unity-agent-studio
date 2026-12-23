import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as tick } from 'node:timers/promises';
import { createStudio, roles } from '../lib/studio.mjs';

const unity = { online: false, matched: false, detail: '离线测试' };
const branch = 'agent/demo';
const task = { path: '', prompt: '请检查技能冷却', role: 'code' };
const team = { ...task, role: 'lead', team: true };
const project = (path, overrides = {}) => ({
  path, name: '测试项目', version: '2022.3.62f3', forceText: true, unity,
  git: { repo: true, branch, dirty: false, files: [], writable: true, reason: '' },
  ...overrides
});

// Use a real, disposable SQLite database. All execution and environment services are fakes.
function studio(t, overrides = {}) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'unity-studio-'));
  const calls = [];
  const services = {
    check: async () => ({ available: true, version: 'test' }),
    probe: async () => unity,
    inspect: async path => project(path),
    ...overrides,
    run: async request => {
      const role = Object.keys(roles).find(key => request.instructions.includes(roles[key]));
      calls.push({ ...request, role });
      if (overrides.run) return overrides.run(request, role);
      return { result: '[' + role + ']' };
    }
  };
  let app = createStudio(dir.path, services);
  t.after(() => { app?.close(); dir.remove(); });
  return {
    calls, scratch: join(dir.path, 'scratch'), a: join(dir.path, 'A'), b: join(dir.path, 'B'),
    send: (...args) => app.dispatch(...args),
    start: options => app.dispatch('start', { ...task, ...options }),
    detail: id => app.dispatch('detail', { id }),
    busy: () => app.isBusy(),
    restart(whileClosed) {
      app.close();
      app = null;
      whileClosed?.(join(dir.path, 'studio.sqlite'));
      app = createStudio(dir.path, services);
    }
  };
}

function waitForStop({ signal }) {
  return new Promise((_, reject) => {
    signal.throwIfAborted();
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

test('independent read-only task records plan, thread, diff, bounded logs and full answer', async t => {
  const steps = [{ step: '审查代码', status: 'completed' }];
  const s = studio(t, { run: async ({ onEvent }) => {
    onEvent({ type: 'thread', threadId: 'local-test' });
    onEvent({ type: 'plan', steps });
    onEvent({ type: 'diff', diff: '+ example' });
    for (let i = 0; i < 150; i++) onEvent({ type: 'log', text: '日志 ' + i });
    return { result: '检查完成' };
  } });
  const { id } = await s.start({ prompt: ' 提问 '.repeat(80), writable: 'true', team: 1 });
  await tick();
  const [request] = s.calls;
  assert.equal(s.calls.length, 1);
  assert.equal(request.cwd, s.scratch);
  assert.equal(request.writable, false);
  assert.match(request.prompt, /只读模式/);
  assert.match(request.prompt, /没有提供项目文件/);
  const detail = await s.detail(id);
  assert.equal(detail.status, 'done');
  assert.equal(detail.result, '检查完成');
  assert.equal(detail.diff, '+ example');
  assert.equal(detail.threadId, 'local-test');
  assert.deepEqual(detail.steps, steps);
  assert.equal(detail.logs.length, 120);
  assert.ok(detail.logs.some(l => l.text === '日志 149'));
  const list = (await s.send('state')).tasks;
  assert.equal(list.length, 1);
  assert.equal(list[0].prompt, detail.prompt.slice(0, 140));
  assert.equal(list[0].team, false);
  assert.equal(list[0].writable, false);
  assert.ok(!('logs' in list[0]) && !('result' in list[0]));
  assert.equal(s.busy(), false);
});

test('team stages wait for both peer results and aggregate only prior-stage outputs', async t => {
  const gate = Promise.withResolvers();
  const s = studio(t, { run: async ({ onEvent }, role) => {
    if (role === 'design') await gate.promise;
    onEvent({ type: 'plan', steps: [{ step: '个人计划', status: 'pending' }] });
    return { result: '[' + role + ']' };
  } });
  const { id } = await s.start(team);
  await tick();
  assert.deepEqual(s.calls.map(c => c.role), ['lead', 'design', 'art']);
  assert.equal((await s.detail(id)).steps[1].status, 'inProgress');
  await assert.rejects(s.start({ role: 'review' }), /忙/);
  gate.resolve();
  await tick();
  assert.deepEqual(s.calls.map(c => c.role), ['lead', 'design', 'art', 'code', 'test', 'review', 'lead']);
  assert.ok(s.calls.every(c => !c.writable && c.cwd === s.scratch));
  assert.match(s.calls[3].prompt, /\[design\][\s\S]*\[art\]/);
  assert.match(s.calls[4].prompt, /\[code\]/);
  assert.doesNotMatch(s.calls[5].prompt, /\[test\]/);
  for (const key of ['lead','design','art','code','test','review']) assert.ok(s.calls[6].prompt.includes('[' + key + ']'));
  const root = await s.detail(id);
  assert.equal(root.status, 'done');
  assert.equal(root.result, '[lead]');
  assert.equal(root.steps.length, 5);
  assert.ok(root.steps.every(step => step.status === 'completed'));
  const tasks = (await s.send('state')).tasks;
  assert.equal(tasks.find(job => job.id === id).team, true);
  assert.equal(tasks.filter(job => job.parent === id && job.status === 'done').length, 6);
  assert.equal(s.busy(), false);
});

test('team error preserves successful peer output and skips later stages', async t => {
  const s = studio(t, { run: async (_, role) => {
    if (role === 'art') throw new Error('美术任务失败');
    return { result: '成功' };
  } });
  const { id } = await s.start(team);
  await tick();
  assert.equal((await s.detail(id)).status, 'failed');
  assert.equal((await s.detail(id)).error, '美术任务失败');
  assert.deepEqual(s.calls.map(c => c.role), ['lead', 'design', 'art']);
  const tasks = (await s.send('state')).tasks;
  assert.equal(tasks.find(job => job.role === 'design').status, 'done');
  assert.equal(tasks.find(job => job.role === 'art').status, 'failed');
  assert.equal(s.busy(), false);
});

test('stopping a team cancels both parallel workers and skips subsequent stages', async t => {
  const s = studio(t, { run: (req, role) => role === 'lead' ? { result: '拆分完成' } : waitForStop(req) });
  const { id } = await s.start(team);
  await tick();
  assert.equal(s.calls.length, 3);
  await s.send('stop', { id });
  await tick();
  assert.ok(s.calls.slice(1).every(c => c.signal.aborted));
  assert.equal((await s.detail(id)).status, 'stopped');
  const tasks = (await s.send('state')).tasks;
  assert.equal(tasks.length, 4);
  assert.equal(tasks.filter(job => job.status === 'stopped').length, 3);
  assert.equal(s.busy(), false);
});

test('concurrent solo tasks have independent cancellation, role locks and a capacity limit', async t => {
  const s = studio(t, { run: waitForStop });
  const first = await s.start();
  await assert.rejects(s.start(), /忙/);
  await assert.rejects(s.start(team), /忙/);
  const second = await s.start({ role: 'test' });
  const third = await s.start({ role: 'review' });
  await assert.rejects(s.start({ role: 'design' }), /忙/);
  await assert.rejects(s.send('project', { path: s.a }), /等待/);
  await s.send('stop', first);
  s.calls[0].onEvent({ type: 'diff', diff: 'late event' });
  await tick();
  assert.equal((await s.detail(first.id)).diff, '');
  assert.equal((await s.detail(first.id)).status, 'stopped');
  assert.equal((await s.detail(second.id)).status, 'running');
  await assert.rejects(s.send('stop', first), /结束/);
  await s.send('stop', second);
  await s.send('stop', third);
  await tick();
  assert.equal(s.busy(), false);
});

test('project-scoped history and selection survive restarts without leaking task details', async t => {
  const s = studio(t);
  const solo = await s.start();
  await tick();
  await s.send('project', { path: s.a });
  await assert.rejects(s.detail(solo.id), /当前项目/);
  await assert.rejects(s.start(), /项目已变更/);
  const a = await s.start({ path: s.a });
  await tick();
  assert.equal(s.calls.at(-1).cwd, s.a);
  assert.match(s.calls.at(-1).prompt, /2022\.3\.62f3/);
  await s.send('project', { path: s.b });
  await assert.rejects(s.detail(a.id), /当前项目/);
  const b = await s.start({ path: s.b });
  await tick();
  s.restart();
  const state = await s.send('state');
  assert.equal(state.path, s.b);
  assert.deepEqual(state.tasks.map(row => row.id), [b.id]);
  await s.send('project', { path: s.a });
  assert.equal((await s.detail(a.id)).status, 'done');
  await s.send('project', { path: '' });
  assert.equal((await s.detail(solo.id)).status, 'done');
  assert.equal(s.calls.length, 3);
});

test('write requests only run on the confirmed branch and exclude other jobs', async t => {
  let inspections = 0;
  const s = studio(t, { inspect: async path => { inspections++; return project(path); }, run: waitForStop });
  const flags = { writable: true, branch };
  await assert.rejects(s.start(flags), /写入/);
  await s.send('project', { path: s.a });
  for (const deny of [{ branch: undefined }, { branch: 'agent/stale' }, { role: 'design' }, { role: 'lead', team: true }]) {
    await assert.rejects(s.start({ path: s.a, ...flags, ...deny }), /写入/);
  }
  const { id } = await s.start({ path: s.a, ...flags });
  await tick();
  assert.equal(inspections, 2);
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].writable, true);
  assert.ok(s.calls[0].prompt.includes(branch));
  assert.match(s.calls[0].prompt, /AGENTS\.md.*Git 操作和目录清理/);
  assert.doesNotMatch(s.calls[0].prompt, /禁止提交/);
  await assert.rejects(s.start({ path: s.a, role: 'test' }), /忙/);
  await s.send('stop', { id });
  await tick();
  assert.equal(inspections, 3);
  assert.equal((await s.detail(id)).status, 'stopped');
  assert.equal(s.busy(), false);
});

test('write checks fail closed on changes to branch, path, permission or serialization', async t => {
  let override = {};
  const s = studio(t, { inspect: async path => project(path, override) });
  for (const change of [
    { git: { writable: true, branch: 'agent/other' } },
    { path: s.b }, { git: { writable: false, branch } }, { forceText: false }
  ]) {
    override = {};
    await s.send('project', { path: s.a });
    override = change;
    const { id } = await s.start({ path: s.a, writable: true, branch });
    await tick();
    const failed = await s.detail(id);
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, /改变/);
    assert.equal(s.busy(), false);
  }
  assert.equal(s.calls.length, 0);
});

test('completed writes persist the diff and block another write after the project becomes dirty', async t => {
  let dirty = false;
  const s = studio(t, {
    inspect: async path => project(path, { git: { branch, dirty, writable: !dirty } }),
    run: async ({ onEvent }) => {
      dirty = true;
      onEvent({ type: 'diff', diff: '+ mock change' });
      return { result: '模拟完成' };
    }
  });
  const flags = { path: s.a, writable: true, branch };
  await s.send('project', { path: s.a });
  const { id } = await s.start(flags);
  await tick();
  const state = await s.send('state');
  assert.equal(state.project.git.dirty, true);
  assert.equal(state.tasks[0].writable, true);
  assert.equal(state.tasks[0].status, 'done');
  assert.equal((await s.detail(id)).diff, '+ mock change');
  await assert.rejects(s.start(flags), /写入/);
  assert.equal(s.calls.length, 1);
});

test('project switch in progress blocks competing starts and preserves prior path on error', async t => {
  const gate = Promise.withResolvers();
  const s = studio(t, { inspect: () => gate.promise });
  await s.send('state');
  const pending = s.send('project', { path: s.a });
  await tick();
  assert.ok(s.busy());
  await assert.rejects(s.start(), /项目已变更/);
  await assert.rejects(s.send('project', { path: s.b }), /等待/);
  gate.reject(new Error('项目不可用'));
  await assert.rejects(pending, /项目不可用/);
  assert.equal((await s.send('state')).path, '');
  assert.equal(s.busy(), false);
});

test('refresh failure blocks stale tasks and reconnecting permits a new request', async t => {
  let disconnected = false;
  const s = studio(t, { inspect: async path => {
    if (disconnected) throw Error('目录已移动');
    return project(path);
  } });
  await s.send('project', { path: s.a });
  disconnected = true;
  const failed = await s.send('refresh');
  assert.equal(failed.project, null);
  assert.equal(failed.issue, '目录已移动');
  await assert.rejects(s.start({ path: s.a }), /目录已移动/);
  disconnected = false;
  await s.send('refresh');
  await s.start({ path: s.a });
  await tick();
  assert.equal(s.calls.length, 1);
});

test('invalid parameters, roles and actions create no tasks', async t => {
  const s = studio(t);
  await assert.rejects(s.send('state', null), /参数/);
  await assert.rejects(s.send('unknown'), /不支持/);
  await assert.rejects(s.send('project', { path: 123 }), /目录/);
  await assert.rejects(s.detail(undefined), /编号/);
  await assert.rejects(s.start({ role: 'constructor' }), /角色/);
  await assert.rejects(s.start({ role: 'art', team: true }), /主控/);
  for (const prompt of [null, {}, '  ', 'a'.repeat(6001)]) await assert.rejects(s.start({ prompt }), /6000/);
  assert.deepEqual((await s.send('state')).tasks, []);
  assert.equal(s.calls.length, 0);
});

test('Codex unavailable is reported, and execution failures release the role lock', async t => {
  let available = false;
  const s = studio(t, {
    check: async () => ({ available, detail: '请登录' }),
    run: async () => { throw Error('连接中断' + 'x'.repeat(1000)); }
  });
  await assert.rejects(s.start(), /请登录/);
  available = true;
  await s.send('refresh');
  const { id } = await s.start();
  await tick();
  const detail = await s.detail(id);
  assert.equal(detail.status, 'failed');
  assert.match(detail.error, /^连接中断/);
  assert.ok(detail.error.length <= 800);
  assert.equal(s.busy(), false);
  await s.start();
  await tick();
  assert.equal(s.calls.length, 2);
});

test('interrupted tasks are marked stopped on restart and never replayed', async t => {
  const s = studio(t);
  await s.send('state');
  s.restart(file => {
    const db = new DatabaseSync(file);
    try {
      for (const status of ['queued', 'running']) {
        const row = { ...task, id: status, created: 1, status, logs: [], steps: [] };
        db.prepare('INSERT INTO tasks(id,project,created,body) VALUES (?,?,?,?)').run(row.id, '', 1, JSON.stringify(row));
      }
    } finally { db.close(); }
  });
  for (const id of ['queued', 'running']) {
    const item = await s.detail(id);
    assert.equal(item.status, 'stopped');
    assert.ok(item.logs.some(entry => entry.text.includes('中断')));
  }
  assert.equal(s.calls.length, 0);
});
