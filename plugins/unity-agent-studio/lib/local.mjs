import { spawn } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import manifest from '../plugin.json' with { type: 'json' };

const HOST = '127.0.0.1';
const VERSION = manifest.version;
const MISMATCH = '工作台后台与当前插件版本不一致。请等待任务结束，关闭所有工作台页面，待后台空闲一小时自动退出后再打开。也可以在任务结束后重启电脑。';
const MINUTE = 60_000;
const MAX_INPUT = 256 * 1024;
const secret = () => randomBytes(32).toString('base64url');
const descriptor = dir => join(dir, 'local-endpoint.json');
const failure = (status, message) => Object.assign(new Error(message), { status });

// SQLite 的独占事务由系统在进程退出时释放，避免残留 PID 文件阻塞下次启动。
// 启动锁只持有到服务就绪，服务锁覆盖整个后台进程的生命周期。
function tryLock(dir, name) {
  const db = new DatabaseSync(join(dir, name + '.lock.sqlite'), { timeout: 0 });
  try {
    db.exec('BEGIN EXCLUSIVE');
    return db;
  } catch (error) {
    db.close();
    if (error.errcode === 5) return null; // SQLITE_BUSY
    throw error;
  }
}

function rpc({ port, key }, body) {
  const probe = body === undefined;
  return new Promise((resolve, reject) => {
    const req = request({
      host: HOST, port, agent: false,
      method: probe ? 'GET' : 'POST', path: probe ? '/alive' : '/control',
      headers: probe ? {} : {
        'Content-Type': 'application/json', 'X-Unity-Studio-Version': VERSION,
        Authorization: 'Bearer ' + key
      },
      signal: AbortSignal.timeout(probe ? 800 : 45_000)
    }, res => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', part => {
        if (probe && raw.length + part.length > 128) return res.destroy(new Error('本地服务标识无效。'));
        raw += part;
      });
      res.on('error', reject);
      res.on('end', () => {
        try {
          const value = JSON.parse(raw);
          if (res.statusCode !== 200) throw new Error(value.error || '工作台请求失败');
          resolve(value);
        } catch (error) { reject(error); }
      });
    });
    req.on('error', reject);
    req.end(probe ? undefined : JSON.stringify(body));
  });
}

async function locate(dir) {
  let record, instance;
  try {
    record = JSON.parse(await readFile(descriptor(dir), 'utf8'));
    if (!Number.isInteger(record.port) || record.port < 1 || record.port > 65535 ||
        !/^[\w-]{43}$/.test(record.id) || !/^[\w-]{43}$/.test(record.key)) return;
    // 旧端口可能已经被别的服务占用，校验实例后才发送后台凭据。
    instance = await rpc(record);
  } catch (error) {
    if (['EPERM', 'EACCES'].includes(error.code)) throw error;
    return;
  }
  if (instance?.id !== record.id) return;
  // 1.0 的 /alive 没有版本号。已运行的旧实例仍可能有任务，不能将其视为失效端点。
  if (instance.version !== VERSION) throw failure(409, MISMATCH);
  return record;
}

async function ensure(entry, dir) {
  const until = Date.now() + 15_000;
  let lock, child, launchError;
  try {
    do {
      const active = await locate(dir);
      if (active) return active;
      if (launchError) throw launchError;
      if (child && (child.exitCode !== null || child.signalCode)) break;
      if (!lock && (lock = tryLock(dir, 'startup'))) {
        const ready = await locate(dir);
        if (ready) return ready;
        child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry, '--daemon'], {
          detached: true, windowsHide: true, stdio: 'ignore', cwd: dir,
          env: { ...process.env, UNITY_STUDIO_DATA_DIR: dir }
        });
        child.on('error', err => { launchError = err; });
        child.unref();
      }
      await delay(80);
    } while (Date.now() < until);
  } finally { lock?.close(); }
  throw new Error('工作台后台服务未能启动，请检查 Node.js 版本和本地数据目录权限。');
}

export async function connectLocal({ entry, dataDir }) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  await ensure(entry, dataDir);
  // 每次调用都重新确认后台实例。进程退出后允许重连，但不自动重发已经提交的任务。
  const call = async body => rpc(await ensure(entry, dataDir), body);
  return {
    getUrl: async () => (await call({ kind: 'ticket' })).url,
    dispatch: (action, payload = {}) => call({ kind: 'call', action, payload })
  };
}

