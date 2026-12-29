import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs/promises';
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import childProcess from 'node:child_process';
import { inspectProject, probeUnity, discoverUnity, readPipeline, findGameObjects } from '../lib/project.mjs';

const root = path.resolve('本地项目', 'Sample Game');

// No real editor, repository, or test server is needed by these tests.
function fakeCli(t, opts = {}) {
  const tmp = mkdtempDisposableSync(path.join(tmpdir(),'Unity CLI 测试 '));
  const previous = process.env.UNITY_CLI_HOME;
  process.env.UNITY_CLI_HOME = tmp.path;
  t.after(() => {
    if (previous === undefined) delete process.env.UNITY_CLI_HOME;
    else process.env.UNITY_CLI_HOME = previous;
    tmp.remove();
  });
  mkdirSync(path.join(tmp.path,'bin'));
  writeFileSync(path.join(tmp.path,'bin',process.platform==='win32'?'unity.exe':'unity'),'',{mode:0o700});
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
    else if (args.includes('check-ignore')) cb(opts.ignore===0?null:{code:opts.ignore??1}, '', '');
    else if (args.includes('ls-files')) cb(null, opts.index ?? '', '');
    else if (args.includes('--show-toplevel')) cb(null, root+'\n', '');
    else if (args.includes('--verify')) cb(null, '7'.repeat(40)+'\n', '');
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
  opts.branch = 'master';
  opts.settings = 'm_SerializationMode: 0';
  const combined = (await inspectProject(root)).git;
  assert.match(combined.reason, /未提交改动.*2 项/);
  assert.match(combined.reason, /受保护分支 master/);
  assert.match(combined.reason, /Force Text/);
  assert.doesNotMatch(combined.reason, /禁止|请先/);
  assert.equal(combined.writable, false);
  opts.branch = 'feat/test';
  opts.settings = 'm_SerializationMode: 2';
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
  assert.ok(calls[2].options.timeout>=20000 && calls[2].options.timeout<=30000)
  assert.ok(calls[3].options.timeout<10000)
  assert.deepEqual(calls[2].args, [...flags, 'status', '--project-path', root]);
  assert.deepEqual(calls[3].args, [...flags, 'command', 'console', 'status', '--project-path', root, '--timeout', '5', '--result-only']);
  for (const {exe, args, options} of calls) {
    assert.equal(exe, path.join(process.env.UNITY_CLI_HOME, 'bin', process.platform==='win32'?'unity.exe':'unity'));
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

test('macOS invokes the CLI with the canonical project even when an Editor reports a directory alias',
  {skip:process.platform!=='darwin'}, async t => {
    const tmp=mkdtempDisposableSync(path.join(await fs.realpath(tmpdir()),'Unity CLI 原生 '));
    const previous=process.env.UNITY_CLI_HOME;
    process.env.UNITY_CLI_HOME=tmp.path;
    t.after(()=>{
      if (previous===undefined) delete process.env.UNITY_CLI_HOME;
      else process.env.UNITY_CLI_HOME=previous;
      tmp.remove();
    });
    const real=path.join(tmp.path,'Game & UI'), alias=path.join(tmp.path,'编辑器 路径');
    await fs.mkdir(real);
    await fs.symlink(real,alias,'dir');
    await fs.mkdir(path.join(tmp.path,'bin'));
    const executable=path.join(tmp.path,'bin','unity');
    await fs.writeFile(executable,[
      '#!/bin/sh','set -eu','cd "$UNITY_CLI_HOME"',
      'test "$1" = --non-interactive && test "$2" = --no-banner && test "$3" = --json || exit 1',
      'case "$4" in',
      '  status) cat status.json ;;',
      '  command) test "$5" = console && test "$6" = status && test "$7" = --project-path && test "$8" = "$UNITY_CLI_HOME/Game & UI" || exit 2',
      '    cat console.json ;;',
      '  *) exit 3 ;;',
      'esac',''
    ].join('\n'),{mode:0o700});
    const status=instances=>fs.writeFile(path.join(tmp.path,'status.json'),
      JSON.stringify({command:'status',success:true,data:{instances}}));
    await status([{...editor,projectPath:alias}]);
    await fs.writeFile(path.join(tmp.path,'console.json'),JSON.stringify({groundTruth:{consoleErrors:1,consoleWarnings:2}}));
    assert.deepEqual(await discoverUnity(),[real]);
    assert.equal((await probeUnity(real)).matched,true);
    assert.deepEqual(await readPipeline(alias),{state:'ready',version:editor.editorVersion,errors:1,warnings:2});
    await status([{...editor,projectPath:alias},{...editor,projectPath:real}]);
    assert.deepEqual(await discoverUnity(),[]);
    assert.equal((await probeUnity(real)).multiple,true);
    await fs.chmod(executable,0o600);
    assert.match((await probeUnity(real)).detail,/未找到本机 Unity CLI/);
  });

test('repair inspection enumerates all untracked paths and positively verifies each literal source in the same Git index',async t=>{
  const tracked=['Assets/一 个[0].cs','Assets/一 个[0].cs.meta','Assets/Tests/Gate.cs','Assets/Tests/Gate.cs.meta']
  const index=tracked.map(name=>'H '+name+'\0').join('')
  const opts={index,status:'?? Assets/New/File.cs\n?? Assets/New/File.cs.meta\n'}
  const calls=fakeProject(t,opts)
  const inspect=async()=>(await inspectProject(root,{offline:true,tracked})).git
  const first=await inspect()
  assert.deepEqual(first.files,['?? Assets/New/File.cs','?? Assets/New/File.cs.meta'])
  assert.equal(first.root,root)
  assert.ok(first.tracked)
  assert.ok(!first.writable)
  assert.ok(calls.find(c=>c.args.includes('status')).args.includes('--untracked-files=all'))
  const lookup=calls.find(c=>c.args.includes('ls-files')).args
  assert.ok(lookup.includes('--literal-pathspecs'))
  assert.deepEqual(lookup.slice(lookup.indexOf('--')+1),tracked)
  opts.status=' M '+tracked[0]+'\n'
  assert.deepEqual((await inspect()).files,[' M '+tracked[0]])
  for(const value of ['',index.slice(index.indexOf('\0')+1),index.replace(/^H/,'h'),index.replace(/^H/,'S'),index+'H Assets/New.cs\0']){
    opts.index=value
    assert.equal((await inspect()).tracked,false)
  }
  assert.ok(calls.every(c=>!c.args.some(a=>['add','commit','checkout','switch','restore','clean','stash'].includes(a))))
})

test('new test files must both be absent from the index and visible to Git before writing',async t=>{
  const tracked=['Assets/Gate.cs'],creatable=['Assets/Test Cases/GateTests.cs','Assets/Test Cases/GateTests.cs.meta']
  const opts={index:'H '+tracked[0]+'\0'}
  const calls=fakeProject(t,opts)
  const inspect=async()=>(await inspectProject(root,{offline:true,tracked,creatable})).git
  assert.equal((await inspect()).creatable,true)
  assert.deepEqual(calls.find(c=>c.args.includes('check-ignore')).args.slice(-2),creatable)
  assert.deepEqual(calls.find(c=>c.args.includes('ls-files')).args.slice(-3),[...tracked,...creatable])
  for(const ignore of [0,128,'ENOENT']){
    opts.ignore=ignore
    assert.equal((await inspect()).creatable,false)
  }
  opts.ignore=1
  opts.index+='S '+creatable[1]+'\0'
  assert.equal((await inspect()).creatable,false)
})
