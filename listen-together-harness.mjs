// 一起听测试共用的底子（listen-together-test.mjs、self-room-test.mjs）：假的网易云服务 + 两台假的 NEKOPLAY（播放器按本体 Engine / PlayerCommands 的规则模拟），
// 各自装真的 netease.js、netease_beta.js 和 listen_together.js，用虚拟时钟跑，不联网、不等真实时间。
//
// 假服务的返回格式：roomInfo.roomId、inRoom、roomUsers、playlist.displayList.result 来自开源项目 NeteaseCloudMusicApi 的示例页；
// playCommand 是推测的（没有真账号核对过），所以下面用几种写法各跑一遍，还有完全没有这个字段的情况。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { Room } from './relay/room.js';

const src = (f) => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const SCRIPTS = { netease: src('netease.js'), netease_beta: src('netease_beta.js'), listen_together: src('listen_together.js') };

// ---------- 虚拟时钟 ----------
export class Clock {
  constructor() { this.now = 1_800_000_000_000; this.q = []; this.seq = 0; }
  set(fn, ms, every) { const id = ++this.seq; this.q.push({ id, at: this.now + Math.max(0, ms), fn, every }); return id; }
  clear(id) { this.q = this.q.filter((t) => t.id !== id); }
  sleep(ms) { return new Promise((r) => this.set(r, ms)); }
  async flush() { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); }
  async run(ms) {
    const end = this.now + ms;
    await this.flush();
    for (;;) {
      const t = this.q.filter((x) => x.at <= end).sort((a, b) => a.at - b.at || a.id - b.id)[0];
      if (!t) break;
      this.now = Math.max(this.now, t.at);
      if (t.every) t.at = this.now + t.every; else this.clear(t.id);
      t.fn(); await this.flush();
    }
    this.now = end;
  }
}

