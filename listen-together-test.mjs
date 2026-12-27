#!/usr/bin/env node
// 一起听的两端联调测试：假的网易云服务 + 两台假的 NEKOPLAY（播放器按本体 Engine / PlayerCommands 的规则模拟），
// 各自装真的 netease.js、netease_beta.js 和 listen_together.js，用虚拟时钟跑，不联网、不等真实时间。
//
// 假服务的返回格式：roomInfo.roomId、inRoom、roomUsers、playlist.displayList.result 来自开源项目 NeteaseCloudMusicApi 的示例页；
// playCommand 是推测的（没有真账号核对过），所以下面用几种写法各跑一遍，还有完全没有这个字段的情况。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const src = (f) => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8');
const SCRIPTS = { netease: src('netease.js'), netease_beta: src('netease_beta.js'), listen_together: src('listen_together.js') };

// ---------- 虚拟时钟 ----------
class Clock {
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
const USERS = { tokA: { userId: 1001, nickname: '甲' }, tokB: { userId: 2002, nickname: '乙' } };
const SONGS = new Map(Array.from({ length: 700 }, (_, i) => [String(500 + i), { id: 500 + i, name: '歌' + (500 + i), dt: 60_000, ar: [{ id: 1, name: '歌手' }], al: { id: 1, name: '专辑', picUrl: 'http://p1.music.126.net/x.jpg' } }]));
class Server {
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

// ---------- 假播放器：规则照本体的 Engine、PlayerSnapshot、PlayerCommands ----------
class Player {
  constructor(clock, emit) {
    Object.assign(this, { clock, emit, queue: [], items: [], index: -1, playing: false, loading: false, want: false, opened: false, base: 0, since: 0, mode: 'loop_all', rev: 0, queueRev: 0, blocked: new Set(), n: 0, loadMs: 400, loads: 0, seeks: 0 });
    clock.set(() => this.tickEnd(), 100, 100);
  }
  get track() { return this.queue[this.index] || null; }
  get position() { return this.playing ? this.base + this.clock.now - this.since : this.base; }
  mark() { this.rev++; if (!this.due) this.due = this.clock.set(() => { this.due = null; this.emit(); }, 120); }
  put(q, index) { this.queue = q; this.items = q.map(() => 'q' + (++this.n)); this.index = index; this.queueRev++; }
  hold() { this.base = this.position; this.playing = false; }
  load(i, play, pos = 0) {
    this.hold(); this.loads++; Object.assign(this, { index: i, loading: true, want: play, opened: false, base: pos }); this.mark();
    const id = ++this.n, t = this.track; this.loadId = id;
    this.clock.set(() => {
      if (this.loadId !== id) return;
      this.loading = false;
      if (!this.blocked.has(t.id)) { this.opened = true; if (this.want) { this.playing = true; this.since = this.clock.now; } }
      this.mark();
    }, this.loadMs);
  }
  toggle() {
    if (this.loading) { this.want = !this.want; if (!this.want) { this.loadId = 0; this.loading = false; } else if (!this.loadId) this.load(this.index, true, this.base); this.mark(); return; }
    if (!this.opened) return this.load(this.index, true, this.base);
    if (this.playing) { this.want = false; this.hold(); } else { this.want = this.playing = true; this.since = this.clock.now; }
    this.mark();
  }
  seek(ms) { this.seeks++; this.base = ms; this.since = this.clock.now; this.mark(); }
  next() { this.load((this.index + 1) % this.queue.length, true); }
  tickEnd() { if (this.playing && this.track && this.position >= this.track.duration) { if (this.mode === 'loop_one') this.seek(0); else this.next(); } }
  snapshot(o) {
    const s = { sessionId: 's', rev: this.rev, queueRev: this.queueRev, at: this.clock.now, itemId: this.items[this.index] || null, playing: this.playing, loading: this.loading, ready: this.opened && !this.loading,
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
  pick(q, i) { if (this.slot && this.slot.active && this.slot.locked) { this.parked = this.capture(true); this.slot.active = false; } this.put(q, i); this.load(i, true); }
  view(o) {
    if (!this.slot) return { open: false, active: false, track: null, queueSize: 0, queue: [], items: [] };
    if (this.slot.active) return { ...this.snapshot(o), open: true, active: true };
    const p = this.away(), t = p.queue[p.index] || null, rev = -1 - (this.parkedRev || 0);
    return JSON.parse(JSON.stringify({ open: true, active: false, queueRev: rev, at: p.at, playing: p.playing, loading: false, ready: !!t, index: p.index, mode: p.mode, position: Math.round(p.pos), duration: t ? t.duration : 0, track: t, queueSize: p.queue.length,
      ...(o.queue === false ? {} : { queue: p.queue, items: p.queue.map((x, i) => 'p' + rev + '-' + i) }) }));
  }
  slotOp(c) {
    const fail = (reason) => ({ ok: false, reason, message: reason });
    if (c.op === 'openQueue') {
      if (this.slot) { this.slot.locked = !!c.locked; if (!this.slot.active && c.use !== false) this.use(true); return { ok: true }; }
      this.slot = { active: true, locked: !!c.locked, seeded: c.from === 'current' };
      this.parked = this.capture(false); if (c.from !== 'current') this.adopt({ queue: [], index: -1, pos: 0, mode: 'loop_all' }, false);
      return { ok: true };
    }
    if (c.op === 'closeQueue') {
      const s = this.slot, mine = this.parked; this.slot = null; if (!s || !s.active) return { ok: true };
      const i = s.seeded && this.track ? mine.queue.findIndex((t) => t.id === this.track.id) : -1;
      if (i >= 0) this.swap({ ...mine, index: i }); else this.adopt(mine, false);
      return { ok: true };
    }
    if (c.op === 'leaveQueue') { if (this.slot) this.use(false, c.play); return { ok: true }; }
    if (!this.slot) return fail('closed');
    if (c.op === 'queueStatus') { assert.ok(!c.tone || (['ok', 'busy', 'bad'].includes(c.tone) && c.text)); this.slot.status = c.tone ? { tone: c.tone, text: c.text, live: !!c.live } : null; return { ok: true }; }
    if (this.slot.active) return null;
    const p = this.away(), q = p.queue, items = this.view({}).items, fix = (l) => l.map((t) => ({ source: 'netease', ...t }));
    if (!['play', 'pause', 'seek'].includes(c.op)) this.parkedRev = (this.parkedRev || 0) + 1;
    switch (c.op) {
      case 'play': p.playing = true; break;
      case 'pause': p.playing = false; break;
      case 'seek': p.pos = c.position; break;
      case 'playItem': { const i = items.indexOf(c.item); if (i < 0) return fail('not_found'); Object.assign(p, { index: i, pos: c.position || 0, playing: true }); break; }
      case 'replace': Object.assign(p, { queue: fix(c.tracks), index: c.index, pos: c.position || 0, playing: c.play !== false, mode: c.mode || p.mode }); break;
      case 'add': { const at = c.after === 'current' ? p.index + 1 : q.length; p.queue = [...q.slice(0, at), ...fix(c.tracks), ...q.slice(at)]; if (p.index < 0) p.index = 0; break; }
      case 'clearUpcoming': Object.assign(p, { queue: [q[p.index]], index: 0 }); break;
      default: throw new Error('假播放器没有 ' + c.op);
    }
    return { ok: true };
  }
  async execute(c) {
    await this.clock.sleep(5);
    if (c.slot) { assert.equal(c.slot, 'room'); const r = this.slotOp(c); if (r) return r; }
    const fail = (reason) => ({ ok: false, reason, message: reason, snapshot: this.snapshot({ queue: false }) });
    const fix = (l) => l.map((t) => ({ source: 'netease', ...t }));
    switch (c.op) {
      case 'play': if (!this.playing && !(this.loading && this.want)) { if (!this.track) return fail('empty'); this.toggle(); } break;
      case 'pause': if ((this.loading && this.want) || this.playing) this.toggle(); break;
      case 'seek': if (!this.track) return fail('empty'); this.seek(c.position); break;
      case 'playItem': { const i = this.items.indexOf(c.item); if (i < 0) return fail('not_found'); this.load(i, true, c.position || 0); break; }
      case 'replace': if (!c.tracks.length) return fail('invalid'); this.put(fix(c.tracks), c.index); if (c.mode) this.mode = c.mode; this.load(c.index, c.play !== false, c.position || 0); break;
      case 'add': { const t = fix(c.tracks), at = c.after === 'current' ? this.index + 1 : this.queue.length; if (!this.queue.length) { this.put(t, 0); this.load(0, false); break; } this.queue = [...this.queue.slice(0, at), ...t, ...this.queue.slice(at)]; this.items = [...this.items.slice(0, at), ...t.map(() => 'q' + (++this.n)), ...this.items.slice(at)]; this.queueRev++; this.mark(); break; }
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
class App {
  /** [ncm]：在哪个音源插件里登录 */
  constructor(clock, server, token, ncm = 'netease') {
    Object.assign(this, { clock, server, ncm, regs: {}, subs: {}, copied: '', opens: [], confirm: true, stores: { netease: new Map(), netease_beta: new Map(), listen_together: new Map() } });
    this.player = new Player(clock, () => (this.subs.onPlayerChange || []).slice().forEach((f) => f({})));
    if (token) this.stores[ncm].set('cookie', JSON.stringify('MUSIC_U=' + token + '; __csrf=abc'));
    this.boot();
  }
  boot() {
    this.subs = {}; this.timers = new Set();
    for (const id of Object.keys(SCRIPTS)) {
      const { clock, server } = this, store = this.stores[id], app = this, perms = id !== 'listen_together' ? ['network'] : ['player'];
      const need = (p) => { if (!perms.includes(p)) throw new Error(id + ' 没有 ' + p + ' 权限'); };
      const FakeDate = class extends Date { constructor(...a) { a.length ? super(...a) : super(clock.now); } static now() { return clock.now; } };
      const has = (n) => !(app.old && ['player.queues@2', 'nodes.status'].includes(n));
      const nk = {
        http: async (o) => { need('network'); const r = await server.http(o); return { ...r, header: (n) => (r.headers[n] || [])[0], json: () => JSON.parse(r.body) }; },
        md5: (s) => crypto.createHash('md5').update(s).digest('hex'),
        aes: ({ data, key, iv, mode }) => { const c = crypto.createCipheriv(mode === 'ecb' ? 'aes-128-ecb' : 'aes-128-cbc', key, mode === 'ecb' ? null : iv); return Buffer.concat([c.update(data, 'utf8'), c.final()]).toString('base64'); },
        store: { get: (k) => (store.has(k) ? JSON.parse(store.get(k)) : null), set: (k, v) => { v == null ? store.delete(k) : store.set(k, JSON.stringify(v)); } },
        player: { snapshot: (o) => { need('player'); return o && o.slot ? app.player.view(o) : app.player.snapshot(o); }, execute: (c) => { need('player'); return app.player.execute(JSON.parse(JSON.stringify(c))); } },
        bus: { peers: () => Object.keys(app.regs).filter((x) => x !== id && app.regs[x].onPluginMessage).map((x) => ({ id: x, name: x, version: '1' })),
          send: async (to, topic, data) => { assert.ok(JSON.stringify(data).length < 256 << 10); const r = await app.regs[to].onPluginMessage({ from: app.as || id, topic, data: JSON.parse(JSON.stringify(data)) }); const out = r === undefined ? null : JSON.parse(JSON.stringify(r)); assert.ok(!/tok[AB]|MUSIC_U|csrf/.test(JSON.stringify(out)), '登录信息不能出网易云插件'); return out; } },
        ui: { refresh() {}, toast() {}, copy: (t) => { app.copied = t; }, confirm: async () => app.confirm, qr: { show: async (t) => { app.qr = t; return true; } } },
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
  get ui() { return this.regs.listen_together; }
  async act(a, value) { const p = this.ui.onAction(a, { value }); let r; p.then((x) => { r = x; }); for (let i = 0; i < 300 && r === undefined; i++) await this.clock.run(100); assert.ok(r !== undefined, a + ' 没有返回'); return r; }
  text() { const out = []; const walk = (n) => { if (n.text) out.push(n.text); if (n.title) out.push(n.title); if (n.label) out.push(n.label); (n.children || []).forEach(walk); }; walk(JSON.parse(JSON.stringify(this.ui.render()))); return out.join('\n'); }
  play(ids, i = 0) { this.player.pick(ids.map((id) => track(id, this.ncm)), i); }
  get lamp() { const s = this.player.slot && this.player.slot.status; return s ? s.tone + (s.live ? '' : '!') : ''; }
  life(type, x) { this.ui.onLifecycle({ type, ...x }); }
  get now() { return { id: this.player.track && this.player.track.id.replace(/^@netease_beta:/, ''), playing: this.player.playing, pos: this.player.position }; }
}
const track = (id, source = 'netease') => ({ id: source === 'netease_beta' ? '@netease_beta:' + id : String(id), title: '歌' + id, artist: '歌手', album: '专辑', duration: 60_000, cover: '', source });
const near = (a, b, what, max = 2000) => { assert.equal(a.now.id, b.now.id, what + '：同一首歌'); assert.equal(a.now.playing, b.now.playing, what + '：都在放 / 都停着'); assert.ok(Math.abs(a.now.pos - b.now.pos) < max, `${what}：进度差 ${a.now.pos - b.now.pos}ms`); };

async function setup(shape, { join = true, a = 'netease', b = 'netease' } = {}) {
  const clock = new Clock(), server = new Server(clock, shape), A = new App(clock, server, 'tokA', a), B = new App(clock, server, 'tokB', b);
  A.play([500, 501, 502, 503]); await clock.run(3000);
  assert.match((await A.act('create')).toast, /房间开好了/);
  await A.act('copy');
  if (join) { assert.equal((await B.act('join', '来和我一起听 ' + A.copied + ' （来自网易云音乐）')).toast, '已经进房'); await clock.run(6000); }
  return { clock, server, A, B };
}

const tests = {};
for (const shape of ['nested', 'string', 'notime']) tests[`跟听：换歌、暂停、拖进度、改列表都跟上（playCommand 写法 ${shape}）`] = async () => {
  const { clock, server, A, B } = await setup(shape), slack = shape === 'notime' ? 5000 : 2000;
  near(A, B, '刚进房', shape === 'notime' ? 12000 : slack);
  assert.deepEqual(B.player.queue.map((t) => t.id), ['500', '501', '502', '503']);
  A.player.load(2, true); await clock.run(7000); near(A, B, '换歌', slack);
  A.player.toggle(); await clock.run(8000); near(A, B, '暂停', slack);
  A.player.toggle(); await clock.run(12000); near(A, B, '继续', slack);
  A.player.seek(40_000); await clock.run(8000); near(A, B, '拖进度', slack);
  const loads = B.player.loads;
  A.player.execute({ op: 'add', tracks: [track(510)], after: 'end' });
  await clock.run(6000);
  assert.deepEqual([...B.player.queue.map((t) => t.id)].sort(), ['500', '501', '502', '503', '510'], '新加的歌同步过去');
  assert.equal(B.player.loads, loads, '改列表不打断正在放的歌');
  await clock.run(90_000); near(A, B, '自然放完、连着放下去', slack);
  assert.equal(server.commands(2002).length, 0, '跟听的一方不发播放指令，不会形成循环');
  assert.ok(B.text().includes('正在跟着听'), B.text());
};
for (const [a, b] of [['netease_beta', 'netease'], ['netease', 'netease_beta']]) tests[`音源插件可以不一样：房主 ${a}，跟听 ${b}`] = async () => {
  const { clock, server, A, B } = await setup('nested', { a, b }); near(A, B, '进房');
  assert.equal(B.player.track.source, b); assert.deepEqual(server.room.list, ['500', '501', '502', '503'], '发出去的是网易云的歌曲号');
  A.player.load(3, true); await clock.run(8000); near(A, B, '换歌'); B.restart(); await B.act('resume'); await clock.run(8000); near(A, B, '重开后还用原来那个插件');
};
tests['设置里关掉：退出房间'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  assert.equal([...A.ui.settings].map((x) => x.section + ' ' + x.type + ' ' + x.default).join(), 'labs switch false');
  await A.act('enable', true); assert.ok(server.room); await A.act('enable', false); await clock.run(500); assert.equal(server.room, null);
};
tests['房主：发出去的指令和次数合理，换歌缓冲完再报'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  const first = server.calls.map((c) => c.op);
  assert.deepEqual(first.slice(0, 4), ['status/get', 'room/create', 'sync/list/command/report', 'play/command/report']);
  await clock.run(30_000);
  assert.deepEqual(server.commands().map((c) => c.commandType), ['GOTO'], '一直在放时不重复发指令');
  assert.ok(server.of('heartbeat').length >= 2);
  A.player.load(1, true); await clock.run(300); assert.equal(server.commands().length, 1, '还在缓冲，先不报');
  await clock.run(2000);
  const c = server.commands().at(-1); assert.equal(c.commandType, 'GOTO'); assert.equal(c.targetSongId, 501); assert.equal(c.formerSongId, '500'); assert.ok(c.progress < 1500);
  const seqs = server.commands().map((x) => x.clientSeq); assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b)); assert.equal(new Set(seqs).size, seqs.length);
  A.player.toggle(); await clock.run(1500); assert.equal(server.commands().at(-1).commandType, 'PAUSE');
  assert.match((await A.act('leave')).toast, /结束/); assert.equal(server.room, null); assert.equal(A.clock.q.filter((t) => A.timers.has(t.id)).length, 0, '退出后不留定时器');
};
tests['朋友操作：房主照做，而且不发回去'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  server.room.users.push(USERS.tokB); await clock.run(6000);
  const n = server.commands().length;
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 502, clientSeq: 1, userId: 2002, serverSeq: clock.now }; await clock.run(8000);
  assert.equal(A.now.id, '502'); assert.ok(A.now.playing); assert.equal(server.commands(1001).length, n, '照做之后不再报一遍');
  server.room.cmd = { commandType: 'PAUSE', playStatus: 'PAUSE', progress: 9000, targetSongId: 502, clientSeq: 2, userId: 2002, serverSeq: clock.now }; await clock.run(12000);
  assert.equal(A.now.playing, false); assert.equal(server.commands(1001).length, n);
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 600, clientSeq: 3, userId: 2002, serverSeq: clock.now }; await clock.run(14000);
  assert.equal(A.now.id, '600', '朋友点了列表里没有的歌：加进来再放'); assert.ok(server.room.list.includes('600'));
  await A.act('friend', false);
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 500, clientSeq: 4, userId: 2002, serverSeq: clock.now }; await clock.run(8000);
  assert.equal(A.now.id, '600', '关掉「朋友也能控制」后不理');
};
tests['跟听：本机放不了的歌说明原因、停着等，换下一首接着跟'] = async () => {
  const { clock, A, B } = await setup('nested');
  B.player.blocked.add('501'); A.player.load(1, true); await clock.run(9000);
  assert.equal(B.now.id, '501'); assert.equal(B.now.playing, false); assert.match(B.text(), /「歌501」本机放不了/);
  const loads = B.player.loads; await clock.run(20_000); assert.equal(B.player.loads, loads, '不反复重试');
  A.player.load(2, true); await clock.run(8000); near(A, B, '下一首'); assert.doesNotMatch(B.text(), /放不了/);
};
tests['跟听：进房时正在放的那首就放不了'] = async () => {
  const { clock, A, B } = await setup('nested', { join: false });
  B.player.blocked.add('500'); await B.act('join', A.copied); await clock.run(5000);
  assert.match(B.text(), /「歌500」本机放不了/); A.player.load(1, true); await clock.run(8000); near(A, B, '换了能放的');
};
tests['跟听：自己按暂停就不抢，再按播放接着跟'] = async () => {
  const { clock, A, B } = await setup('nested');
  B.player.toggle(); await clock.run(5000); assert.equal(B.now.playing, false); assert.match(B.text(), /暂时没在跟/);
  A.player.load(2, true); await clock.run(8000); assert.equal(B.now.id, '500', '暂停期间不跟着换');
  B.player.toggle(); await clock.run(8000); near(A, B, '接着跟');
  B.play([700, 701]); await clock.run(6000); assert.equal(B.now.id, '700', '自己放别的歌时不抢'); assert.ok(B.now.playing); assert.match(B.text(), /你在听自己的列表/);
  B.player.use(true); await clock.run(8000); near(A, B, '切回一起听');
  B.player.next(); await clock.run(6000); assert.match(B.text(), /你在放别的/); await B.act('follow'); await clock.run(8000); near(A, B, '点「接着跟」');
};
tests['断网：灯变红说明原因，歌照常放，恢复后自己对齐'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  for (const x of [A, B]) { assert.equal(x.lamp, 'ok'); assert.match(x.text(), /在线/); }
  const loads = B.player.loads; server.down = true; await clock.run(20_000);
  for (const x of [A, B]) {
    assert.equal(x.lamp, 'bad'); assert.match(x.text(), /掉线/); assert.match(x.text(), /连不上网易云，请检查网络或 VPN/); assert.match(x.text(), /歌照常放/);
    assert.doesNotMatch(x.text(), /resolve|hostname/i, '页面上不放英文原文'); assert.ok(x.now.playing, '掉线不停');
  }
  assert.equal(B.player.loads, loads); await B.act('diag'); assert.match(B.copied, /掉线 网络错误：Unable to resolve host/, '原文在排查信息里');
  await clock.run(60_000); assert.ok(A.now.playing && B.now.playing); assert.equal(A.now.id, '501', '到头接着放下一首'); assert.equal(B.now.id, '501', '跟听的一方也接着放');
  A.player.load(3, true); await clock.run(5000); assert.equal(B.now.id, '501');
  server.down = false; await clock.run(25_000); near(A, B, '恢复以后'); assert.equal(B.now.id, '503');
  for (const x of [A, B]) assert.equal(x.lamp, 'ok'); assert.match(A.text(), /房间开着/); assert.match(B.text(), /正在跟着听/);
};
tests['先黄后红：断一下只算连接中'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false }); const seen = [];
  const watch = clock.set(() => { if (seen.at(-1) !== A.lamp) seen.push(A.lamp); }, 50, 50);
  server.down = true; await clock.run(6500); server.down = false; await clock.run(4000); assert.ok(['ok,busy,ok', 'ok,busy,bad,ok'].includes(seen.join()), seen.join());
  server.down = true; await clock.run(15_000); assert.equal(seen.at(-2) + seen.at(-1), 'busybad'); clock.clear(watch);
};
tests['掉线时跟听的一方自己按了暂停：连上以后不给他放起来'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  server.down = true; await clock.run(10_000); B.player.toggle(); await clock.run(5000); server.down = false; await clock.run(25_000);
  assert.equal(B.lamp, 'ok'); assert.equal(B.now.playing, false); assert.match(B.text(), /你按了暂停/); B.player.toggle(); await clock.run(8000); near(A, B, '再按播放');
};
tests['回到前台、网络恢复：不等退避，马上重连'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  server.down = true; A.life('background'); A.life('network', { online: false, kind: 'none', blocked: true }); await clock.run(300);
  assert.equal(A.lamp, 'bad'); assert.match(A.text(), /系统在后台断开了网络/); await clock.run(60_000); assert.match(A.text(), /系统在后台断开了网络/); assert.ok(A.now.playing);
  server.down = false; A.life('foreground'); await clock.run(50); assert.equal(A.lamp, 'busy'); await clock.run(900); assert.equal(A.lamp, 'ok', '一秒内连上');
  await A.act('diag'); assert.match(A.copied, /进后台[\s\S]*被系统断开[\s\S]*回到前台[\s\S]*在线/);
  // 请求卡住不回：网络一换就丢掉它重新连；一直不换也有时限
  await clock.run(20_000); server.hang = true; await clock.run(16_000); assert.notEqual(B.lamp, 'ok', '卡住不能一直亮绿灯');
  await clock.run(12_000); assert.equal(B.lamp, 'bad'); assert.match(B.text(), /没有回应/); server.hang = false; B.life('network', { online: true, kind: 'wifi' }); await clock.run(1500); assert.equal(B.lamp, 'ok');
  const n = server.commands(1001).length; A.life('network', { online: true, kind: 'cellular' }); A.life('foreground'); await clock.run(3000); assert.equal(A.lamp, 'ok'); assert.ok(server.commands(1001).length <= n + 1);
};
tests['掉线期间房间被关了：说清楚，不再重试，歌接着放，自己切回去'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false }); B.play([650, 651], 1); await clock.run(3000); await B.act('join', A.copied); await clock.run(6000);
  server.down = true; await clock.run(20_000); server.room = null; server.down = false; await clock.run(20_000);
  for (const x of [A, B]) { assert.match(x.text(), /房间已经结束，这份列表接着放/); assert.ok(x.now.playing, '不停'); assert.equal(x.lamp, '', '灯灭了，后台也不用再保持'); assert.equal(x.player.slot.locked, false); }
  const n = server.calls.length; await clock.run(60_000); assert.equal(server.calls.length, n, '不再请求');
  await B.act('mine'); await clock.run(2000); assert.equal(B.now.id, '651'); assert.ok(B.now.playing); assert.equal(B.player.slot, null);
  const id = A.now.id, loads = A.player.loads; await A.act('mine'); await clock.run(1000); assert.equal(A.player.slot, null); assert.equal(A.now.id, id); assert.ok(A.now.playing); assert.equal(A.player.loads, loads, '同一首接着放，声音不断'); assert.doesNotMatch(A.text(), /结束/);
  // 用户自己点标签切走，也一样收掉
  A.play([500, 501]); await clock.run(1000); await A.act('create'); await clock.run(1000); server.room = null; await clock.run(20_000); assert.match(A.text(), /接着放/); A.player.use(false); await clock.run(1000); assert.equal(A.player.slot, null);
};
tests['登录失效、网易云拒绝：写明原因；房间接口一直不认就当房间没了'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  server.bad = () => ({ code: 301, message: '需要登录' }); await clock.run(8000); assert.equal(A.lamp, 'bad'); assert.match(A.text(), /登录失效/); assert.ok(A.now.playing);
  server.bad = null; await clock.run(35_000); assert.equal(A.lamp, 'ok');
  server.bad = (op) => (op === 'status/get' ? { code: 200, data: {} } : { code: 404, message: '房间不存在' }); await clock.run(12_000); assert.equal(server.room !== null, true); await clock.run(20_000);
  assert.match(A.text(), /房间已经结束/); assert.ok(A.now.playing);
};
tests['旧版本体没有状态灯：页面照样写明'] = async () => {
  const clock = new Clock(), server = new Server(clock), A = new App(clock, server, 'tokA'); A.old = true; A.restart(); A.play([500]); await clock.run(1000); await A.act('create'); await clock.run(1000);
  assert.match(A.text(), /● 在线/); assert.equal(A.lamp, ''); server.down = true; await clock.run(15_000); assert.match(A.text(), /● 掉线/);
};
tests['重开应用：回到上次的房间'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  const seq = Math.max(...server.commands().map((c) => c.clientSeq));
  A.restart(); B.restart(); assert.match(A.text(), /回到上次的房间/);
  assert.match((await A.act('resume')).toast, /回到房间/); assert.match((await B.act('resume')).toast, /回到房间/);
  A.player.load(1, true); await clock.run(9000); near(A, B, '重开以后');
  assert.ok(server.commands().at(-1).clientSeq > seq, '指令序号接着往上走');
  await A.act('leave'); await clock.run(20_000); assert.match(B.text(), /房间已经结束/);
  B.restart(); assert.doesNotMatch(B.text(), /回到上次的房间/);
};
tests['读不到播放指令：说清楚，只同步列表'] = async () => {
  const { clock, B } = await setup('none'); await clock.run(8000);
  assert.deepEqual(B.player.queue.map((t) => t.id), ['500', '501', '502', '503']); assert.equal(B.now.playing, false); assert.match(B.text(), /读不到对方放到哪/);
};
tests['本机时间不准（差 90 秒）也能对上进度'] = async () => {
  const clock = new Clock(), server = new Server(clock); server.skew = 90_000;
  const A = new App(clock, server, 'tokA'), B = new App(clock, server, 'tokB');
  A.play([500, 501]); await clock.run(20_000); await A.act('create'); await A.act('copy'); await B.act('join', A.copied); await clock.run(8000); near(A, B, '时间不准');
};
tests['邀请：短链接、手打、写错、自己的邀请'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  assert.match((await A.act('join', A.copied)).toast, /自己的邀请/); assert.match((await B.act('join', '随便一段字')).toast, /没有认出/); assert.match((await B.act('join', 'https://example.com/?a=1')).toast, /没有认出/);
  assert.match((await B.act('join', A.copied.replace(/roomId=[^&]+/, 'roomId=wrong'))).toast, /房间不存在（400）/);
  assert.equal((await B.act('join', '一起听 https://163cn.tv/AbCd12 点开')).toast, '已经进房'); await B.act('leave');
  await A.act('create'); await clock.run(1000); assert.equal((await B.act('join', server.room.id + ' 1001')).toast, '已经进房'); await A.act('qr'); assert.ok(A.qr.includes(server.room.id));
};
for (const [a, b] of [['netease', 'netease'], ['netease_beta', 'netease'], ['netease', 'netease_beta']]) tests[`私信邀请：${a} 发，${b} 收到点一下进房`] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false, a, b });
  const read = async () => { let r; B.regs[b].messages('1001', 0, 30).then((x) => { r = JSON.parse(JSON.stringify(x)); }); await clock.run(1000); return r.items; };
  assert.match(A.text(), /私信邀请/); assert.equal((await A.act('invite')).toast, undefined, '取消了什么也不发'); assert.equal(server.mail.length, 0);
  assert.equal(A.composed.source, a); assert.ok(A.composed.text.includes(A.copied) && A.composed.text.length < 1000);
  assert.deepEqual({ ...A.composed.card }, { type: 'together', roomId: server.room.id }, '房间信息里没有类型就不带，支持的话发官方那种卡片'); assert.match(A.composed.cardText, /一起听歌/);
  A.pickTo = '2002'; assert.match((await A.act('invite')).toast, /已经发给 乙/); assert.equal(server.mail.length, 1);
  const [m] = await read(); assert.equal(m.mine, false); assert.equal(m.open.plugin, 'listen_together');
  const d = [...B.ui.opens].find((x) => x.id === m.open.action); assert.equal(d.visibleWhen, '$store.together');
  assert.equal((await B.act(m.open.action, m.open.value)).toast, '已经进房'); await clock.run(6000); near(A, B, '从私信进房');
  assert.match((await B.act('join', m.open.value)).toast, /已经在这个房间/); assert.equal(server.of('play/invitation/accept', 2002).length, 1);
  await B.act('diag'); assert.ok(!B.copied.includes('来和我一起听歌'), '私信内容不进排查信息');
};
tests['邀请带上房间类型：开房时记下，重开应用后再问一次'] = async () => {
  const { server, A } = await setup('nested', { join: false }); await A.act('leave'); server.ltType = 1; await A.act('create');
  await A.act('invite'); assert.deepEqual({ ...A.composed.card }, { type: 'together', roomId: server.room.id, ltType: 1 });
  A.restart(); await A.act('resume'); A.composed = null; await A.act('invite'); assert.deepEqual({ ...A.composed.card }, { type: 'together', roomId: server.room.id, ltType: 1 });
};
tests['邀请过期了：说清楚房间可能结束了，没登录和风控照原话说'] = async () => {
  const { server, A, B } = await setup('nested', { join: false }); const link = A.copied; await A.act('leave');
  assert.match((await B.act('join', link)).toast, /房间可能已经结束了.*重新邀请/);
  server.bad = (op) => (op === 'play/invitation/accept' ? { code: -462 } : null); assert.match((await B.act('join', link)).toast, /风控/);
};
tests['已经在房间里又点了别的邀请：先问，同意了才换'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  const link = A.copied; B.play([600]); await clock.run(1000); const old = server.room; await B.act('create'); const mine = server.room;
  B.confirm = false; assert.equal((await B.act('join', link)).toast, undefined); assert.equal(server.room, mine, '没同意就不动现在的房间');
  B.confirm = true; const p = B.ui.onAction('join', { value: link }); server.bad = (op) => { if (op === 'play/invitation/accept') server.room = old; return null; }; await clock.run(3000);
  assert.equal((await p).toast, '已经进房'); assert.ok(server.of('end/v2', 2002).length === 1); assert.match(B.text(), /跟着听|房间挂着/);
};
tests['还不能用时说明原因'] = async () => {
  const clock = new Clock(), server = new Server(clock), A = new App(clock, server, null);
  assert.match((await A.act('create')).toast, /登录/);
  const regs = { ...A.regs }; for (const id of ['netease', 'netease_beta']) delete A.regs[id];
  assert.match(A.text(), /先安装/); assert.match((await A.act('create')).toast, /更新到最新版/); Object.assign(A.regs, regs);
  A.stores.netease.set('cookie', JSON.stringify('MUSIC_U=tokA')); assert.match((await A.act('create')).toast, /先放一首/);
  A.play([1], 0); A.player.queue = [track('local:1', 'local')]; assert.match((await A.act('create')).toast, /先放一首/);
  A.play([500]); await clock.run(1000); server.bad = (op) => op === 'room/create' && { code: -462, message: 'x' }; assert.match((await A.act('create')).toast, /风控/);
  server.bad = (op) => op === 'room/create' && { code: 200, data: {} }; assert.match((await A.act('create')).toast, /没有给出房间号/);
};
tests['放本地歌时告诉对方暂停；长列表只发一段'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  A.player.put([track(500), track('local:9', 'local')], 1); A.player.load(1, true); await clock.run(3000);
  assert.equal(server.commands().at(-1).commandType, 'PAUSE'); assert.match(A.text(), /不是网易云的歌/);
  A.play(Array.from({ length: 700 }, (_, i) => 500 + i), 300); await clock.run(4000);
  assert.equal(server.room.list.length, 500); assert.ok(server.room.list.includes('800')); assert.doesNotMatch(A.text(), /不是网易云的歌/);
};
tests['退出后回到自己原来的列表和位置；停用插件时结束房间'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  B.play([650, 651], 1); await clock.run(5000); const pos = B.now.pos; await B.act('join', A.copied); await clock.run(4000); near(A, B, '进房'); await B.act('leave');
  await clock.run(1000); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']); assert.equal(B.now.id, '651'); assert.equal(B.now.playing, false); assert.ok(Math.abs(B.now.pos - pos) < 1000, '位置还在');
  await A.act('create'); assert.ok(server.room); A.ui.onLifecycle({ type: 'disable' }); await clock.run(1500); assert.equal(server.room, null);
};
tests['跟听时切回自己的列表：各听各的，房间照样挂着，切回来跟上'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  B.play([650, 651], 1); await clock.run(5000); await B.act('join', A.copied); await clock.run(6000); near(A, B, '进房');
  await B.act('mine'); await clock.run(3000); assert.equal(B.now.id, '651'); assert.ok(B.now.playing, '自己的列表接着放'); assert.match(B.text(), /房间挂着/);
  const beats = server.of('heartbeat', 2002).length, loads = B.player.loads;
  A.player.load(2, true); await clock.run(8000); A.player.toggle(); await clock.run(8000);
  assert.equal(B.now.id, '651', '对方换歌、暂停都不动自己在听的'); assert.ok(B.now.playing); assert.equal(B.player.loads, loads);
  A.player.execute({ slot: 'room', op: 'add', tracks: [track(510)], after: 'end' }); A.player.toggle(); await clock.run(20_000);
  assert.ok(B.player.view({}).queue.some((t) => t.id === '510'), '停着的那份也跟着改列表'); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']);
  assert.ok(server.of('heartbeat', 2002).length > beats, '没退房，还在报平安'); assert.equal(server.commands(2002).length, 0, '自己的操作不发进房间');
  B.player.use(true); await clock.run(6000); near(A, B, '切回一起听'); assert.match(B.text(), /正在跟着听/);
  await B.act('mine'); await clock.run(2000); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']); assert.ok(B.now.playing, '自己的列表和位置没丢');
};
tests['房主切回自己的列表：朋友那边不停，到头接着放下一首，切回来接上'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  await A.act('mine'); await clock.run(1000); A.player.pick([track(660), track(661)], 0); await clock.run(3000);
  const n = server.commands(1001).length; assert.equal(A.now.id, '660'); assert.ok(!server.room.list.includes('660'), '自己的列表不进房间');
  A.player.seek(30_000); A.player.toggle(); await clock.run(4000); assert.equal(server.commands(1001).length, n, '自己拖进度、暂停都不报');
  assert.ok(B.now.playing); assert.equal(B.now.id, '500');
  await clock.run(60_000); assert.equal(server.commands(1001).at(-1).targetSongId, 501, '房间那份放完了，报下一首'); assert.equal(B.now.id, '501'); assert.ok(B.now.playing);
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 503, clientSeq: 1, userId: 2002, serverSeq: clock.now }; await clock.run(8000);
  assert.equal(A.now.id, '660', '朋友换歌也不动自己在听的'); assert.equal(A.player.view({}).track.id, '503');
  A.player.use(true); await clock.run(3000); assert.equal(A.now.id, '503', '切回一起听'); assert.ok(A.now.playing && A.now.pos > 8000, '接上房间里的进度'); assert.equal(server.commands(1001).length, n + 1, '切来切去不多发指令');
  await A.act('leave'); await clock.run(1000); assert.equal(server.room, null); assert.equal(A.now.id, '660'); assert.equal(A.now.pos, 30_000, '自己的位置还在');
};
tests['排查信息里没有昵称、房间号、用户号和登录信息；别的插件调不动'] = async () => {
  const { server, A, B } = await setup('nested'); await B.act('diag');
  assert.ok(B.copied.length > 200); for (const s of [server.room.id, '1001', '2002', '甲', '乙', 'tokB', 'MUSIC_U']) assert.ok(!B.copied.includes(s), '不该出现 ' + s + '\n' + B.copied);
  assert.match(B.copied, /playCommand/);
  assert.equal(await A.regs.netease.onPluginMessage({ from: 'other', topic: 'status', data: {} }), null);
  assert.equal(await A.regs.netease.onPluginMessage({ from: 'listen_together', topic: 'constructor', data: {} }), null);
};

let failed = 0; const only = process.argv[2];
for (const [name, fn] of Object.entries(tests)) {
  if (only && !name.includes(only)) continue;
  try { await fn(); console.log('OK  ' + name); } catch (e) { failed++; console.error('BAD ' + name + '\n    ' + (e.stack || e)); }
}
if (failed) { console.error(failed + ' 项没过'); process.exit(1); }
console.log('LISTEN TOGETHER: ' + Object.keys(tests).length + ' TESTS PASSED');
