// 一个房间的全部规则。只处理内存里的数据，不碰网络和存储：外面那层（worker.js，或者别的服务器）把连接和存储接进来。
// 只记歌名、歌手、专辑、时长、封面地址和音源里的编号；没有播放地址、登录信息、本机路径，也不写日志。
import { GAP, MODES, locate } from './timeline.js';

export const VERSION = 1;
/** 这版服务器会什么：插件照这个决定显示哪些按钮，以后加角色、投票、随机、聊天都在这里加名字 */
export const CAN = ['list', 'modes', 'roles', 'vote', 'shuffle', 'chat'];
export const LIMIT = { items: 500, online: 20, members: 100, text: 256 * 1024, name: 20, say: 200, chat: 50 };
/** 谁能控制：all 所有人，role 房主和管理员（普通成员只能加歌、投票、聊天） */
export const PERMS = ['all', 'role'];
/** 投票多久没过就作废；聊天一分钟最多几条、两条之间最少隔多久 */
export const VOTE_MS = 45_000, SAY_PER_MIN = 15, SAY_GAP = 800;
const VOTES = { next: '切歌', pause: '暂停', play: '继续放' };
/** 没人在时房间留多久；多久没有心跳算掉线；多久看一次 */
export const KEEP_MS = 30 * 60_000, DEAD_MS = 100_000, SWEEP_MS = 120_000;
/** 关闭码：4000–4999 是「别再自动重连」 */
export const CLOSE = { replaced: 4000, ended: 4001, missing: 4004, hello: 4005, full: 4008, version: 4009, flood: 4010 };
const WHY = {
  hello: '先发 hello', version: '插件版本太旧，更新「一起听」再试', full: '房间满了', ended: '房间已经结束', replaced: '在别处连上了',
  slow: '操作太频繁，稍等一下', stale: '房间已经换到别的歌了', conflict: '别人刚改过列表，已经换成最新的', invalid: '内容不对', limit: '列表最多 ' + LIMIT.items + ' 首',
  unknown: '中转服务的版本不支持这个操作', owner: '只有房主能这么做', denied: '房主设了只有管理员能控制，可以投票', voted: '已经投过了', chat: '发得太快，歇一下', big: '内容太大', flood: '操作太频繁',
};

const str = (x, n) => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, n) : '');
const ms = (x, max = 24 * 3600_000) => { const n = Math.round(Number(x)); return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0; };

export class Room {
  /**
   * [saved] 是上次存的 { room, list }（没有就是还没开）。
   * [io]：now() 现在几点；send(连接, 对象)；close(连接, 码, 原因)；token() 随机串；save(名字, 值)；seen(连接) 上次收到心跳的时间；random() 0 到 1 的随机数
   */
  constructor(saved, io) {
    this.io = io; this.conns = new Map(); this.rate = new Map();
    // 聊天只放内存：不存盘，服务器睡着了就没了
    this.chat = []; this.talk = new Map();
    this.room = (saved && saved.room) || null; this.list = (saved && saved.list) || [];
    if (this.room && !this.room.said) this.room.said = 0;
  }
  get open() { return !!this.room; }

  /** 开房间，返回开房人的令牌：拿着它进来的就是房主 */
  create() {
    const token = this.io.token();
    this.room = { rev: 1, lrev: 1, nextK: 1, nextM: 2, mode: 'all', perm: 'all', acting: '', vote: null, cur: null, empty: this.io.now(), said: 0, members: [{ id: 'm1', name: '', role: 'owner', token }] };
    this.list = [];
    this.keep('room'); this.keep('list');
    return token;
  }
  keep(what) { this.io.save(what, what === 'room' ? this.room : this.list); }