// ---------- 假网易云 ----------
export const USERS = { tokA: { userId: 1001, nickname: '甲' }, tokB: { userId: 2002, nickname: '乙' } };
const SONGS = new Map(Array.from({ length: 700 }, (_, i) => [String(500 + i), { id: 500 + i, name: '歌' + (500 + i), dt: 60_000, ar: [{ id: 1, name: '歌手' }], al: { id: 1, name: '专辑', picUrl: 'http://p1.music.126.net/x.jpg' } }]));
export class Server {
  constructor(clock, shape = 'nested') { this.clock = clock; this.shape = shape; this.room = null; this.calls = []; this.down = false; this.mail = []; this.skew = 0; this.bad = null; }
  open({ url, form, headers, redirect }) {
    const path = url.replace(/^https:\/\/[^/]+/, '').split('?')[0];
    if (url.startsWith('https://163cn.tv/')) { assert.equal(redirect, false); return { path: 'short', loc: 'https://st.music.163.com/listen-together/share/?songId=500&roomId=' + (this.room ? this.room.id : 'R1') + '&inviterId=1001' }; }
    const user = USERS[(/MUSIC_U=([^;\s]+)/.exec(headers.Cookie || '') || [])[1]];
    if (path.startsWith('/eapi/')) {
      const d = crypto.createDecipheriv('aes-128-ecb', 'e82ckenh8dichen8', null);
      assert.match(form.params, /^[0-9A-F]+$/);
      const [p, json, sum] = (d.update(form.params, 'hex', 'utf8') + d.final('utf8')).split('-36cd479b6b5-');
      assert.equal(p, '/api/' + path.slice(6)); assert.equal(sum, crypto.createHash('md5').update(`nobody${p}use${json}md5forencrypt`).digest('hex'));
      const body = JSON.parse(json), head = typeof body.header === 'string' ? JSON.parse(body.header) : body.header; assert.ok(head.os && head.deviceId);
      return { path: p, body, user };
    }
    const de = (t, k) => { const d = crypto.createDecipheriv('aes-128-cbc', k, '0102030405060708'); return d.update(t, 'base64', 'utf8') + d.final('utf8'); };
    return { path: path.replace('/weapi/', '/api/'), body: JSON.parse(de(de(form.params, 'nK7qPz3Wm9XvL2tR'), '0CoJUm6Qyw8W8jud')), user, web: true };
  }
  async http(o) {
    await this.clock.sleep(80);
    if (this.hang) return new Promise(() => {});
    if (this.down) throw new Error(this.down === true ? '网络错误：Unable to resolve host "music.163.com": No address associated with hostname' : this.down);
    const q = this.open(o);
    if (q.loc) return this.res(302, '', { location: [q.loc] });
    const op = q.path.replace('/api/listen/together/', '');
    if (op !== q.path) { this.calls.push({ op, uid: q.user && q.user.userId, body: q.body, at: this.clock.now, web: !!q.web }); assert.equal(!!q.web, op === 'status/get', op + ' 的加密方式'); }
    const j = this.bad && this.bad(op) || this.answer(op === q.path ? q.path : op, q.body, q.user);
    return this.res(200, JSON.stringify(j));
  }
  res(status, body, headers = {}) { return { status, body, headers: { date: [new Date(this.clock.now + this.skew).toUTCString()], ...headers } }; }
  answer(op, b, user) {
    const ok = (data) => ({ code: 200, data, message: '' });
    if (op === '/api/w/nuser/account/get') return { code: 200, profile: user ? { userId: user.userId, nickname: user.nickname } : null };
    if (op === '/api/v3/song/detail') return { code: 200, songs: JSON.parse(b.c).map((x) => SONGS.get(String(x.id))).filter(Boolean) };
    if (!user) return { code: 301, message: '需要登录' };
    // 私信：返回格式是推测的，和 netease-test.mjs 里的样本一致
    if (op === '/api/msg/private/send') { const [to] = JSON.parse(b.userIds), u = Object.values(USERS).find((x) => x.userId === to); this.mail.unshift({ id: this.mail.length + 1, fromUser: user, toUser: u, time: this.clock.now, msg: JSON.stringify({ type: 6, msg: b.msg }) }); return { code: 200, newMsgs: [] }; }
    if (op === '/api/msg/private/history') return { code: 200, more: false, msgs: this.mail.filter((m) => [m.fromUser.userId, m.toUser.userId].includes(Number(b.userId))) };
    const r = this.room, inside = r && r.users.some((u) => u.userId === user.userId);
    const info = () => ({ roomId: r.id, creatorId: r.creator, ltType: this.ltType, roomUsers: r.users.map((u) => ({ ...u, avatarUrl: 'http://p1.music.126.net/a.jpg' })) });
    switch (op) {
      case 'status/get': return ok({ inRoom: !!inside, roomInfo: inside ? info() : null });
      case 'room/create': assert.equal(b.refer, 'songplay_more'); this.room = { id: 'R' + (++this.clock.seq) + '_abcdef', creator: user.userId, users: [user], list: [], cmd: null }; return ok({ type: 'x', roomInfo: { roomId: this.room.id, creatorId: user.userId, ltType: this.ltType } });
      case 'play/invitation/accept': if (!r || r.id !== b.roomId || String(r.creator) !== String(b.inviterId)) return { code: 400, message: '房间不存在' }; if (!inside) r.users.push(user); return ok({ roomInfo: info() });
    }
    if (!inside || b.roomId !== r.id) return { code: 404, message: '不在房间里' };
    switch (op) {
      case 'end/v2': this.room = null; return ok({ success: true });
      case 'room/check': return ok({ joinable: true });
      case 'heartbeat': assert.ok(b.songId && ['PLAY', 'PAUSE'].includes(b.playStatus) && b.progress >= 0); return ok({});
      case 'sync/list/command/report': { const p = JSON.parse(b.playlistParam); assert.equal(p.commandType, 'REPLACE'); assert.equal(p.version[0].userId, user.userId); r.list = p.displayList; return ok({}); }
      case 'play/command/report': { const c = JSON.parse(b.commandInfo); assert.ok(['PLAY', 'PAUSE', 'GOTO', 'seek'].includes(c.commandType)); assert.equal(typeof c.targetSongId, 'number'); r.cmd = { ...c, userId: user.userId, serverSeq: this.clock.now + this.skew }; return ok({}); }
      case 'sync/playlist/get': return ok({ playlist: { displayList: { result: r.list }, randomList: { result: r.list } }, ...this.command(r.cmd) });
    }
    throw new Error('假服务没有这个接口：' + op);
  }
  command(c) {
    if (!c || this.shape === 'none') return {};
    const { userId, serverSeq, ...info } = c;
    if (this.shape === 'nested') return { playCommand: { commandInfo: info, userId, serverSeq } };
    if (this.shape === 'string') return { playCommand: JSON.stringify({ ...info, userId, serverSeq }) };
    if (this.shape === 'notime') return { playCommand: { ...info, userId } };   // 没有时间：只能从看到它那刻开始算
    throw new Error(this.shape);
  }
  of(op, uid) { return this.calls.filter((c) => c.op === op && (!uid || c.uid === uid)); }
  commands(uid) { return this.of('play/command/report', uid).map((c) => JSON.parse(c.body.commandInfo)); }
}

