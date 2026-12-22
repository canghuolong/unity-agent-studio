import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { connectLocal, hostLocal } from '../lib/local.mjs';
import manifest from '../plugin.json' with { type: 'json' };

const entry = fileURLToPath(import.meta.url);
const incompatible = manifest.version + '-incompatible';
const html = '<!doctype html><title>工作台测试</title>';
const echo = async (action, payload) => ({ action, payload, pid: process.pid });

async function fixture(t, { daemon = false, isBusy } = {}) {
  const dataDir = await mkdtemp(join(process.env.UNITY_STUDIO_TEST_ROOT || tmpdir(), 'unity-studio-测试 '));
  const instance = daemon ? null : await hostLocal({ dataDir, dispatch: echo, getHtml: async () => html, isBusy });
  t.after(async () => {
    await instance?.close();
    for (const name of ['startup.lock.sqlite', 'daemon.lock.sqlite', 'local-endpoint.json']) {
      await unlink(join(dataDir, name)).catch(e => { if (e.code !== 'ENOENT') throw e; });
    }
    await rmdir(dataDir);
  });
  return { entry, dataDir, instance };
}

function post(origin, path, body, token, requestOrigin = origin, headers = {}) {
  return fetch(origin + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(requestOrigin ? { Origin: requestOrigin } : {}),
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...headers
    },
    body: JSON.stringify(body)
  });
}

