import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import childProcess from 'node:child_process';
import { inspectProject, probeUnity, discoverUnity, readPipeline, findGameObjects } from '../lib/project.mjs';

const root = path.resolve('本地项目', 'Sample Game');

// No real editor, repository, or test server is needed by these tests.
function fakeCli(t, opts = {}) {
  const calls = [];
  t.mock.method(childProcess, 'execFile', (exe, args, options, cb) => {
    calls.push({ exe, args, options });
    if (opts.error) return cb(opts.error);
    if (args.includes('gameobject')) return cb(null, JSON.stringify(opts.objects));
    if (args.includes('command')) return cb(opts.consoleError, JSON.stringify(opts.console));
    cb(null, opts.raw ?? JSON.stringify({
      command: 'status', success: true, data: { instances: opts.instances ?? [], partial: !!opts.partial }
    }));
  });
  return calls;
}
const editor = { role: 'main', state: 'ready', projectPath: root, editorVersion: '6000.3.27f1' };
const other = path.resolve('另一项目', 'Sample Game');

function fakeProject(t, opts) {
  t.mock.method(fs, 'realpath', async input => input);
  t.mock.method(fs, 'lstat', async file => ({
    size: 10, isFile: () => true,
    isDirectory: () => path.basename(file) !== 'Assets' || !opts.missingAssets
  }));
  t.mock.method(fs, 'readFile', async file => file.endsWith('ProjectVersion.txt')
    ? opts.version ?? 'm_EditorVersion: 2022.3.62f3\r\nm_EditorVersionWithRevision: 2022.3.62f3 (abc)\r\n'
    : opts.settings ?? 'EditorSettings:\r\n  m_SerializationMode: 2\r\n');
  const calls = [];
  t.mock.method(childProcess, 'execFile', (exe, args, options, cb) => {
    if (exe !== 'git') return cb(new Error('CLI offline'));
    calls.push({ exe, args, options });
    if (opts.error) cb(new Error('Git error'), '', opts.error);
    else cb(null, args.includes('status') ? opts.status ?? '' : (opts.branch ?? 'feat/test') + '\n', '');
  });
  return calls;
}

test('reject missing Unity markers, arbitrary paths and UNC before Git access', async t => {
  const opts = { missingAssets: true };
  const calls = fakeProject(t, opts);
  for (const input of [null, {}, '', '.', '//server/share', '\\\\server\\share', 'https://example.org/', root]) {
    await assert.rejects(inspectProject(input), /Unity 项目/);
  }
  opts.missingAssets = false;
  opts.version = 'wrong file';
  await assert.rejects(inspectProject(root), /Unity 项目/);
  assert.equal(calls.length, 0);
});

test('valid project and task branch, read-only Git commands in order', async t => {
  const calls = fakeProject(t, {});
  const p = await inspectProject('"' + root + '"');
  assert.equal(p.name, 'Sample Game');
  assert.equal(p.version, '2022.3.62f3');
  assert.equal(p.path, root);
  assert.equal(p.forceText, true);
  assert.deepEqual(p.git, { repo: true, branch: 'feat/test', dirty: false, files: [], writable: true, reason: '' });
  assert.equal(calls.length, 2);
  assert.ok(calls[0].args.includes('status') && calls[0].args.includes('--short'));
  assert.deepEqual(calls[1].args.slice(-2), ['branch', '--show-current']);
  for (const { exe, args, options } of calls) {
    assert.equal(exe, 'git');
    assert.equal(args[args.indexOf('-C') + 1], root);
    assert.notEqual(options.cwd, root);
    assert.equal(options.env.GIT_OPTIONAL_LOCKS, '0');
    assert.equal(options.env.GIT_NO_LAZY_FETCH, '1');
    assert.ok(options.windowsHide);
  }
});

test('protected or detached branch, dirty tree, unreadable Git and missing Force Text all block writing', async t => {
  const opts = {};
  fakeProject(t, opts);
  for (const branch of ['main', 'master', 'develop', '', 'other/test']) {
    opts.branch = branch;
    assert.equal((await inspectProject(root)).git.writable, false, branch);
  }
  opts.branch = 'agent/test';
  opts.status = ' M Assets/脚本.cs\r\n?? Assets/脚本.cs.meta\r\n';
  const { git } = await inspectProject(root);
  assert.equal(git.writable, false);
  assert.equal(git.dirty, true);
  assert.deepEqual(git.files, [' M Assets/脚本.cs', '?? Assets/脚本.cs.meta']);
  opts.status = '';
  for (const error of ['fatal: not a git repository', 'timeout']) {
    opts.error = error;
    const blocked = await inspectProject(root);
    assert.equal(blocked.git.writable, false);
    assert.ok(blocked.git.reason);
  }
  opts.error = '';
  for (const settings of ['', 'm_SerializationMode: 0', 'm_SerializationMode: 20', 'm_SerializationMode: 2\nm_SerializationMode: 1']) {
    opts.settings = settings;
    const blocked = await inspectProject(root);
    assert.equal(blocked.git.writable, false);
    assert.equal(blocked.forceText, false);
  }
});

