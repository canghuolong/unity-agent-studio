import test from 'node:test';
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { getCatalog, getProjectSkills } from '../lib/catalog.mjs';
import { mkdtempDisposableSync, symlinkSync } from 'node:fs';

// Substitute only the child transport. Test the actual stdio serialization and filtering.
function stubAppServer(t, responder) {
  const original = process.env.CODEX_APP_RUNTIME_CLI_PATH;
  process.env.CODEX_APP_RUNTIME_CLI_PATH = process.execPath;
  t.after(() => {
    if (original === undefined) delete process.env.CODEX_APP_RUNTIME_CLI_PATH;
    else process.env.CODEX_APP_RUNTIME_CLI_PATH = original;
  });
  const calls = [];
  t.mock.method(cp, 'spawn', (file, args, options) => {
    assert.equal(file, process.execPath);
    assert.equal(options.shell, false);
    assert.equal(options.windowsHide, true);
    assert.deepEqual(args.slice(0, 6), ['app-server', '--stdio', '--disable', 'plugins', '--disable', 'apps']);
    assert.ok(args.includes('sandbox_mode="read-only"'));
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), exitCode: null,
    });
    child.stdin.on('data', data => {
      const { method, id, params } = JSON.parse(data);
      calls.push({ method, params });
      if (id == null) return;
      const response = method === 'initialize' ? { result: {} } : responder(method, params);
      child.stdout.write(JSON.stringify({ id, ...response }) + '\n');
    });
    child.stdin.on('finish', () => {
      child.stdout.end();
      child.exitCode = 0;
      child.emit('close', 0);
    });
    return child;
  });
  return calls;
}

