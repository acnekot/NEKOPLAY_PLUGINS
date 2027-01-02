// Cloudflare 上的外壳：Worker 认口令和房间号，每个房间是一个 Durable Object，规则都在 room.js。
import { DurableObject } from 'cloudflare:workers';
import { CAN, CLOSE, DEAD_MS, LIMIT, Room, VERSION } from './room.js';
import { newCode, readCode, same, token } from './code.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const no = (status, why, message) => json({ ok: false, why, message }, status);
/** 浏览器里点开邀请链接看到的：只有固定的字，不显示房间里的东西 */
const page = (title, text) => new Response('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>' + title
  + '</title><style>body{font:16px/1.7 system-ui,sans-serif;max-width:32em;margin:20vh auto;padding:0 24px;color-scheme:light dark}</style><h1>' + title + '</h1><p>' + text,
{ headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'", 'referrer-policy': 'no-referrer' } });
/** 连上再用关闭码说原因：直接拒绝的话，应用只知道没连上 */
function refuse(code, reason) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept(); server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}
/** 免费额度用完时 Durable Object 会报错，说清楚是哪种 */
function broken(e) {
  const full = /exceed|limit|quota|overloaded/i.test(String(e && e.message));
  return full ? no(503, 'quota', '今天的免费额度用完了') : no(500, 'error', '中转服务出错了');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), path = url.pathname.replace(/\/+$/, ''), key = env.ROOM_KEY || '';
    if (path === '/v1/health') return json({ ok: true, v: VERSION, can: CAN, ready: key.length >= 12 });
    if (path.startsWith('/r/')) return page('有人邀请你一起听歌', '打开 NEKOPLAY → 曲库（电脑在侧栏）→ 一起听，把这个页面的完整链接粘贴进去就能进房。');
    if (path === '') return page('NEKOPLAY 一起听', '这里是一起听的中转服务。');
    if (!path.startsWith('/v1/rooms')) return no(404, 'path', '这里是 NEKOPLAY 一起听的中转服务');
    // 没设口令就谁都不能开，免得地址漏出去后被别人拿来用
    if (key.length < 12) return no(503, 'no_key', '中转服务还没设置开房口令（至少 12 位）');
    try {
      if (path === '/v1/rooms') {
        if (req.method !== 'POST') return no(405, 'method', '开房间要用 POST');
        if (!(await same(req.headers.get('authorization') || '', 'Bearer ' + key))) return no(403, 'key', '开房口令不对');
        const code = await newCode(key), stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        return json({ ok: true, v: VERSION, can: CAN, code, token: await stub.create() });
      }
      const ws = (req.headers.get('upgrade') || '').toLowerCase() === 'websocket';
      const code = await readCode(key, decodeURIComponent(path.slice('/v1/rooms/'.length)));
      if (!code) return ws ? refuse(CLOSE.missing, '房间不存在') : no(404, 'missing', '房间不存在');
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      if (ws) return await stub.fetch(req);
      return (await stub.exists()) ? json({ ok: true, v: VERSION, can: CAN }) : no(404, 'missing', '房间不存在或者已经结束');
    } catch (e) { return broken(e); }
  },
};

export class RoomObject extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // 心跳由平台直接回，不叫醒房间，省额度
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const saved = await ctx.storage.get(['room', 'list']);
      this.born = Date.now();
      this.room = new Room({ room: saved.get('room'), list: saved.get('list') }, {
        now: () => Date.now(), random: Math.random, token,
        send: (ws, msg) => { try { ws.send(JSON.stringify(msg)); } catch { /* 已经断了，等关闭通知 */ } },
        close: (ws, code, why) => { try { ws.close(code, why); } catch { /* 同上 */ } },
        save: (name, value) => { if (value == null) ctx.storage.delete(name); else ctx.storage.put(name, value); },
        seen: (ws) => { const a = ctx.getWebSocketAutoResponseTimestamp(ws), s = ws.deserializeAttachment(); return Math.max(a ? a.getTime() : 0, (s && s.at) || 0); },
      });
      for (const ws of ctx.getWebSockets()) { const s = ws.deserializeAttachment(); if (s && s.mid) this.room.attach(ws, s.mid); }
    });
  }
  async plan() { const at = this.room.next(); if (at) await this.ctx.storage.setAlarm(at); else await this.ctx.storage.deleteAll(); }

  async create() { const t = this.room.create(); await this.plan(); return t; }
  exists() { return this.room.open; }
  async fetch() {
    if (!this.room.open) return refuse(CLOSE.missing, '房间不存在或者已经结束');
    // 连上还没说 hello 的也算数，免得被占满
    if (this.ctx.getWebSockets().length >= LIMIT.online * 2) return refuse(CLOSE.full, '房间满了');
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ mid: '', at: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(ws, data) {
    const mid = this.room.message(ws, data);
    if (typeof mid === 'string') { ws.serializeAttachment({ mid, at: Date.now() }); await this.plan(); }
    if (!this.room.open) await this.plan();
  }
  async webSocketClose(ws) { await this.bye(ws); }
  async webSocketError(ws) { await this.bye(ws); }
  async bye(ws) {
    // 房间可能是被这次断开叫醒的，那时已经列不出这个连接，先补上再算它离开
    const s = ws.deserializeAttachment(); if (s && s.mid) this.room.attach(ws, s.mid);
    this.room.gone(ws); await this.plan();
  }
  async alarm() {
    this.room.sweep();
    for (const ws of this.ctx.getWebSockets()) { const s = ws.deserializeAttachment(); if (s && !s.mid && Date.now() - s.at > DEAD_MS) try { ws.close(CLOSE.hello, '没有说 hello'); } catch { /* 已经断了 */ } }
    await this.plan();
  }
}