async function readJson(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || ''))
    throw failure(415, '请求须为 JSON。');
  if (Number(req.headers['content-length']) > MAX_INPUT) throw failure(413, '请求内容超出 256 KiB。');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    if ((size += chunk.length) > MAX_INPUT) throw failure(413, '请求内容超出 256 KiB。');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  throw failure(400, '请求格式不正确。');
}

function storeToken(tokens, ttl) {
  for (const [id, expiry] of tokens) if (expiry <= Date.now()) tokens.delete(id);
  if (tokens.size >= 128) tokens.delete(tokens.keys().next().value);
  const id = secret();
  tokens.set(id, Date.now() + ttl);
  return id;
}

export async function hostLocal({ dataDir, dispatch, getHtml, isBusy = () => false }) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lock = tryLock(dataDir, 'daemon');
  if (!lock) throw new Error('已有工作台服务使用此数据目录。');
  const id = secret(), key = secret(), tickets = new Map(), sessions = new Map();
  let origin, timer, closing, pending = 0, lastUse = Date.now();

  async function route(req, res) {
    const json = value => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify(value));
    };
    const { headers, url, method } = req;
    if ('http://' + headers.host !== origin || (headers.origin && headers.origin !== origin))
      throw failure(403, '仅接受工作台本机地址。');
    if (method === 'GET' && url === '/alive') return json({ id, version: VERSION });
    if (method === 'GET' && url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src blob:; font-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      res.setHeader('X-Frame-Options', 'DENY');
      return res.end(await getHtml());
    }
    if (method !== 'POST' || !['/session', '/api', '/control'].includes(url))
      throw failure(404, '无此接口。');
    const browser = url !== '/control';
    const site = headers['sec-fetch-site'];
    if (browser ? headers.origin !== origin || (site !== undefined && site !== 'same-origin')
                : headers.origin !== undefined || site !== undefined)
      throw failure(403, '请求来源无效。');
    if (url === '/session') {
      const { ticket } = await readJson(req);
      const expiry = tickets.get(ticket);
      tickets.delete(ticket);
      if (!expiry || expiry <= Date.now()) throw failure(401, '链接已使用或过期，请从插件重新打开。');
      lastUse = Date.now();
      return json({ token: storeToken(sessions, 120 * MINUTE) });
    }
    const token = /^Bearer ([\w-]{43})$/.exec(headers.authorization || '')?.[1];
    if (!token || (browser ? !(sessions.get(token) > Date.now()) :
      !timingSafeEqual(Buffer.from(key), Buffer.from(token)))) {
      throw failure(401, '会话已失效，请从插件重新打开。');
    }
    if (!browser && headers['x-unity-studio-version'] !== VERSION) throw failure(409, MISMATCH);
    if (browser) sessions.set(token, Date.now() + 120 * MINUTE);
    lastUse = Date.now();
    const { kind, action, payload = {} } = await readJson(req);
    if (!browser && kind === 'ticket') return json({ url: origin + '/#' + storeToken(tickets, 5 * MINUTE) });
    if (typeof action !== 'string' || !action || action.length > 80 ||
        !payload || typeof payload !== 'object' || Array.isArray(payload)) throw failure(400, '工作台指令格式无效。');
    pending++;
    try {
      json(await dispatch(action, payload));
    } catch (error) {
      throw failure(400, error.message || '工作台指令执行失败。');
    } finally {
      pending--;
      lastUse = Date.now();
    }
  }

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    route(req, res).catch(error => {
      if (res.headersSent || res.destroyed) return;
      res.writeHead(error.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: error.status ? error.message : '工作台服务异常。' }));
    });
  });
  const close = () => closing ??= (async () => {
    clearInterval(timer);
    try {
      await new Promise(resolve => server.close(resolve));
      await unlink(descriptor(dataDir)).catch(() => {});
    } finally { lock.close(); }
  })();
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, HOST, resolve);
    });
    const { port } = server.address();
    origin = 'http://' + HOST + ':' + port;
    await writeFile(descriptor(dataDir), JSON.stringify({ port, id, key }), { mode: 0o600 });
    timer = setInterval(() => {
      if (pending || isBusy()) lastUse = Date.now();
      else if (Date.now() - lastUse >= 60 * MINUTE) void close();
    }, MINUTE);
    timer.unref();
    return { origin, close };
  } catch (error) {
    await close();
    throw error;
  }
}