test('reads only catalogs, follows model pages and strips all MCP launch data', async t => {
  const calls = stubAppServer(t, (method, params) => {
    if (method === 'config/read') return { result: { config: { model: 'test-b', mcp_servers: {
      unityMCP: { enabled: true, url: 'http://127.0.0.1:8000/private', env: { KEY: 'private' } },
      local: { command: 'private.exe', args: ['private'], environment_id: 'local' },
      off: { command: 'private.exe', enabled: false },
      other: { command: 'private.exe', environment_id: 'remote' },
      plugin: { command: 'private.exe', plugin_id: 'plugin' },
      unity_studio: { command: 'private.exe' },
      missing: {}, none: { command: 'private.exe', enabled_tools: [] },
    } } } };
    if (method === 'skills/list') return { result: { data: [{ skills: [] }] } };
    if (method === 'model/list' && !params.cursor) return { result: { data: [
      { id: 'test-a', displayName: 'A', isDefault: true, supportedReasoningEfforts: [
        { reasoningEffort: 'low' }, { reasoningEffort: 'low' }, { reasoningEffort: 'high' },
      ] }, { id: 'hidden', hidden: true },
    ], nextCursor: 'page2' } };
    if (method === 'model/list' && params.cursor === 'page2') {
      return { result: { data: [{ id: 'test-b', supportedReasoningEfforts: [] }] } };
    }
    throw new Error('unexpected method');
  });
  const result = await getCatalog();
  assert.deepEqual(result.warnings, []);
  assert.deepEqual(result.models, [
    { id: 'test-a', label: 'A', efforts: ['low', 'high'], serviceTiers: [], isDefault: false },
    { id: 'test-b', label: 'test-b', efforts: [], serviceTiers: [], isDefault: true },
  ]);
  assert.deepEqual(result.mcp, [{ name: 'local' }]);
  assert.doesNotMatch(JSON.stringify(result), /private|https?:\/\//);
  assert.deepEqual(calls.map(c => c.method), [
    'initialize', 'initialized', 'model/list', 'skills/list', 'config/read', 'model/list',
  ]);
});

test('only advertised acceleration options and numeric Fast speeds reach the catalog', async t => {
  stubAppServer(t, method => {
    if (method === 'config/read') return { result: { config: {} } };
    if (method === 'skills/list') return { result: { data: [{ skills: [] }] } };
    return { result: { data: [
      { id: 'both', isDefault: true, serviceTiers: [
        { id: 'priority', description: '2x speed, increased usage' }, { id: 'ultrafast' },
        { id: 'priority' }, { id: 'flex', description: 'private' }, null,
      ] },
      { id: 'fast', serviceTiers: [{ id: 'priority', description: '1.5x speed' }], additionalSpeedTiers: ['ultrafast'] },
      { id: 'legacy', additionalSpeedTiers: ['fast', 'ultrafast', 'fast', 'private'] },
      { id: 'plain', serviceTiers: [], additionalSpeedTiers: ['fast'] },
      { id: 'unknown', serviceTiers: [{ id: 'priority', description: '2x credits, private' }] },
    ] } };
  });
  const result = await getCatalog();
  assert.deepEqual(result.models.map(m => [m.id, m.serviceTiers, m.fastMultiplier, m.isDefault]), [
    ['both', ['priority', 'ultrafast'], '2', true],
    ['fast', ['priority'], '1.5', false],
    ['legacy', ['priority', 'ultrafast'], undefined, false],
    ['plain', [], undefined, false],
    ['unknown', ['priority'], undefined, false],
  ]);
  assert.doesNotMatch(JSON.stringify(result), /private|increased usage|credits/);
});

test('only a uniquely resolved default model supplies speed options', async t => {
  const config = { models: { new_thread: { model: 'second' } } };
  const data = [{ id: 'first', isDefault: true }, { id: 'second' }];
  stubAppServer(t, method => {
    if (method === 'config/read') return { result: { config } };
    if (method === 'skills/list') return { result: { data: [{ skills: [] }] } };
    return { result: { data } };
  });
  assert.equal((await getCatalog()).models.find(m => m.isDefault)?.id, 'second');
  config.model = 'private-model';
  const result = await getCatalog();
  assert.equal(result.models.some(m => m.isDefault), false);
  assert.doesNotMatch(JSON.stringify(result), /private-model/);
  delete config.model;
  delete config.models;
  data[1].isDefault = true;
  assert.equal((await getCatalog()).models.some(m => m.isDefault), false);
});

test('project speed discovery reads only the configured model, without scanning skills or granting project tools', async t => {
  const cwd = process.cwd()
  const calls = stubAppServer(t, (method, params) => {
    assert.equal(method, 'config/read')
    assert.deepEqual(params, { cwd, includeLayers: false })
    return { result: { config: { model: 'model-b', mcp_servers: { extra: { command: 'private' } } } } }
  })
  const result = await getProjectSkills(cwd, tmpdir(), { skills: false, defaultModel: true })
  assert.deepEqual(calls.map(c => c.method), ['initialize', 'initialized', 'config/read'])
  assert.deepEqual(result, { skills: [], warnings: [], projectDefaultModel: 'model-b' })
})

test('same-name skills retain stable distinct IDs across discovery order changes', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'studio-skills-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const skills = ['.codex', '.agents'].map(root => {
    const parent = join(dir, root, 'skills', 'unity');
    mkdirSync(parent, { recursive: true });
    const path = join(parent, 'SKILL.md');
    writeFileSync(path, 'fixture');
    return { name: 'unity-readme', enabled: true, path, description: '本地技能 https://example.com' };
  });
  const first = skills[0];
  skills.push(first, { ...first, name: 'unity-mcp-orchestrator' }, { ...first, enabled: false, name: 'disabled' }, { ...first, name: 'unity-studio' },
    { ...first, name: 'plugin-skill', pluginId: 'unity-agent-studio' },
    { ...first, name: 'missing', path: join(dir, 'SKILL.md') });
  stubAppServer(t, method => {
    if (method === 'skills/list') return { result: { data: [{ skills, errors: [] }] } };
    if (method === 'config/read') return { result: { config: {} } };
    return { result: { data: [] } };
  });
  const a = await getCatalog(dir);
  skills.reverse();
  const b = await getCatalog(dir);
  assert.deepEqual(a, b);
  assert.equal(a.skills.length, 2);
  assert.notEqual(a.skills[0].id, a.skills[1].id);
  assert.ok(a.skills.every(s => /^skill-[0-9a-f]{20}$/.test(s.id) && s.description === '本地技能'));
  assert.ok(a.skills.some(s => s.label.includes('.agents')));
  assert.ok(a.skills.some(s => s.label.includes('.codex')));
});

test('a failed provider does not discard the others or leak raw protocol errors', async t => {
  stubAppServer(t, method => {
    if (method === 'model/list') return { error: { message: 'secret=private' } };
    if (method === 'skills/list') return { result: { data: [{ skills: [], errors: ['private'] }] } };
    return { result: { config: { mcp_servers: { local: { command: 'private' } } } } };
  });
  const result = await getCatalog();
  assert.deepEqual(result.models, []);
  assert.deepEqual(result.mcp, [{ name: 'local' }]);
  assert.equal(result.warnings.length, 2);
  assert.doesNotMatch(JSON.stringify(result), /private|secret/);
});