  /** 服务器睡醒以后把还连着的接回来 */
  attach(conn, mid) { if (mid) this.conns.set(conn, mid); }
  online() { return new Set(this.conns.values()); }
  members() { const on = this.online(); return this.room.members.filter((m) => on.has(m.id)).map((m) => ({ id: m.id, name: m.name, role: m.role, ...(m.id === this.room.acting ? { acting: true } : {}) })); }
  state() {
    const { rev, lrev, mode, cur, perm } = this.room, v = this.voting();
    return { rev, lrev, mode, cur, gap: GAP, perm: perm || 'all', vote: v ? { what: v.what, by: v.by, need: this.need(), until: v.until } : null };
  }
  who(id) { return this.room.members.find((m) => m.id === id); }
  /** 能不能管：房主、管理员，或者他们都不在时临时顶上的那个 */
  manages(id) { const m = this.who(id); return !!m && (m.role !== 'member' || this.room.acting === id); }
  /** 房间里有人就始终有一个能管的：能管的都不在线时，来得最早的在线成员临时顶上，他们回来就还回去 */
  cover() {
    const { room } = this, on = room.members.filter((m) => this.online().has(m.id)), before = room.acting || '';
    room.acting = !on.length || on.some((m) => m.role !== 'member') ? '' : on.some((m) => m.id === before) ? before : on[0].id;
    if (room.acting !== before && room.acting) this.sys('acting', room.acting);
  }
  need() { return Math.floor(this.online().size / 2) + 1; }
  voting() { const v = this.room && this.room.vote; return v && v.until > this.io.now() ? v : null; }
  /** 系统消息：谁做了什么，怎么说由插件定 */
  sys(what, who, more) { this.say({ sys: what, who, ...more }); }
  say(m) {
    const x = { id: ++this.room.said, at: this.io.now(), name: (this.who(m.who) || {}).name || '', ...m };
    this.chat.push(x); this.chat = this.chat.slice(-LIMIT.chat); this.all({ t: 'chat', m: x });
  }
  where() { return locate(this.list, this.room.mode, this.room.cur, this.io.now()); }

  // ---------- 连接 ----------
  no(conn, re, why) { this.io.send(conn, { t: 'no', re, why, message: WHY[why] || '' }); }
  drop(conn, why) { this.conns.delete(conn); this.rate.delete(conn); this.io.close(conn, CLOSE[why], WHY[why]); }
  all(msg, except) { for (const c of this.conns.keys()) if (c !== except) this.io.send(c, msg); }

  message(conn, text) {
    if (!this.open) return this.io.close(conn, CLOSE.missing, '房间不存在');
    if (typeof text !== 'string' || text.length > LIMIT.text) return this.no(conn, null, 'big');
    let m; try { m = JSON.parse(text); } catch { m = null; }
    if (!m || typeof m !== 'object') return this.no(conn, null, 'invalid');
    if (m.t === 'hello') return this.hello(conn, m);
    const mid = this.conns.get(conn); if (!mid) return this.drop(conn, 'hello');
    // 每个连接 10 秒 40 下；一直超的断开
    const now = this.io.now(), r = this.rate.get(conn) || { at: now, n: 0 };
    if (now - r.at > 10_000) { r.at = now; r.n = 0; }
    r.n++; this.rate.set(conn, r);
    if (r.n > 200) return this.drop(conn, 'flood');
    if (r.n > 40) return this.no(conn, m.id, 'slow');
    if (m.t === 'time') return this.io.send(conn, { t: 'time', c: m.c, s: now });
    if (m.t === 'do') return this.act(conn, mid, m);
    this.no(conn, m.id, 'unknown');
  }