test('CLI targets a single ready project using an absolute binary and explicit path', async t => {
  const calls = fakeCli(t, { instances: [editor, { ...editor, projectPath: other }, { ...editor, role: 'clone' }],
    console: { entries: ['private log'], counts: {error: 10}, groundTruth: { consoleErrors: 0, consoleWarnings: 2 } }
  });
  assert.deepEqual(await discoverUnity(), [root, other]);
  const probe = await probeUnity(root);
  assert.ok(probe.matched && !probe.multiple);
  const snapshot = await readPipeline(root);
  assert.deepEqual(snapshot, { state: 'ready', version: editor.editorVersion, errors: 0, warnings: 2 });
  const flags = ['--non-interactive', '--no-banner', '--json'];
  assert.deepEqual(calls[0].args, [...flags, 'status']);
  assert.deepEqual(calls[2].args, [...flags, 'status', '--project-path', root]);
  assert.deepEqual(calls[3].args, [...flags, 'command', 'console', 'status', '--project-path', root, '--timeout', '5', '--result-only']);
  for (const {exe, args, options} of calls) {
    assert.equal(exe, path.join(process.env.LOCALAPPDATA, 'Unity', 'bin', 'unity.exe'));
    assert.equal(options.shell, false);
    assert.equal(options.env.UNITY_PROJECT_PATH, undefined);
    assert.equal(path.dirname(exe), options.cwd);
    assert.ok(options.windowsHide && options.timeout > 0);
  }
});

test('never query console for a different, busy, virtual, invalid or ambiguous target', async t => {
  const opts = {};
  const calls = fakeCli(t, opts);
  for (const instances of [
    [], [{ ...editor, projectPath: other }], [{ ...editor, projectPath: '//server/share' }],
    [{ ...editor, role: 'clone' }], [{ ...editor, state: 'compiling' }], [editor, editor]
  ]) {
    opts.instances = instances;
    const probe = await probeUnity(root);
    assert.equal(probe.matched, false);
    assert.equal(probe.multiple, instances.length > 1);
    await assert.rejects(readPipeline(root));
  }
  assert.deepEqual(await discoverUnity(), []);
  assert.equal(calls.some(c => c.args.includes('command')), false);
  const n = calls.length;
  for (const invalid of ['.', '', '--runtime', '//host/share', root + '\n']) {
    await assert.rejects(readPipeline(invalid));
  }
  assert.equal(calls.length, n);
});

test('malformed, partial, missing or failed CLI responses keep local projects usable', async t => {
  const opts = {instances: [editor], partial: true};
  fakeCli(t, opts);
  assert.equal((await probeUnity(root)).matched, false);
  opts.partial = false;
  for (const raw of ['<bad response>', '{"success":false}', '{}']) {
    opts.raw = raw;
    assert.equal((await probeUnity(root)).online, false);
    assert.deepEqual(await discoverUnity(), []);
  }
  opts.error = Object.assign(Error('private data'), { code:'ENOENT' });
  assert.match((await probeUnity(root)).detail, /未找到本机 Unity CLI/);
  await assert.rejects(readPipeline(root), /未找到本机 Unity CLI/);
});

test('console unavailable or counters malformed: never expose logs or synthesize zero', async t => {
  const opts = { instances: [editor], consoleError: Error('private log') };
  fakeCli(t, opts);
  const expected = { state: 'ready', version: editor.editorVersion, errors: null, warnings: null };
  assert.deepEqual(await readPipeline(root), expected);
  opts.consoleError = null;
  opts.console = { counts:{error:2}, groundTruth:{consoleErrors:-1, consoleWarnings:'0'} };
  assert.deepEqual(await readPipeline(root), expected);
});

test('cancelled pipeline task cannot start another process', async t => {
  const calls = fakeCli(t, {instances:[editor]});
  await assert.rejects(readPipeline(root, AbortSignal.abort()), {name:'AbortError'});
  assert.equal(calls.length, 0);
});

test('only exact object names returned, sensitive fields omitted, count before cap', async t => {
  const name = 'Camera A & B';
  const targets = Array.from({ length: 24 }, (_, i) => ({
    hierarchyPath: '/Level' + i + '/' + name, instanceId: '-' + (i + 1), globalId: 'hidden', assetPath: 'hidden'
  }));
  const opts = {instances:[editor], objects:[...targets, { hierarchyPath: '/Other Camera A & B', instanceId: '1' },
    { hierarchyPath: '/Level\n/' + name, instanceId: '2' }, { hierarchyPath: '/' + name, instanceId: { secret: true } }]};
  const calls = fakeCli(t, opts);
  const result = await findGameObjects(root, name);
  assert.equal(result.total, 24);
  assert.equal(result.items.length, 20);
  assert.deepEqual(result.items[0], { name, hierarchyPath: '/Level0/' + name, instanceId: '-1' });
  assert.deepEqual(calls[1].args.slice(3), ['command', 'gameobject', 'find', '--project-path', root, '--timeout', '5',
    '--result-only', '--', '--name', name]);
  opts.objects = null;
  assert.deepEqual(await findGameObjects(root, name), { total:0, items:[] });
  opts.objects = { path:'private' };
  await assert.rejects(findGameObjects(root, name), /无法读取 Unity 对象列表/);
});

test('invalid names rejected before launching CLI, mismatched editor never queried', async t => {
  const calls = fakeCli(t, {instances:[{...editor,projectPath:other}]});
  for (const name of ['', ' ', 'a'.repeat(101), '-flag', ' --help', 'Foo\nB', 'Camera\x00', {}, ['Camera']])
    await assert.rejects(findGameObjects(root, name), /对象名称/);
  assert.equal(calls.length, 0);
  await assert.rejects(findGameObjects(root, 'Player'));
  assert.equal(calls.length, 1);
  assert.ok(!calls[0].args.includes('command'));
});