test('invalid working directories do not launch any executable', async t => {
  const calls = stubAppServer(t, () => { throw new Error('unexpected launch'); });
  const result = await getCatalog('relative/path');
  assert.equal(result.warnings.length, 1);
  assert.equal(calls.length, 0);
});

test('project-scoped native discovery includes nested and repository skills, never global or external paths', async t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'studio-scope-'));
  t.after(() => tmp.remove());
  const root = join(tmp.path,'Repo'), project = join(root,'Unity'), sibling = join(root,'Other');
  mkdirSync(project, {recursive:true}); mkdirSync(sibling);
  writeFileSync(join(root,'.git'), 'gitdir: ../worktrees/project');
  const skills = [];
  const add = (folder,name,opts={})=>{
    mkdirSync(folder, {recursive:true});
    const path = join(folder,'SKILL.md');
    writeFileSync(path,'fixture');
    skills.push({path,name,enabled:true,scope:'repo',...opts});
  };
  add(join(root,'.agents','skills','shared'), 'shared');
  add(join(project,'.agents','skills','same'), 'same');
  add(join(project,'.agents','skills','same','nested'), 'nested');
  add(join(project,'.codex','skills','same'), 'same');
  add(join(project,'.agents','skills','off'), 'off',{enabled:false});
  add(join(sibling,'.agents','skills','other'), 'other');
  add(join(tmp.path,'.agents','skills','parent'), 'parent');
  add(join(tmp.path,'home'), 'personal',{scope:'user'});
  add(join(project,'Assets','Example'), 'other-folder');
  const redirected = join(project,'.agents','skills','redirect');
  symlinkSync(join(tmp.path,'home'), redirected, process.platform==='win32'?'junction':'dir');
  skills.push({path:join(redirected,'SKILL.md'), name:'redirect',enabled:true,scope:'repo'});
  const calls=stubAppServer(t,(method,params)=>{
    if(method==='skills/list')return {result:{data:[{cwd:params.cwds[0],skills}]}};
    if(method==='config/read')return {result:{config:{}}};
    return {result:{data:[]}};
  });
  const a=await getProjectSkills(project,tmp.path);
  assert.deepEqual(calls.map(c=>c.method),['initialize','initialized','skills/list']);
  assert.deepEqual(calls.at(-1).params,{cwds:[project],forceReload:true});
  assert.deepEqual(a.skills.map(s=>s.name),['nested','same','same','shared']);
  assert.equal(new Set(a.skills.map(s=>s.id)).size,4);
  assert.equal(a.skills[0].relativePath,'Unity/.agents/skills/same/nested/SKILL.md');
  assert.ok(a.skills.every(s=>s.mode==='native'&&s.source==='project'&&/^project-[0-9a-f]{20}$/.test(s.id)));
  assert.ok(a.warnings.length);
  skills.reverse();
  assert.deepEqual(await getProjectSkills(project,tmp.path),a);
  const b=await getProjectSkills(sibling,tmp.path);
  assert.deepEqual(b.skills.map(s=>s.name),['other','shared']);
  assert.notEqual(a.skills.at(-1).id,b.skills.at(-1).id);
  assert.deepEqual((await getCatalog(tmp.path)).skills.map(s=>s.name),['personal']);
});

test('no implicit parent without a repository and no stale or malformed discovery result',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'studio-standalone-'));
  t.after(()=>tmp.remove());
  const cwd=join(tmp.path,'Unity');
  const skills=[cwd,tmp.path].map((dir,i)=>{
    const folder=join(dir,'.agents','skills','x'+i);
    mkdirSync(folder,{recursive:true});
    const path=join(folder,'SKILL.md');
    writeFileSync(path,'fixture');
    return {name:'x'+i,path,scope:'repo',enabled:true};
  });
  let reply={cwd,skills,errors:['secret=unexposed']};
  stubAppServer(t,()=>({result:{data:[reply]}}));
  const a=await getProjectSkills(cwd);
  assert.deepEqual(a.skills.map(s=>s.name),['x0']);
  assert.equal(a.skills[0].relativePath,'.agents/skills/x0/SKILL.md');
  assert.doesNotMatch(JSON.stringify(a),/unexposed/);
  reply={cwd:tmp.path,skills};
  assert.deepEqual((await getProjectSkills(cwd)).skills,[]);
  reply=undefined;
  assert.deepEqual((await getProjectSkills(cwd)).skills,[]);
});
