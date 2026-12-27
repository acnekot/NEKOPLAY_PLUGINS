// 在本地的 Cloudflare 模拟环境（wrangler dev，不用账号、不联网部署）里跑真的 worker.js 和 wrangler.toml：
// 开房、进房、同步、重连、错误说明
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join as path } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEY = 'test-room-key-123', root = fileURLToPath(new URL('../', import.meta.url));
const port = () => new Promise((r) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
/** 起一个本地服务；[key] 是开房口令 */
async function serve(key) {
  const p = await port(), tmp = mkdtempSync(path(tmpdir(), 'nk-relay-'));
  const child = spawn(process.execPath, [path(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--ip', '127.0.0.1', '--port', String(p), '--persist-to', tmp, ...(key ? ['--var', 'ROOM_KEY:' + key] : [])],
    { cwd: root, env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  const base = 'http://127.0.0.1:' + p, stop = async () => { child.kill('SIGTERM'); await new Promise((r) => { child.once('exit', r); setTimeout(() => { child.kill('SIGKILL'); r(); }, 5000); }); rmSync(tmp, { recursive: true, force: true }); };
  for (let i = 0; i < 300; i++) { try { if ((await fetch(base + '/v1/health')).ok) return { base, stop }; } catch { /* 还没起来 */ } if (child.exitCode != null) break; await new Promise((r) => setTimeout(r, 200)); }
  await stop(); throw new Error('本地模拟环境没起来：\n' + out.slice(-3000));
}
const wait = async (what, fn) => { for (let i = 0; i < 200; i++) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 20)); } throw new Error('等不到 ' + what); };
class Client {
  constructor(ws) { this.ws = ws; this.got = []; this.closed = 0; ws.addEventListener('message', (e) => this.got.push(e.data === 'pong' ? { t: 'pong' } : JSON.parse(e.data))); ws.addEventListener('close', (e) => { this.closed = e.code; }); }
  send(o) { this.ws.send(typeof o === 'string' ? o : JSON.stringify(o)); }
  wait(t, ok = () => true) { return wait(t, () => this.got.find((m) => m.t === t && ok(m))); }
}
const join = async (code, hello) => { const c = new Client(new WebSocket(base.replace('http', 'ws') + '/v1/rooms/' + code)); c.ws.addEventListener('error', () => {}); if (hello) c.ws.addEventListener('open', () => c.send({ t: 'hello', v: 1, ...hello })); return c; };
const post = (key, at = base) => fetch(at + '/v1/rooms', { method: 'POST', headers: key ? { authorization: 'Bearer ' + key } : {} });

const { base, stop } = await serve(KEY);
try {
  assert.deepEqual(await (await fetch(base + '/v1/health')).json(), { ok: true, v: 1, can: ['list', 'modes', 'roles', 'vote', 'shuffle', 'chat'], ready: true });
  assert.match(await (await fetch(base + '/r/ABCDEFGH2345')).text(), /粘贴进去就能进房/);
  assert.equal((await post('nope')).status, 403); assert.equal((await post()).status, 403); assert.equal((await fetch(base + '/v1/rooms')).status, 405);
  const made = await (await post(KEY)).json(); assert.match(made.code, /^[2-9A-Z]{12}$/);
  assert.equal((await (await fetch(base + '/v1/rooms/' + made.code)).json()).ok, true);

  const a = await join(made.code, { name: '甲', token: made.token }), wa = await a.wait('welcome'); assert.equal(wa.role, 'owner'); assert.ok(Math.abs(wa.now - Date.now()) < 5000);
  const b = await join(made.code.toLowerCase(), { name: '乙' }); await b.wait('welcome'); await a.wait('members', (m) => m.members.length === 2);
  a.send({ t: 'do', id: 1, op: 'add', items: [{ title: '晴天', artist: '周杰伦', dur: 269000, src: { p: 'netease', id: '1' } }] });
  const l = await b.wait('list'); assert.equal(l.list[0].title, '晴天'); assert.equal(l.by, 'm1'); assert.equal((await a.wait('list')).re, 1);
  b.send({ t: 'do', id: 2, op: 'pause' }); assert.equal((await a.wait('state')).state.cur.playing, false);
  b.send('ping'); await b.wait('pong'); b.send({ t: 'time', c: 5 }); assert.equal((await b.wait('time')).c, 5);

  // 断开后拿着令牌回来还是同一个人；列表和状态还在
  a.ws.close(1000); await b.wait('members', (m) => m.members.length === 1);
  const a2 = await join(made.code, { token: made.token }), w2 = await a2.wait('welcome'); assert.deepEqual([w2.role, w2.members.length, w2.list.length, w2.state.cur.playing], ['owner', 2, 1, false]);

  // 乱写的房间号、没有的房间、结束的房间
  const wrong = await join('AAAAAAAAAAAA'); await wait('关闭', () => wrong.closed); assert.equal(wrong.closed, 4004); assert.equal((await fetch(base + '/v1/rooms/AAAAAAAAAAAA')).status, 404);
  a2.send({ t: 'do', id: 3, op: 'end' }); await wait('关闭', () => a2.closed && b.closed); assert.equal(b.closed, 4001);
  const late = await join(made.code); await wait('关闭', () => late.closed); assert.equal(late.closed, 4004); assert.equal((await (await fetch(base + '/v1/rooms/' + made.code)).json()).why, 'missing');

  // 没设口令：谁都开不了
  const bare = await serve(''); try { assert.equal((await (await fetch(bare.base + '/v1/health')).json()).ready, false); assert.equal((await (await post('x', bare.base)).json()).why, 'no_key'); } finally { await bare.stop(); }
  console.log('OK 本地模拟的 Cloudflare：开房、进房、同步、重连、拒绝');
} finally { await stop(); }
