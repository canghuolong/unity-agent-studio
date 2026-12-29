import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, PassThrough } from 'node:stream';
import { serveMcp } from '../lib/mcp.mjs';

const mimeType = 'text/html;profile=mcp-app';
const capabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [mimeType] } } };
const init = (ui = false) => ['initialize', {
  protocolVersion: '2025-06-18', capabilities: ui ? capabilities : {},
  clientInfo: { name: 'test-client', version: '0.0.1' },
}];
const call = (name, args = {}) => ['tools/call', { name, arguments: args }];
const action = call('studio_action', { action: 'run', payload: { role: 'lead' } });
const fallback = 'http://127.0.0.1:5123/#local-session';
const handlers = {
  async getHtml() { return '<!doctype html>\n<title>工作台</title>'; },
  async getUrl() { return fallback; },
  async dispatch(action, payload) { return { action, payload }; },
};

// Exercise the wire protocol including UTF-8, escaped line breaks and id 0.
async function exchange(messages, overrides = {}, onClient) {
  const lines = messages.map((message, id) => {
    if (typeof message === 'string') return message;
    const [method, params = {}] = message;
    return JSON.stringify({ jsonrpc: '2.0', id, method, params });
  });
  const input = Readable.from([Buffer.from(lines.join('\r\n') + '\r\n')]);
  const output = new PassThrough();
  const chunks = [];
  output.on('data', chunk => chunks.push(chunk));
  await serveMcp({ ...handlers, ...overrides }, { input, output, onClient });
  return Buffer.concat(chunks).toString('utf8').trim().split('\n').map(line => JSON.parse(line));
}

test('UI discovery includes two entrypoints, a self-contained resource and a panel-only tool', async () => {
  const clients = [];
  let opened = 0;
  const [hello, list, resources, panel, read, unsupported, result] = await exchange([
    init(true), ['tools/list'], ['resources/list'], call('open_unity_studio'),
    ['resources/read', { uri: 'ui://unity-agent-studio/workspace-v1.html' }],
    ['resources/read', { uri: 'file:///outside' }], action,
  ], { async getUrl() { opened++; return fallback; } }, client => clients.push(client));
  assert.equal(hello.id, 0);
  assert.equal(hello.result.protocolVersion, '2025-06-18');
  assert.deepEqual(clients, [{ name: 'test-client', version: '0.0.1', protocolVersion: '2025-06-18', ui: true }]);
  const [open, status, control] = list.result.tools;
  assert.deepEqual(open._meta['openai/ui'].entrypoints, [{ type: 'global' }, { type: 'thread' }]);
  assert.equal(open.annotations.readOnlyHint, true);
  assert.equal(status.annotations.readOnlyHint, true);
  assert.deepEqual(control._meta.ui.visibility, ['app']);
  assert.equal(control.annotations.readOnlyHint, false);
  assert.equal(open._meta.ui.resourceUri, resources.result.resources[0].uri);
  assert.equal(read.result.contents[0].mimeType, mimeType);
  assert.equal(read.result.contents[0].text, await handlers.getHtml());
  assert.deepEqual(read.result.contents[0]._meta.ui.csp.connectDomains, []);
  assert.equal(unsupported.error.code, -32002);
  assert.equal(opened, 0);
  assert.ok(!panel.result.isError);
  assert.deepEqual(result.result.structuredContent, { action: 'run', payload: { role: 'lead' } });
});

test('text-only clients cannot discover or execute mutable tools', async () => {
  let calls = 0;
  const [_, list, open, denied, reinit, stillDenied] = await exchange([
    init(), ['tools/list'], call('open_unity_studio'), action, init(true), action,
  ], { async dispatch() { calls++; return {}; } });
  assert.deepEqual(list.result.tools.map(t => t.name), ['open_unity_studio', 'unity_studio_status']);
  assert.equal(list.result.tools[0]._meta['openai/ui'].entrypoints.length, 2);
  assert.ok(open.result.content[0].text.includes(fallback));
  assert.equal(denied.result.isError, true);
  assert.ok(reinit.error);
  assert.equal(stillDenied.result.isError, true);
  assert.equal(calls, 0);
});

test('browser fallback is explicit on UI clients and only accepts loopback links', async () => {
  const browser = call('open_unity_studio', { browser: true });
  const [, link] = await exchange([init(true), browser]);
  assert.ok(link.result.content[0].text.includes(fallback));
  for (const url of ['https://example.org/', 'http://127.0.0.1.example.org/', 'javascript:alert(1)']) {
    const [, reject] = await exchange([init(), browser], { async getUrl() { return url; } });
    assert.equal(reject.result.isError, true);
    assert.ok(!JSON.stringify(reject).includes(url));
  }
});