/** 插件给的曲目 → 播放器里的：带 kind 的是跨设备引用，网易云的歌在本体里没有前缀 */
const hostId = (p, id) => (p === 'netease' ? String(id) : '@' + p + ':' + id);
const fixAll = (l) => l.map((t) => { if (t.kind !== 'plugin') return { source: 'netease', ...t }; const { kind, plugin, id, ...more } = t; return { ...more, id: hostId(plugin, id), source: plugin }; });

// ---------- 假播放器：规则照本体的 Engine、PlayerSnapshot、PlayerCommands ----------
class Player {
  constructor(clock, emit) {
    Object.assign(this, { clock, emit, queue: [], items: [], index: -1, playing: false, loading: false, want: false, opened: false, base: 0, since: 0, mode: 'loop_all', rev: 0, queueRev: 0, blocked: new Set(), n: 0, loadMs: 400, loads: 0, seeks: 0, ended: false, failed: false, can: () => true });
    clock.set(() => this.tickEnd(), 100, 100);
  }
  get track() { return this.queue[this.index] || null; }
  get position() { return this.playing ? this.base + this.clock.now - this.since : this.base; }
  mark() { this.rev++; if (!this.due) this.due = this.clock.set(() => { this.due = null; this.emit(); }, 120); }
  put(q, index) { this.queue = q; this.items = q.map(() => 'q' + (++this.n)); this.index = index; this.queueRev++; }
  hold() { this.base = this.position; this.playing = false; }
  load(i, play, pos = 0) {
    if (!this.queue[i]) return;
    this.hold(); this.loads++; Object.assign(this, { index: i, loading: true, want: play, opened: false, base: pos, ended: false, failed: false }); this.mark();
    const id = ++this.n, t = this.track; this.loadId = id;
    this.clock.set(() => {
      if (this.loadId !== id) return;
      this.loading = false;
      if (!this.blocked.has(t.id) && this.can(t)) { this.opened = true; if (this.want) { this.playing = true; this.since = this.clock.now; } }
      this.mark();
    }, this.loadMs);
  }
  toggle() {
    this.failed = false;
    if (this.loading) { this.want = !this.want; if (!this.want) { this.loadId = 0; this.loading = false; } else if (!this.loadId) this.load(this.index, true, this.base); this.mark(); return; }
    if (!this.opened) return this.load(this.index, true, this.base);
    if (this.playing) { this.want = false; this.hold(); } else { this.want = this.playing = true; this.since = this.clock.now; }
    this.mark();
  }
  seek(ms) { this.seeks++; this.ended = false; this.base = ms; this.since = this.clock.now; this.mark(); }
  next() { this.load((this.index + 1) % this.queue.length, true); }
  /** 来电、拔耳机：声音停了，但不是用户按的 */
  interrupt() { this.hold(); this.mark(); }
  /** 放到一半出错（本体对 advance: 'plugin' 的队列停住不跳） */
  crash() { this.hold(); this.want = false; this.failed = true; this.mark(); }
  tickEnd() { if (this.playing && this.track && this.position >= this.track.duration) { if (this.slot && this.slot.active && this.slot.stepped) { this.base = this.track.duration; this.playing = false; this.ended = true; this.mark(); return; } if (this.mode === 'loop_one') this.seek(0); else this.next(); } }
  snapshot(o) {
    const s = { sessionId: 's', rev: this.rev, queueRev: this.queueRev, at: this.clock.now, itemId: this.items[this.index] || null, playing: this.playing, loading: this.loading, ready: this.opened && !this.loading, want: this.want, ended: this.ended, failed: this.failed,
      index: this.index, track: this.track, mode: this.mode, fm: false, position: Math.round(this.position), duration: this.track ? this.track.duration : 0, queueSize: this.queue.length };
    if (!o || o.queue !== false) Object.assign(s, { queue: this.queue, items: this.items });
    return JSON.parse(JSON.stringify(s));
  }
  // 插件自己的那份队列（本体 QueueSlots）：slot 有值就是开着，active 是不是正用着；没在用的那份放在 parked，按时间往下走
  capture(go) { return { queue: this.queue, index: this.index, pos: this.position, at: this.clock.now, playing: go && this.want && (this.playing || this.loading), mode: this.mode }; }
  swap(p) { this.put(p.queue, p.index); this.mode = p.mode; }
  adopt(p, play) { this.swap(p); if (p.queue.length) this.load(p.index, play, p.pos); else { this.hold(); this.loadId = 0; Object.assign(this, { loading: false, opened: false, want: false, base: 0 }); this.mark(); } }
  /** 停着的那份走到现在 */
  away() {
    const p = this.parked, t = this.clock.now;
    if (p.playing) { p.pos += t - p.at; while (p.queue[p.index] && p.pos >= p.queue[p.index].duration) { p.pos -= p.queue[p.index].duration; p.index = (p.index + 1) % p.queue.length; } }
    p.at = t; return p;
  }
  /** 用户切换看哪份：true 是房间 */
  use(room, play = false) {
    if (!this.slot || this.slot.active === room) return;
    const to = this.away(), from = this.capture(!room); this.parked = from; this.slot.active = room; this.adopt(to, play || to.playing);
  }
  /** 用户在别处点了一张列表：房间锁着就先回到自己的那份 */
  pick(q, i) { if (this.slot && this.slot.active && (this.slot.locked || this.slot.apart)) { this.parked = this.capture(true); this.slot.active = false; } this.put(q, i); this.load(i, true); }
  view(o) {
    if (o.slot === '@own') { if (!this.slot || !this.slot.active) return this.snapshot(o); return JSON.parse(JSON.stringify({ open: true, active: false, queue: this.parked.queue, queueSize: this.parked.queue.length })); }
    if (!this.slot) return { open: false, active: false, track: null, queueSize: 0, queue: [], items: [] };
    if (this.slot.active) return { ...this.snapshot(o), open: true, active: true };
    const p = this.away(), t = p.queue[p.index] || null, rev = -1 - (this.parkedRev || 0);
    return JSON.parse(JSON.stringify({ open: true, active: false, queueRev: rev, at: p.at, playing: p.playing, loading: false, ready: !!t, index: p.index, mode: p.mode, position: Math.round(p.pos), duration: t ? t.duration : 0, track: t, queueSize: p.queue.length,
      ...(o.queue === false ? {} : { queue: p.queue, items: p.queue.map((x, i) => 'p' + rev + '-' + i) }) }));
  }
  slotOp(c) {
    const fail = (reason) => ({ ok: false, reason, message: reason });
    if (c.op === 'openQueue') {
      const how = { locked: !!c.locked, apart: !!c.apart, stepped: c.advance === 'plugin' };
      if (this.slot) { Object.assign(this.slot, how); if (!this.slot.active && c.use !== false) this.use(true); return { ok: true }; }
      this.slot = { active: true, ...how, seeded: c.from === 'current' };
      this.parked = this.capture(false); if (c.from !== 'current') this.adopt({ queue: [], index: -1, pos: 0, mode: 'loop_all' }, false);
      return { ok: true };
    }
    if (c.op === 'closeQueue') {
      const s = this.slot, mine = this.parked; this.slot = null; if (!s || !s.active) return { ok: true };
      const i = s.seeded && this.track ? mine.queue.findIndex((t) => t.id === this.track.id) : -1;
      if (i >= 0) this.swap({ ...mine, index: i }); else this.adopt(mine, false);
      return { ok: true };
    }
    if (c.op === 'useQueue') { if (this.slot) this.use(true, c.play); return { ok: true }; }
    if (c.op === 'leaveQueue') { if (this.slot) this.use(false, c.play); return { ok: true }; }
    if (!this.slot) return fail('closed');
    if (c.op === 'queueStatus') { assert.ok(!c.tone || (['ok', 'busy', 'bad'].includes(c.tone) && c.text)); this.slot.status = c.tone ? { tone: c.tone, text: c.text, live: !!c.live } : null; return { ok: true }; }
    if (this.slot.active) return null;
    const p = this.away(), q = p.queue, items = this.view({}).items, fix = fixAll;
    if (!['play', 'pause', 'seek'].includes(c.op)) this.parkedRev = (this.parkedRev || 0) + 1;
    switch (c.op) {
      case 'play': p.playing = true; break;
      case 'pause': p.playing = false; break;
      case 'seek': p.pos = c.position; break;
      case 'playItem': { const i = items.indexOf(c.item); if (i < 0) return fail('not_found'); Object.assign(p, { index: i, pos: c.position || 0, playing: true }); break; }
      case 'replace': Object.assign(p, { queue: fix(c.tracks), index: c.index, pos: c.position || 0, playing: c.play !== false, mode: c.mode || p.mode }); break;
      case 'add': { const at = c.after === 'current' ? p.index + 1 : q.length; p.queue = [...q.slice(0, at), ...fix(c.tracks), ...q.slice(at)]; if (p.index < 0) p.index = 0; break; }
      case 'swap': if (!q[p.index] || fix(c.tracks)[c.index].id !== q[p.index].id) return fail('conflict'); Object.assign(p, { queue: fix(c.tracks), index: c.index }); break;
      case 'clearUpcoming': Object.assign(p, { queue: [q[p.index]], index: 0 }); break;
      default: throw new Error('假播放器没有 ' + c.op);
    }
    return { ok: true };
  }
  async execute(c) {
    await this.clock.sleep(5);
    if (c.slot) { assert.equal(c.slot, 'room'); const r = this.slotOp(c); if (r) return r; }
    const fail = (reason) => ({ ok: false, reason, message: reason, snapshot: this.snapshot({ queue: false }) });
    const fix = fixAll;
    switch (c.op) {
      case 'play': if (!this.playing && !(this.loading && this.want)) { if (!this.track) return fail('empty'); this.toggle(); } break;
      case 'pause': if ((this.loading && this.want) || this.playing) this.toggle(); break;
      case 'seek': if (!this.track) return fail('empty'); this.seek(c.position); break;
      case 'playItem': { const i = this.items.indexOf(c.item); if (i < 0) return fail('not_found'); this.load(i, true, c.position || 0); break; }
      case 'replace': if (!c.tracks.length) return fail('invalid'); this.put(fix(c.tracks), c.index); if (c.mode) this.mode = c.mode; this.load(c.index, c.play !== false, c.position || 0); break;
      case 'add': { const t = fix(c.tracks), at = c.after === 'current' ? this.index + 1 : this.queue.length; if (!this.queue.length) { this.put(t, 0); this.load(0, false); break; } this.queue = [...this.queue.slice(0, at), ...t, ...this.queue.slice(at)]; this.items = [...this.items.slice(0, at), ...t.map(() => 'q' + (++this.n)), ...this.items.slice(at)]; this.queueRev++; this.mark(); break; }
      case 'swap': { const l = fix(c.tracks); if (!this.track || l[c.index].id !== this.track.id) return fail('conflict'); this.put(l, c.index); this.mark(); break; }
      case 'mode': this.mode = c.mode; this.mark(); break;
      case 'clearUpcoming': this.items = [this.items[this.index]]; this.queue = [this.track]; this.index = 0; this.queueRev++; this.mark(); break;
      default: throw new Error('假播放器没有 ' + c.op);
    }
    if (c.wait && ['playItem', 'replace'].includes(c.op)) {
      const t = this.track;
      while (this.loading) { await this.clock.sleep(100); if (this.track !== t) return fail('superseded'); }
      if (!this.opened) return fail('load_failed');
    }
    return { ok: true, settled: true, snapshot: this.snapshot({ queue: false }) };
  }
}