  hello(conn, m) {
    if (this.conns.has(conn)) return;
    if (!(Number(m.v) >= 1)) return this.drop(conn, 'version');
    const { room } = this, name = str(m.name, LIMIT.name), token = str(m.token, 100);
    let me = token && room.members.find((x) => x.token === token);
    if (me) { for (const [c, id] of [...this.conns]) if (id === me.id) this.drop(c, 'replaced'); if (name) me.name = name; }
    else {
      if (this.online().size >= LIMIT.online) return this.drop(conn, 'full');
      const id = 'm' + room.nextM++;
      me = { id, name, role: 'member', token: this.io.token() };
      room.members.push(me);
      // 记着的人太多：先忘掉最早来的、不在线的普通成员
      const on = this.online();
      while (room.members.length > LIMIT.members) { const i = room.members.findIndex((x) => x !== me && x.role === 'member' && !on.has(x.id)); if (i < 0) break; room.members.splice(i, 1); }
    }
    if (!me.name) me.name = '听众 ' + me.id.slice(1);
    const back = this.online().has(me.id);
    room.empty = 0; this.conns.set(conn, me.id); this.cover(); this.keep('room');
    this.io.send(conn, { t: 'welcome', v: VERSION, can: CAN, me: me.id, role: me.role, token: me.token, now: this.io.now(), state: this.state(), list: this.list, members: this.members(), chat: this.chat });
    if (!back) this.sys('join', me.id);
    this.all({ t: 'members', members: this.members() }, conn);
    return me.id;
  }
  /** 连接断了；不算离开，拿着令牌回来还是同一个人 */
  gone(conn) {
    const mid = this.conns.get(conn);
    if (!this.conns.delete(conn)) return;
    this.rate.delete(conn);
    if (!this.open) return;
    if (!this.conns.size) this.room.empty = this.io.now();
    if (!this.online().has(mid)) { this.sys('left', mid); if (this.room.vote) { this.room.vote.by = this.room.vote.by.filter((x) => x !== mid); if (!this.room.vote.by.length) this.room.vote = null; } }
    this.cover(); this.keep('room');
    // 走了一个人，票数可能就够了
    if (this.conns.size && this.voting() && !this.settle()) this.all({ t: 'state', now: this.io.now(), state: this.state(), by: '', op: 'vote' });
    this.all({ t: 'members', members: this.members() });
  }