test('status discloses only project basename, allowlisted roles and status counts', async () => {
  const calls = [];
  const [, result] = await exchange([init(), call('unity_studio_status')], {
    async dispatch(...args) {
      calls.push(args);
      return {
        project: { name: 'C:\\private\\Project', path: 'private' },
        tasks: [
          { role: 'code', status: 'running', prompt: 'private', log: ['private'], result: 'private' },
          { role: 'code', status: 'done', diff: 'private' },
          { role: 'art', status: 'failed' },
          { role: 'architect', status: 'done', result: 'private' },
        { role: 'lead', status: 'review', dispatch: { tasks: ['private'] } },
          { role: 'audio', status: 'queued', prompt: 'private' },
          { role: '__proto__', status: 'running' },
          { role: 'code', status: 'constructor' },
        ],
      };
    },
  });
  assert.deepEqual(calls, [['state', {}]]);
  const summary = result.result.structuredContent;
  assert.equal(summary.project, 'Project');
  assert.equal(summary.roles.code.running, 1);
  assert.equal(summary.roles.code.done, 1);
  assert.equal(summary.roles.art.failed, 1);
  assert.equal(summary.roles.lead.review, 1);
  assert.equal(Object.keys(summary.roles).length, 8);
  assert.equal(summary.roles.architect.done, 1);
  assert.equal(summary.roles.audio.queued, 1);
  assert.doesNotMatch(JSON.stringify(result), /private|__proto__|constructor/);
});

test('untrusted inputs, notifications and tool errors cannot silently dispatch', async () => {
  let calls = 0;
  const messages = await exchange([
    '{', init(true), '{"jsonrpc":"2.0","method":"notifications/initialized"}',
    JSON.stringify({ jsonrpc: '2.0', method: action[0], params: action[1] }),
    call('studio_action', { action: 'run', payload: [] }),
    call('unity_studio_status', { action: 'run' }),
    call('open_unity_studio', { browser: 'yes' }),
    action, ['unknown'], ['ping'],
  ], { async dispatch() { calls++; throw new Error('项目未选择'); } });
  assert.equal(calls, 1);
  assert.equal(messages.length, 8);
  assert.equal(messages[0].error.code, -32700);
  for (const message of messages.slice(2, 6)) assert.equal(message.result.isError, true);
  assert.equal(messages[5].result.content[0].text, '项目未选择');
  assert.equal(messages[6].error.code, -32601);
  assert.deepEqual(messages[7].result, {});
});

test('2026 discovery and tool visibility are scoped to each request', async () => {
  const metadata = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  };
  const [discover, ok, denied, unsupported] = await exchange([
    ['server/discover', { _meta: metadata }],
    ['tools/call', { ...action[1], _meta: metadata }],
    ['tools/call', { ...action[1], _meta: { ...metadata, 'io.modelcontextprotocol/clientCapabilities': {} } }],
    ['tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': 'unexpected' } }],
  ]);
  assert.ok(discover.result.supportedVersions.includes('2026-07-28'));
  assert.equal(ok.result.resultType, 'complete');
  assert.equal(ok.result.structuredContent.action, 'run');
  assert.ok(denied.result.isError);
  assert.equal(unsupported.error.code, -32022);
});

test('modern clients get required private cache hints for discovery, lists and resource reads', async () => {
  const _meta = {
    'io.modelcontextprotocol/protocolVersion': '2026-07-28',
    'io.modelcontextprotocol/clientInfo': { name: 'codex-mcp-client', version: '0.179.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  };
  const replies = await exchange([
    ['server/discover', { _meta }], ['tools/list', { _meta }], ['resources/list', { _meta }],
    ['resources/templates/list', { _meta }],
    ['resources/read', { _meta, uri: 'ui://unity-agent-studio/workspace-v1.html' }],
  ]);
  for (const { result } of replies) {
    assert.equal(result.resultType, 'complete');
    assert.equal(result.ttlMs, 0);
    assert.equal(result.cacheScope, 'private');
  }
});

test('custom project roles contribute to a count without disclosing their names, IDs or memory',async()=>{
  const role='custom_0123456789abcdef_项目私密标识'
  const [, response]=await exchange([init(),call('unity_studio_status')],{
    dispatch:async()=>({customAgents:[{role}],tasks:[{role,status:'running',memories:[{title:'private'}]},
      {role:'custom_0111111111111111_外部角色',status:'done'}]})
  })
  const result=response.result.structuredContent
  assert.equal(result.roles.custom.running,1)
  assert.equal(result.roles.custom.done,0)
  assert.doesNotMatch(JSON.stringify(response),/项目私密标识|abcdef|外部角色|private/)
})