// ---------- 一台装了两个插件的 NEKOPLAY ----------
export class App {
  /** [ncm]：在哪个音源插件里登录 */
  constructor(clock, server, token, ncm = 'netease', more = {}) {
    Object.assign(this, { clock, server, ncm, regs: {}, subs: {}, copied: '', opens: [], confirm: true, stores: { netease: new Map(), netease_beta: new Map(), listen_together: new Map() } });
    // 自建房间用的：装着哪些音源、每个音源里能放哪些歌、连中转服务的延迟、这台设备的时钟差多少
    Object.assign(this, { sources: ['netease'], has: () => true, relay: null, delay: 40, skew: 0, pairs: [], pairOk: true, answers: [], secure: new Map(), toasts: [], finds: [], conns: new Set(), net: true, wrong: 0 }, more);
    this.player = new Player(clock, () => (this.subs.onPlayerChange || []).slice().forEach((f) => f({})));
    this.player.can = (t) => { const m = /^@(\w+):/.exec(t.id), p = m ? m[1] : t.source === 'local' ? '' : 'netease'; return !p || (this.sources.includes(p) || p === 'netease_beta') && this.has(p, t); };
    if (token) this.stores[ncm].set('cookie', JSON.stringify('MUSIC_U=' + token + '; __csrf=abc'));
    this.boot();
  }
  boot() {
    this.subs = {}; this.timers = new Set(); this.float = null;
    for (const id of Object.keys(SCRIPTS)) {
      if (id !== 'listen_together' && this.noNcm) { delete this.regs[id]; continue; }
      const { clock, server } = this, store = this.stores[id], app = this, perms = id !== 'listen_together' ? ['network'] : ['player'];
      const need = (p) => { if (!perms.includes(p)) throw new Error(id + ' 没有 ' + p + ' 权限'); };
      const FakeDate = class extends Date { constructor(...a) { a.length ? super(...a) : super(clock.now + app.skew); } static now() { return clock.now + app.skew; } };
      const has = (n) => !(app.old && ['player.queues@2', 'nodes.status', 'player.queues@3', 'player.matchTrack', 'nodes.page', 'ui.float'].includes(n)) && !(app.lacks || []).includes(n);
      const nk = {
        http: async (o) => { if (id === 'listen_together') return app.relay.http(app, o); need('network'); const r = await server.http(o); return { ...r, header: (n) => (r.headers[n] || [])[0], json: () => JSON.parse(r.body) }; },
        md5: (s) => crypto.createHash('md5').update(s).digest('hex'),
        aes: ({ data, key, iv, mode }) => { const c = crypto.createCipheriv(mode === 'ecb' ? 'aes-128-ecb' : 'aes-128-cbc', key, mode === 'ecb' ? null : iv); return Buffer.concat([c.update(data, 'utf8'), c.final()]).toString('base64'); },
        store: { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => { v == null ? store.delete(k) : store.set(k, JSON.stringify(v)); } },
        player: { snapshot: (o) => { need('player'); return o && o.slot ? app.player.view(o) : app.player.snapshot(o); }, execute: (c) => { need('player'); return app.player.execute(JSON.parse(JSON.stringify(c))); },
          refOf: (t) => { const m = /^@(\w+):(.*)/.exec(t.id); return t.source === 'local' ? { kind: 'local', name: t.title } : { kind: 'plugin', plugin: m ? m[1] : 'netease', id: m ? m[2] : String(t.id) }; },
          matchTrack: async (r) => { need('player'); return app.match(JSON.parse(JSON.stringify(r))); } },
        net: { pair: async (u) => { app.pairs.push(u); return app.pairOk; }, session: (u, o) => app.relay.connect(app, u, o) },
        secureStorage: { get: async (k) => app.secure.get(k) ?? null, set: async (k, v) => { v == null ? app.secure.delete(k) : app.secure.set(k, v); }, remove: async (k) => { app.secure.delete(k); } },
        bus: { peers: () => Object.keys(app.regs).filter((x) => x !== id && app.regs[x].onPluginMessage).map((x) => ({ id: x, name: x, version: '1' })),
          send: async (to, topic, data) => { assert.ok(JSON.stringify(data).length < 256 << 10); const r = await app.regs[to].onPluginMessage({ from: app.as || id, topic, data: JSON.parse(JSON.stringify(data)) }); const out = r === undefined ? null : JSON.parse(JSON.stringify(r)); assert.ok(!/tok[AB]|MUSIC_U|csrf/.test(JSON.stringify(out)), '登录信息不能出网易云插件'); return out; } },
        ui: { refresh() {}, float: (o) => { app.float = o ? JSON.parse(JSON.stringify(o)) : null; }, toast: (t) => { app.toasts.push(t); }, prompt: async () => app.answers.shift() ?? null, choose: async (title, l) => { app.choices = JSON.parse(JSON.stringify(l)); return app.pick ?? null; }, copy: (t) => { app.copied = t; }, confirm: async () => app.confirm, qr: { show: async (t) => { app.qr = t; return true; } } },
        // 宿主弹窗：用户挑了 pickTo 点发送；没挑就是取消
        messages: { compose: async (o) => { app.composed = { ...o }; if (!app.pickTo) return { ok: false, reason: 'cancelled', message: '' }; try { await app.regs[o.source].sendMessage(app.pickTo, o.text); return { ok: true, name: '乙' }; } catch (e) { return { ok: false, reason: 'unknown', message: e.message }; } } },
        on: (e, f) => { (this.subs[e] = this.subs[e] || []).push(f); }, off: (e, f) => { this.subs[e] = (this.subs[e] || []).filter((x) => x !== f); },
        host: { has, version: '0.8.6', platform: 'desktop', lang: 'zh-CN' }, log() {},
        register: (r) => { this.regs[id] = r; }, registerFeature: (r) => { this.regs[id] = r; },
      };
      const set = (every) => (fn, ms) => { const t = clock.set(fn, ms, every ? ms : 0); this.timers.add(t); return t; };
      vm.runInContext(SCRIPTS[id], vm.createContext({ nk, console, Date: FakeDate, setTimeout: set(false), setInterval: set(true), clearTimeout: (t) => clock.clear(t), clearInterval: (t) => clock.clear(t) }), { filename: id + '.js' });
    }
  }
  /** App 被杀掉再打开：脚本状态没了，存储还在 */
  restart() { this.timers.forEach((t) => this.clock.clear(t)); if (this.player.slot && this.player.slot.active) { const m = this.player.parked; this.player.slot = null; this.player.adopt(m, false); } this.player.slot = null; this.boot(); }
  /** 本体的 matchTrack：先认原音源，再去别的音源里找同一版（多 [wrong] 毫秒的时长） */
  async match(r) {
    this.finds.push(r.title); await this.clock.sleep(this.findMs || 800);
    const as = (p, id, more) => ({ id: hostId(p, id), title: r.title, artist: r.artist, album: r.album, duration: r.duration, cover: '', source: p, ...more });
    const base = { ok: true, via: '', candidates: [], reason: '', message: '', track: null };
    if (r.kind === 'plugin' && this.sources.includes(r.plugin)) { const t = as(r.plugin, r.id); if (this.has(r.plugin, t)) return { ...base, level: 'same', track: t, via: r.plugin }; }
    for (const p of this.sources) { if (p === r.plugin) continue; const t = as(p, 'm' + (r.id || r.title), { duration: r.duration + this.wrong }); if (this.has(p, t)) return { ...base, level: 'sure', track: t, via: p === 'qqmusic' ? 'QQ 音乐' : p }; }
    return { ...base, level: (this.maybe || []).includes(r.title) ? 'maybe' : 'none', reason: 'not_found' };
  }
  get ui() { return this.regs.listen_together; }
  async act(a, value, more) { const p = this.ui.onAction(a, { value, ...more }); let r; p.then((x) => { r = x; }); for (let i = 0; i < 300 && r === undefined; i++) await this.clock.run(100); assert.ok(r !== undefined, a + ' 没有返回'); return r; }
  /** 一页上的字；[route] 同宿主的 ctx.route */
  page(route) {
    const out = [], walk = (n) => { if (!n) return; for (const k of ['text', 'title', 'sub', 'label', 'trailing']) if (n[k]) out.push(n[k]); (n.options || []).forEach((o) => out.push(o.label)); [n.header, ...(n.children || []), n.footer].forEach(walk); };
    const tree = JSON.parse(JSON.stringify(this.ui.render({ route }))); assert.equal(tree.type, 'page'); walk(tree); this.tree = tree; return out.join('\n');
  }
  /** 用户能看到的全部：在房间里是几个标签（聊天另看，看了就算读过），不在房间里是首页两栏 */
  text() {
    if (this.float) return ['list', 'people', 'more'].map((x) => this.page('room/' + x)).join('\n');
    return ['self', 'ncm'].map((x) => { this.ui.onAction('side', { value: x }); return this.page(''); }).join('\n');
  }
  play(ids, i = 0) { this.player.pick(ids.map((id) => track(id, this.ncm)), i); }
  get lamp() { const s = this.player.slot && this.player.slot.status; return s ? s.tone + (s.live ? '' : '!') : ''; }
  life(type, x) { this.ui.onLifecycle({ type, ...x }); }
  get now() { return { id: this.player.track && this.player.track.id.replace(/^@netease_beta:/, ''), playing: this.player.playing, pos: this.player.position }; }
}
export const track = (id, source = 'netease') => ({ id: source === 'netease_beta' ? '@netease_beta:' + id : String(id), title: '歌' + id, artist: '歌手', album: '专辑', duration: 60_000, cover: '', source });

