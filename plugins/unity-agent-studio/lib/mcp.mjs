import manifest from '../plugin.json' with {type:'json'};
// Newline-delimited JSON-RPC. Keep stdout exclusively for the MCP transport.
import { customName } from './role-id.mjs'
import { roleIds } from './knowledge.mjs'
import { createInterface } from 'node:readline';

const MIME = 'text/html;profile=mcp-app';
const UI_EXTENSION = 'io.modelcontextprotocol/ui';
const URI = 'ui://unity-agent-studio/workspace-v1.html';
const TITLE = 'Unity Agent 工作台';
const SERVER = { name: 'unity-agent-studio', title: TITLE, version: manifest.version };
const MODERN = '2026-07-28';
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SUPPORTED = [MODERN, ...LEGACY];
const CACHEABLE = new Set(['server/discover', 'tools/list', 'resources/list', 'resources/templates/list', 'resources/read']);
const CAPABILITIES = { tools: {}, resources: {}, extensions: { [UI_EXTENSION]: { mimeTypes: [MIME] } } };
const RESOURCE = {
  name: TITLE, uri: URI, mimeType: MIME,
  _meta: { ui: {
    prefersBorder: false, availableDisplayModes: ['inline', 'fullscreen'],
    csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
  } },
};
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const OPEN = {
  name: 'open_unity_studio', title: TITLE,
  description: '打开本机 Unity Agent 工作台。面板不可用时，用 browser=true 获取本机浏览器入口。不会启动任务。请勿分享本机链接。',
  inputSchema: { type: 'object', properties: { browser: { type: 'boolean' } }, additionalProperties: false },
  annotations: READ_ONLY,
  _meta: {
    ui: { resourceUri: URI, visibility: ['model', 'app'] },
    'openai/ui': { entrypoints: [{ type: 'global' }, { type: 'thread' }] },
  },
};
const STATUS = {
  name: 'unity_studio_status', title: 'Unity 团队状态',
  description: '只读查询工作台中的项目名和各角色的任务状态统计。不返回任务正文、文件差异和运行记录。',
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  annotations: READ_ONLY,
};
const ACTION = {
  name: 'studio_action', title: '工作台面板操作',
  description: '仅供工作台界面调用，可读取本地状态或执行用户在面板中发起的操作。',
  inputSchema: {
    type: 'object', additionalProperties: false, required: ['action', 'payload'],
    properties: { action: { type: 'string', minLength: 1, maxLength: 64 }, payload: { type: 'object' } },
  },
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  _meta: { ui: { visibility: ['app'] } },
};

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const content = text => [{ type: 'text', text }];
const failed = text => ({ isError: true, content: content(text) });
const fault = (code, message, data) => ({ error: { code, message, data } });
const ok = result => ({ result });

function supportsApp(capabilities) {
  const types = capabilities?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(types) && types.includes(MIME);
}

// Deliberately construct a new object. Never relay task data, paths, or logs
// to model-visible tools, even if future versions add more state fields.
function summarize(state) {
  const roles = {};
  const custom = new Set((state.customAgents||[]).map(r=>r.role).filter(customName));
  for (const role of custom.size ? [...roleIds, 'custom'] : roleIds) {
    roles[role] = { running: 0, queued: 0, review: 0, done: 0, failed: 0, stopped: 0 };
  }
  for (const { role, status } of state.tasks) {
    const key = custom.has(role) ? 'custom' : roleIds.includes(role) ? role : '';
    if (key && Object.hasOwn(roles[key], status)) roles[key][status]++;
  }
  const name = state.project?.name;
  return { project: typeof name === 'string' ? name.split(/[\\/]/).pop() : null, roles };
}

async function callTool({ name, arguments: args = {} }, ui, { dispatch, getUrl }) {
  if (!isObject(args)) return failed('工具参数必须为对象。');
  if (name === OPEN.name) {
    if (Object.keys(args).some(k => k !== 'browser') || ('browser' in args && typeof args.browser !== 'boolean')) {
      return failed('打开工作台只接受可选的 browser 布尔参数。');
    }
    // Opening an embedded view needs neither a listening port nor a URL.
    if (ui && !args.browser) return { content: content('已请求打开 Unity Agent 工作台。') };
    const url = new URL(await getUrl());
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.protocol !== 'http:' || url.username || url.password) return failed('本机入口地址无效。');
    return { content: content('在本机浏览器打开 Unity Agent 工作台，链接仅供本人使用。\n' + url.href) };
  }
  if (name === STATUS.name) {
    if (Object.keys(args).length) return failed('状态查询不接受额外参数。');
    const summary = summarize(await dispatch('state', {}));
    return { content: content(JSON.stringify(summary)), structuredContent: summary };
  }
  if (name === ACTION.name && ui) {
    if (Object.keys(args).some(k => k !== 'action' && k !== 'payload') ||
        typeof args.action !== 'string' || !args.action.trim() || args.action.length > 64 ||
        !isObject(args.payload)) return failed('请提供有效的 action 与 payload 对象。');
    try {
      const result = await dispatch(args.action, args.payload);
      if (!isObject(result)) return failed('工作台未返回有效结果。');
      return { content: content('操作完成。'), structuredContent: result };
    } catch (err) {
      return failed(String(err?.message || '工作台操作失败。').slice(0, 512));
    }
  }
  return failed('当前连接不支持此工具。');
}