if (process.argv[2] === '--daemon') {
  // 只有被本文件启动的子进程会执行这一段，不接触实际工作台数据。
  setTimeout(() => process.exit(1), 12_000).unref();
  const instance = await hostLocal({
    dataDir: process.env.UNITY_STUDIO_DATA_DIR,
    getHtml: async () => html,
    dispatch: async (action, payload) => {
      if (action === 'crash') setTimeout(() => process.exit(0), 25);
      if (action === 'shutdown') setTimeout(() => instance.close(), 25);
      return echo(action, payload);
    }
  });
} else {
  test('本机单次链接只可兑换一次，浏览器凭据和守护进程权限隔离', async t => {
    const env = await fixture(t);
    const client = await connectLocal(env);
    const link = new URL(await client.getUrl());
    const { origin } = link;
    assert.equal(origin, env.instance.origin);
    assert.equal(link.hostname, '127.0.0.1');
    const page = await fetch(link);
    assert.equal(await page.text(), html);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    const ticket = link.hash.slice(1);
    assert.equal((await post(origin, '/session', { ticket }, null, 'https://example.invalid')).status, 403);
    assert.equal((await post(origin, '/session', { ticket }, null, origin, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    const redeemed = await Promise.all([post(origin, '/session', { ticket }), post(origin, '/session', { ticket })]);
    assert.deepEqual(redeemed.map(r => r.status).sort(), [200, 401]);
    const { token } = await redeemed.find(r => r.ok).json();
    assert.notEqual(token, ticket);
    const body = { action: 'state', payload: { text: '策划任务' } };
    const result = await post(origin, '/api', body, token);
    assert.equal(result.status, 200);
    assert.deepEqual(await result.json(), await client.dispatch(body.action, body.payload));
    assert.equal((await post(origin, '/api', body, ticket)).status, 401);
    assert.equal((await post(origin, '/api', body, token, null)).status, 403);
    assert.equal((await post(origin, '/api', body, token, 'https://example.invalid')).status, 403);
    assert.equal((await post(origin, '/api', body, token, origin, { 'Sec-Fetch-Site': 'same-site' })).status, 403);
    assert.equal((await post(origin, '/control', { kind: 'ticket' }, token)).status, 403);
    assert.equal((await post(origin, '/control', { kind: 'ticket' }, token, null)).status, 401);
    assert.equal((await post(origin, '/api', [], token)).status, 400);
    assert.equal((await post(origin, '/api', { action: 'X'.repeat(270_000) }, token)).status, 413);
    assert.equal((await fetch(origin + '/api', { method: 'OPTIONS' })).headers.get('access-control-allow-origin'), null);
    const badHost = await new Promise((resolve, reject) => {
      request(origin, { headers: { Host: 'example.invalid:' + link.port } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
    assert.equal(badHost, 403);
    await assert.rejects(hostLocal({ dataDir: env.dataDir }), /已有工作台/);
  });

  test('新后台仅公开实例号和插件版本，拒绝旧启动器和跨源控制请求', async t => {
    const env = await fixture(t);
    const { origin } = env.instance;
    const { id, key } = JSON.parse(await readFile(join(env.dataDir, 'local-endpoint.json'), 'utf8'));
    assert.deepEqual(await (await fetch(origin + '/alive')).json(), { id, version: manifest.version });
    const body = { kind: 'ticket' };
    assert.equal((await post(origin, '/control', body, key, null)).status, 409);
    assert.equal((await post(origin, '/control', body, key, null, { 'X-Unity-Studio-Version': incompatible })).status, 409);
    const headers = { 'X-Unity-Studio-Version': manifest.version };
    assert.equal((await post(origin, '/control', body, key, 'https://example.invalid', headers)).status, 403);
    assert.equal((await post(origin, '/control', body, key, origin, headers)).status, 403);
    assert.equal((await post(origin, '/control', body, key, null, headers)).status, 200);
  });

  test('旧版与未知版本实例保留原状，新建或复用连接均不会转发控制凭据或任务', async t => {
    const env = await fixture(t);
    const client = await connectLocal(env);
    const path = join(env.dataDir, 'local-endpoint.json');
    const saved = await readFile(path, 'utf8');
    const id = 'X'.repeat(43);
    let version;
    const seen = [];
    const other = createServer((req, res) => {
      seen.push([req.method, req.url, req.headers.authorization]);
      res.end(JSON.stringify({ id, version }));
    });
    await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => other.close(resolve)));
    const endpoint = JSON.stringify({ id, key: 'Y'.repeat(43), port: other.address().port });
    await writeFile(path, endpoint);
    for (version of [undefined, null, incompatible]) {
      const mismatch = /版本不一致.*等待任务结束.*空闲一小时.*重启/;
      await assert.rejects(connectLocal(env), mismatch);
      await assert.rejects(client.getUrl(), mismatch);
      await assert.rejects(client.dispatch('start', { prompt: '隔离测试' }), mismatch);
      assert.equal(await readFile(path, 'utf8'), endpoint);
      assert.ok(other.listening);
    }
    assert.deepEqual(seen, Array(9).fill(['GET', '/alive', undefined]));
    await writeFile(path, saved);
    assert.equal((await client.dispatch('state')).action, 'state');
  });

  test('旧服务的一次性链接和浏览器令牌无法用于另一实例', async t => {
    const first = await fixture(t);
    const second = await fixture(t);
    const client = await connectLocal(first);
    const ticket = new URL(await client.getUrl()).hash.slice(1);
    assert.equal((await post(second.instance.origin, '/session', { ticket })).status, 401);
    const { token } = await (await post(first.instance.origin, '/session', { ticket })).json();
    assert.ok(token);
    assert.equal((await post(second.instance.origin, '/api', { action: 'state' }, token)).status, 401);
  });

  test('链接 5 分钟过期，任务期间继续服务，空闲一小时后释放端口', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
    let busy = true;
    const env = await fixture(t, { isBusy: () => busy });
    const client = await connectLocal(env);
    const link = new URL(await client.getUrl());
    const ticket = link.hash.slice(1);
    const minute = 60_000;
    t.mock.timers.tick(5 * minute);
    assert.equal((await post(link.origin, '/session', { ticket })).status, 401);
    t.mock.timers.tick(60 * minute);
    assert.equal((await fetch(link)).status, 200);
    busy = false;
    t.mock.timers.tick(59 * minute);
    assert.equal((await fetch(link)).status, 200);
    t.mock.timers.tick(minute);
    await assert.rejects(fetch(link));
  });

  test('多个客户端并发启动只创建一个进程，意外退出后原客户端可重连', async t => {
    const env = await fixture(t, { daemon: true });
    const clients = await Promise.all(Array.from({ length: 6 }, () => connectLocal(env)));
    const states = await Promise.all(clients.map(c => c.dispatch('state')));
    assert.equal(new Set(states.map(s => s.pid)).size, 1);
    assert.notEqual(states[0].pid, process.pid);
    await clients[0].dispatch('crash');
    await delay(250);
    const next = await clients[1].dispatch('state');
    assert.notEqual(next.pid, states[0].pid);
    await clients[1].dispatch('shutdown');
    await delay(250);
  });
}