  // ---------- 操作 ----------
  /** 现在的位置写成新的起点，之后再改模式、列表、播放状态都从这里接着算 */
  rebase(more) {
    const w = this.where(), now = this.io.now();
    this.room.cur = w ? { k: w.k, pos: Math.round(w.pos), at: now + (w.wait || 0), playing: w.playing, ...more } : null;
    return w;
  }
  go(k, pos = 0, wait = 0) {
    if (this.room.vote && this.room.vote.k !== k) this.room.vote = null;
    this.room.cur = { k, pos, at: this.io.now() + wait, playing: true };
  }
  tell(what, by, m) {
    this.room.rev++; if (what === 'list') { this.room.lrev++; this.keep('list'); }
    this.keep('room');
    const msg = { t: what, now: this.io.now(), state: this.state(), by, op: m.op, re: m.id };
    if (what === 'list') msg.list = this.list;
    this.all(msg);
  }
  /** 收一首歌：只留认识的字段。[old] 里有的 k 原样留着，别的给新的 */
  item(x, by, old) {
    if (!x || typeof x !== 'object') return null;
    if (typeof x.k === 'string' && old && old.has(x.k)) { const o = old.get(x.k); old.delete(x.k); return o; }
    const title = str(x.title, 200); if (!title) return null;
    const cover = str(x.cover, 500), p = x.src && str(x.src.p, 64), id = x.src && str(x.src.id, 128);
    return { k: 'k' + (this.room.nextK++).toString(36), title, artist: str(x.artist, 200), album: str(x.album, 200), dur: ms(x.dur),
      cover: /^https?:\/\/[^\s"'<>]+$/.test(cover) ? cover : '', src: p && id && /^[\w.-]+$/.test(p) ? { p, id } : null, by };
  }

  act(conn, mid, m) {
    const { room } = this, no = (why) => this.no(conn, m.id, why), i = (k) => this.list.findIndex((x) => x.k === k), w = this.where();
    // 说了是对着哪首歌操作的，而房间已经不在那首了：两个人同时按下一首时只算一次
    if (['play', 'pause', 'seek', 'go'].includes(m.op) && m.from && w && m.from !== w.k) return no('stale');
    const boss = this.manages(mid);
    if (room.perm === 'role' && !boss && ['play', 'pause', 'seek', 'go', 'mode', 'del', 'set'].includes(m.op)) return no('denied');
    switch (m.op) {
      case 'perm': if (this.who(mid).role !== 'owner') return no('owner'); if (!PERMS.includes(m.perm)) return no('invalid'); if (room.perm === m.perm) return this.tell('state', mid, m); room.perm = m.perm; this.room.vote = null; this.sys('perm', mid, { perm: m.perm }); return this.tell('state', mid, m);
      case 'role': {
        const to = this.who(m.who); if (this.who(mid).role !== 'owner') return no('owner');
        if (!to || to.role === 'owner' || !['admin', 'member'].includes(m.role)) return no('invalid');
        if (to.role !== m.role) { to.role = m.role; this.cover(); this.sys('role', to.id, { role: m.role }); }
        this.keep('room'); return this.all({ t: 'members', members: this.members(), re: m.id });
      }
      case 'vote': return this.ballot(mid, m, w);
      case 'say': {
        const text = str(m.text, LIMIT.say); if (!text) return no('invalid');
        const now = this.io.now(), l = (this.talk.get(mid) || []).filter((x) => now - x < 60_000);
        if (l.length >= SAY_PER_MIN || (l.length && now - l.at(-1) < SAY_GAP)) return no('chat');
        this.talk.set(mid, [...l, now]); return this.say({ who: mid, text });
      }
      case 'play': if (!w) return no('stale'); if (w.playing) return this.tell('state', mid, m); if (w.done) this.go(this.list[0].k); else this.rebase({ playing: true, at: this.io.now() }); return this.tell('state', mid, m);
      case 'pause': if (!w) return no('stale'); this.rebase({ playing: false, at: this.io.now() }); return this.tell('state', mid, m);
      case 'seek': { if (!w) return no('stale'); const d = this.list[w.i].dur; this.rebase({ pos: d ? Math.min(ms(m.pos), d - 1) : ms(m.pos), at: this.io.now() }); return this.tell('state', mid, m); }
      case 'go': if (i(m.k) < 0) return no('stale'); this.go(m.k, ms(m.pos)); if (m.playing === false) room.cur.playing = false; return this.tell('state', mid, m);
      case 'mode': {
        if (!MODES.includes(m.mode)) return no('invalid');
        const was = room.mode; this.rebase(); room.mode = m.mode;
        if ((m.mode === 'shuffle') === (was === 'shuffle') && !m.again) return this.tell('state', mid, m);
        this.deal(m.mode === 'shuffle'); return this.tell('list', mid, m);
      }
      case 'dur': { const n = i(m.k), d = ms(m.ms); if (n < 0 || this.list[n].dur > 0 || !d) return no('stale'); this.rebase(); this.list[n] = { ...this.list[n], dur: d }; return this.tell('list', mid, m); }
      case 'add': {
        if (!Array.isArray(m.items) || !m.items.length) return no('invalid');
        if (this.list.length + m.items.length > LIMIT.items) return no('limit');
        const add = m.items.map((x) => this.item(x, mid)).filter(Boolean); if (!add.length) return no('invalid');
        this.rebase();
        const n = m.after === 'now' ? (w ? w.i : -1) : m.after ? i(m.after) : this.list.length - 1;
        this.list.splice(n < 0 && m.after !== 'now' ? this.list.length : n + 1, 0, ...add);
        if (!room.cur) this.go(add[0].k); else if (w && w.done && !m.quiet) this.go(add[0].k);
        return this.tell('list', mid, m);
      }
      case 'del': {
        if (!Array.isArray(m.ks)) return no('invalid');
        const ks = new Set(m.ks); return this.relist(this.list.filter((x) => !ks.has(x.k)), mid, m);
      }
      case 'set': {
        if (!Array.isArray(m.items)) return no('invalid');
        if (m.items.length > LIMIT.items) return no('limit');
        if (m.base !== room.lrev) return no('conflict');
        const old = new Map(this.list.map((x) => [x.k, x]));
        return this.relist(m.items.map((x) => this.item(x, mid, old)).filter(Boolean), mid, m);
      }
      case 'name': { const me = room.members.find((x) => x.id === mid); me.name = str(m.name, LIMIT.name) || '听众 ' + mid.slice(1); this.keep('room'); return this.all({ t: 'members', members: this.members() }); }
      case 'end': { const me = room.members.find((x) => x.id === mid); return me.role === 'owner' ? this.end() : no('owner'); }
      default: return no('unknown');
    }
  }
  /**
   * 随机播放：直接把房间的列表打乱一次，所有人看到、放出来的都是同一个顺序；正在放的那首排第一。
   * 每首记着原来排第几（o），关掉时排回去，中间加的歌接在后面
   */
  deal(on) {
    const w = this.where();
    if (on) {
      const l = this.list.map((x, o) => ({ ...x, o })), first = w ? l.splice(w.i, 1) : [];
      for (let i = l.length - 1; i > 0; i--) { const j = Math.floor(this.io.random() * (i + 1)); [l[i], l[j]] = [l[j], l[i]]; }
      this.list = [...first, ...l];
    } else this.list = this.list.map((x, i) => [x.o === undefined ? this.list.length + i : x.o, x]).sort((a, b) => a[0] - b[0]).map(([, { o, ...x }]) => x);
  }

  // ---------- 投票 ----------
  ballot(mid, m, w) {
    const no = (why) => this.no([...this.conns].find(([, id]) => id === mid)[0], m.id, why);
    if (!VOTES[m.what] || !w) return no('invalid');
    if (m.from && m.from !== w.k) return no('stale');
    if ((m.what === 'pause' && !w.playing) || (m.what === 'play' && w.playing)) return no('stale');
    const v = this.voting();
    if (v && v.what === m.what && v.k === w.k) { if (v.by.includes(mid)) return no('voted'); v.by.push(mid); }
    else { this.room.vote = { what: m.what, k: w.k, by: [mid], until: this.io.now() + VOTE_MS }; this.sys('vote', mid, { what: m.what }); }
    if (!this.settle(m)) this.tell('state', mid, m);
  }
  /** 过半了就照做；歌已经换了的票作废 */
  settle(m = {}) {
    const v = this.voting(), w = this.where(); if (!v) return false;
    if (!w || w.k !== v.k) { this.room.vote = null; return false; }
    if (v.by.length < this.need()) return false;
    this.room.vote = null; this.sys('passed', v.by[0], { what: v.what });
    if (v.what === 'next') { const i = w.i + 1; if (i < this.list.length || this.room.mode !== 'order') this.go(this.list[i % this.list.length].k); else this.room.cur = { k: w.k, pos: this.list[w.i].dur, at: this.io.now(), playing: false }; } else this.rebase({ playing: v.what === 'play', at: this.io.now() });
    this.tell('state', '', { ...m, op: 'passed' }); return true;
  }

  /** 换列表：正在放的还在就接着放；没了就放它后面第一首还在的 */
  relist(list, mid, m) {
    const w = this.rebase(), old = this.list, has = new Set(list.map((x) => x.k));
    this.list = list;
    if (!list.length) this.room.cur = null;
    else if (!w) this.go(list[0].k);
    else if (!has.has(w.k)) {
      const next = old.slice(w.i + 1).concat(old.slice(0, w.i)).find((x) => has.has(x.k)) || list[0];
      this.go(next.k); this.room.cur.playing = w.playing || !!m.play;
    }
    return this.tell('list', mid, m);
  }

  /** 房间结束：所有人断开，数据清掉 */
  end() {
    for (const c of [...this.conns.keys()]) this.drop(c, 'ended');
    this.room = null; this.list = []; this.io.save('room', null); this.io.save('list', null);
  }
  /** 下次什么时候来看一眼；房间没了返回 0 */
  next() { return !this.open ? 0 : this.conns.size ? this.io.now() + SWEEP_MS : this.room.empty + KEEP_MS; }
  /** 到点了：断开没有心跳的连接，没人太久就结束 */
  sweep() {
    if (!this.open) return;
    const now = this.io.now();
    for (const c of [...this.conns.keys()]) if (now - this.io.seen(c) > DEAD_MS) { this.io.close(c, 1001, '太久没有回应'); this.gone(c); }
    if (!this.conns.size && now - this.room.empty >= KEEP_MS) this.end();
  }
}