/** One independent MCP session per stdio connection. Returns on input EOF. */
export async function serveMcp(handlers, { input = process.stdin, output = process.stdout, onClient } = {}) {
  let initialized = false;
  let legacyUI = false;

  async function respond({ method, params = {} }) {
    if (!isObject(params)) return fault(-32602, 'Invalid params');
    if (method === 'ping') return ok({});
    if (method === 'initialize') {
      if (initialized) return fault(-32600, 'Already initialized');
      initialized = true;
      legacyUI = supportsApp(params.capabilities);
      const protocolVersion = LEGACY.includes(params.protocolVersion) ? params.protocolVersion : LEGACY[0];
      onClient?.({ name: params.clientInfo?.name, version: params.clientInfo?.version, protocolVersion, ui: legacyUI });
      return ok({ protocolVersion, capabilities: CAPABILITIES, serverInfo: SERVER });
    }

    // Modern MCP requests carry capabilities per request. Never promote a
    // previously negotiated text-only session using a single request's _meta.
    const meta = params._meta;
    const version = meta?.['io.modelcontextprotocol/protocolVersion'];
    if (version !== undefined && version !== MODERN) {
      return fault(-32022, 'Unsupported protocol version', { requested: version, supported: SUPPORTED });
    }
    const modern = !initialized && version === MODERN;
    const ui = modern ? supportsApp(meta['io.modelcontextprotocol/clientCapabilities']) : legacyUI;
    if (method === 'server/discover') {
      const client = meta?.['io.modelcontextprotocol/clientInfo'];
      onClient?.({ name: client?.name, version: client?.version, protocolVersion: version, ui });
      return ok({ resultType: 'complete', supportedVersions: SUPPORTED, capabilities: CAPABILITIES,
        _meta: { 'io.modelcontextprotocol/serverInfo': SERVER } });
    }
    if (!initialized && !modern) return fault(-32600, 'Initialize first');
    switch (method) {
      case 'tools/list':
        // Hosts without the extension may ignore visibility. Omit the control
        // tool entirely and reject direct calls on those connections.
        return ok({ tools: ui ? [OPEN, STATUS, ACTION] : [OPEN, STATUS] });
      case 'tools/call':
        try { return ok(await callTool(params, ui, handlers)); }
        catch { return ok(failed('无法连接本机工作台。请检查服务状态。')); }
      case 'resources/list':
        return ok({ resources: [RESOURCE] });
      case 'resources/templates/list':
        return ok({ resourceTemplates: [] });
      case 'resources/read':
        if (params.uri !== URI) return fault(-32002, 'Resource not found');
        return ok({ contents: [{ ...RESOURCE, text: await handlers.getHtml() }] });
      default:
        return fault(-32601, 'Method not found');
    }
  }

  const write = (id, response) => output.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n');
  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let request;
    try { request = JSON.parse(line); }
    catch { write(null, fault(-32700, 'Parse error')); continue; }
    if (!isObject(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string') {
      write(null, fault(-32600, 'Invalid Request'));
      continue;
    }
    // Notifications (including initialized) cannot be used to invoke tools.
    if (!Object.hasOwn(request, 'id')) continue;
    const { id } = request;
    if (typeof id !== 'string' && !Number.isSafeInteger(id)) {
      write(null, fault(-32600, 'Invalid request id'));
      continue;
    }
    try {
      const response = await respond(request);
      if (response.result && (request.method === 'server/discover' ||
          request.params?._meta?.['io.modelcontextprotocol/protocolVersion'] === MODERN)) {
        response.result.resultType = 'complete';
        // Modern clients require cache hints on discovery/list/read. Never
        // reuse a panel or its tool visibility across authorization contexts.
        if (CACHEABLE.has(request.method)) Object.assign(response.result, { ttlMs: 0, cacheScope: 'private' });
      }
      write(id, response);
    } catch { write(id, fault(-32603, 'Internal error')); }
  }
}