// ---------- 假中转服务：规则用真的 relay/room.js，网络用虚拟时钟模拟 ----------
export class Relay {
  constructor(clock, key = 'room-key-12345') { Object.assign(this, { clock, key, rooms: new Map(), n: 0, http429: false, log: [] }); }
  make(code) {
    const now = () => this.clock.now;
    const room = new Room(null, { now, random: Math.random, token: () => 'secret' + (++this.n), save() {}, send: (c, m) => c.deliver(m), close: (c, code, why) => c.end(code, why), seen: (c) => c.seen });
    this.rooms.set(code, room); return room;
  }
  async http(app, o) {
    await this.clock.sleep(app.delay * 2);
    if (!app.net) throw new Error('Unable to resolve host');
    const res = (status, body) => ({ status, body: typeof body === 'string' ? body : JSON.stringify(body), headers: {} });
    if (this.http429) return res(429, '<html>error code: 1027</html>');
    const path = o.url.replace(/^https?:\/\/[^/]+/, ''); this.log.push(path);
    if (path === '/v1/health') return res(200, { ok: true, ready: true });
    if (path === '/v1/rooms') {
      if (o.headers.Authorization !== 'Bearer ' + this.key) return res(403, { ok: false, why: 'key', message: '开房口令不对' });
      const code = 'ROOM2345678' + 'ABCDEFGH'[this.rooms.size]; return res(200, { ok: true, code, token: this.make(code).create() });
    }
    const r = this.rooms.get(path.slice('/v1/rooms/'.length)); return r && r.open ? res(200, { ok: true }) : res(404, { ok: false, why: 'missing', message: '房间不存在或者已经结束' });
  }
  connect(app, url) {
    const { clock } = this, ws = {}, room = this.rooms.get(url.split('/').pop());
    const conn = { app, up: false, dead: false, seen: clock.now,
      deliver: (m) => { const s = JSON.stringify(m); clock.set(() => { if (!conn.dead && app.net) ws.onMessage && ws.onMessage(s); }, app.delay); },
      end: (code, why) => { if (conn.dead) return; conn.over = true; clock.set(() => conn.lose(code, why), app.delay); },
      lose: (code, reason) => { if (conn.dead) return; conn.dead = true; app.conns.delete(conn); if (room) room.gone(conn); ws.onClose && ws.onClose({ code, reason: reason || '', willRetry: false }); } };
    ws.send = (d) => {
      if (!conn.up || conn.dead) return false; const s = typeof d === 'string' ? d : JSON.stringify(d); this.log.push(s);
      clock.set(() => { if (conn.dead || conn.over || !app.net) return; conn.seen = clock.now; if (s === 'ping') clock.set(() => { if (!conn.dead && app.net) ws.onMessage && ws.onMessage('pong'); }, app.delay); else room.message(conn, s); }, app.delay); return true;
    };
    ws.close = () => { if (conn.dead) return; conn.dead = true; app.conns.delete(conn); clock.set(() => { if (room) room.gone(conn); }, app.delay); };
    app.conns.add(conn);
    clock.set(() => { if (conn.dead) return; if (!app.net || this.http429) return conn.lose(1006, 'connect failed'); conn.up = true; ws.onOpen && ws.onOpen(); if (!room || !room.open) conn.end(4004, '房间不存在'); }, app.delay * 2);
    return ws;
  }
  /** 断网、恢复 */
  cut(app, on = false) { app.net = on; if (!on) for (const c of [...app.conns]) c.lose(1006, 'Software caused connection abort'); }
}
