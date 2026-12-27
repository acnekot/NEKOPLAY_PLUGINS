// 房间规则：假的时钟和连接，不联网
import assert from 'node:assert/strict';
import { GAP, locate } from '../timeline.js';
import { CLOSE, KEEP_MS, LIMIT, Room } from '../room.js';
import { newCode, readCode, same } from '../code.js';

const song = (n, dur = 60_000, more) => ({ title: '歌' + n, artist: '歌手', album: '专辑', dur, src: { p: 'netease', id: String(n) }, ...more });

class Net {
  constructor() {
    this.now = 1_800_000_000_000; this.got = new Map(); this.closed = new Map(); this.saved = {}; this.n = 0; this.beat = new Map();
    this.io = { now: () => this.now, token: () => 'tok' + (++this.n), send: (c, m) => { if (!this.got.has(c)) this.got.set(c, []); this.got.get(c).push(JSON.parse(JSON.stringify(m))); },
      close: (c, code) => { if (!this.closed.has(c)) this.closed.set(c, code); }, save: (k, v) => { this.saved[k] = v == null ? undefined : JSON.stringify(v); }, seen: (c) => this.beat.get(c) || 0 };
    this.room = new Room(null, this.io);
  }
  hello(c, name = c, token) { this.beat.set(c, this.now); this.room.message(c, JSON.stringify({ t: 'hello', v: 1, name, token })); return this.last(c, 'welcome'); }
  do(c, op, more = {}) { this.room.message(c, JSON.stringify({ t: 'do', id: ++this.n, op, ...more })); return this.got.get(c).at(-1); }
  last(c, t) { return (this.got.get(c) || []).filter((m) => m.t === t).at(-1); }
  /** 服务器睡着又醒来：只剩存下来的和还连着的 */
  sleep() { const conns = [...this.room.conns]; this.room = new Room({ room: JSON.parse(this.saved.room), list: JSON.parse(this.saved.list) }, this.io); conns.forEach(([c, m]) => this.room.attach(c, m)); }
  get at() { return this.room.where(); }
}
const start = (n = 3) => { const s = new Net(), t = s.room.create(); s.hello('A', '甲', t); s.hello('B', '乙'); s.do('A', 'add', { items: Array.from({ length: n }, (_, i) => song(i + 1)) }); return s; };
let count = 0;
const test = (name, fn) => { const r = fn(); count++; return Promise.resolve(r).catch((e) => { e.message = name + '：' + e.message; throw e; }); };

await test('时间线', () => {
  const l = [{ k: 'a', dur: 10_000 }, { k: 'b', dur: 20_000 }, { k: 'c', dur: 0 }], cur = { k: 'a', pos: 0, at: 1000, playing: true }, w = (mode, t, list = l) => { const x = locate(list, mode, cur, t); return [x.k, x.pos, x.playing, x.wait || 0, !!x.done]; };
  assert.deepEqual(w('all', 500), ['a', 0, true, 500, false]);
  assert.deepEqual(w('all', 5000), ['a', 4000, true, 0, false]);
  assert.deepEqual(w('all', 11_000), ['b', 0, true, GAP, false], '放完留一段空再开始下一首');
  assert.deepEqual(w('all', 11_000 + GAP + 3000), ['b', 3000, true, 0, false]);
  assert.deepEqual(w('all', 9_999_999), ['c', 9_999_999 - 1000 - 30_000 - 2 * GAP, true, 0, false], '不知道多长的歌停在那首');
  assert.deepEqual(w('one', 1000 + 5 * (10_000 + GAP) + 7), ['a', 7, true, 0, false]);
  const two = l.slice(0, 2), lap = 30_000 + 2 * GAP;
  assert.deepEqual(w('all', 1000 + 100_000 * lap + 5, two), ['a', 5, true, 0, false]);
  assert.deepEqual(w('order', 1000 + lap, two), ['b', 20_000, false, 0, true], '顺序播放放完就停');
  assert.equal(locate([], 'all', cur, 0), null); assert.equal(locate(l, 'all', { ...cur, k: 'x' }, 0), null);
});

await test('进房、列表、播放', () => {
  const s = start(); const w = s.last('A', 'welcome');
  assert.equal(w.role, 'owner'); assert.equal(s.last('B', 'welcome').role, 'member'); assert.deepEqual(s.last('A', 'members').members.map((m) => m.name), ['甲', '乙']);
  const l = s.last('B', 'list'); assert.equal(l.list.length, 3); assert.equal(l.by, 'm1'); assert.equal(l.state.cur.k, l.list[0].k); assert.ok(l.state.cur.playing);
  s.now += 5000; assert.equal(s.do('B', 'pause').state.cur.pos, 5000); s.now += 9000; assert.equal(s.at.pos, 5000);
  s.do('A', 'play'); s.now += 1000; assert.equal(s.at.pos, 6000);
  s.do('A', 'seek', { pos: 50_000 }); assert.equal(s.at.pos, 50_000); s.do('A', 'seek', { pos: 99_000 }); assert.equal(s.at.pos, 59_999);
  // 两个人同时按下一首：第二下是对着上一首按的，不算
  const [a, b, c] = l.list.map((x) => x.k); s.do('A', 'go', { k: b, from: a }); assert.equal(s.do('B', 'go', { k: c, from: a }).why, 'stale'); assert.equal(s.at.k, b);
  s.do('B', 'mode', { mode: 'one' }); s.now += 60_000 + GAP + 10; assert.deepEqual([s.at.k, s.at.pos], [b, 10]); assert.equal(s.do('A', 'mode', { mode: 'shuffle' }).why, 'invalid');
  s.do('B', 'mode', { mode: 'order' }); s.do('B', 'go', { k: c }); s.now += 70_000; assert.ok(s.at.done); s.do('A', 'play'); assert.deepEqual([s.at.k, s.at.pos, s.at.playing], [a, 0, true], '放完再按播放从头来');
});

await test('改列表', () => {
  const s = start(); const ks = () => s.room.list.map((x) => x.title.slice(1)).join(''), k = (n) => s.room.list.find((x) => x.title === '歌' + n).k;
  s.do('B', 'add', { items: [song(4)], after: 'now' }); assert.equal(ks(), '1423'); s.do('B', 'add', { items: [song(5)] }); assert.equal(ks(), '14235');
  s.now += 3000; const base = s.room.room.lrev, set = (l, b = base) => s.do('A', 'set', { base: b, items: l });
  set([{ k: k(3) }, song(6), { k: k(1) }]); assert.equal(ks(), '361'); assert.deepEqual([s.at.k, s.at.pos], [k(1), 3000], '正在放的那首不受影响');
  assert.equal(set([{ k: k(1) }]).why, 'conflict');
  s.do('B', 'del', { ks: [k(1)] }); assert.equal(ks(), '36'); assert.deepEqual([s.at.k, s.at.pos], [k(3), 0], '正在放的被删了就放下一首');
  s.do('B', 'del', { ks: s.room.list.map((x) => x.k) }); assert.equal(s.at, null); assert.equal(s.do('A', 'play').why, 'stale'); s.do('A', 'add', { items: [song(9)] }); assert.ok(s.at.playing);
  const z = s.do('A', 'add', { items: [{ title: '无时长', src: { p: '../x', id: '1' }, cover: 'javascript:1', url: 'https://secret', cookie: 'x' }] }).list.at(-1);
  assert.deepEqual(Object.keys(z).sort(), ['album', 'artist', 'by', 'cover', 'dur', 'k', 'src', 'title'], '不认识的字段不收'); assert.equal(z.src, null); assert.equal(z.cover, '');
  s.do('B', 'dur', { k: z.k, ms: 1234 }); assert.equal(s.room.list.at(-1).dur, 1234); assert.equal(s.do('B', 'dur', { k: z.k, ms: 99 }).why, 'stale');
  assert.equal(s.do('A', 'add', { items: Array(LIMIT.items).fill(song(1)) }).why, 'limit'); assert.equal(s.do('A', 'add', { items: ['x'] }).why, 'invalid'); assert.equal(s.do('A', 'vote').why, 'unknown');
});

await test('断线、重连、睡着', () => {
  const s = start(); s.now += 2000; s.sleep(); s.now += 1000; assert.equal(s.at.pos, 3000); assert.ok(s.do('B', 'pause').state);
  const token = s.last('B', 'welcome').token, me = s.last('B', 'welcome').me;
  s.room.gone('B'); assert.equal(s.last('A', 'members').members.length, 1); assert.equal(s.hello('B2', '', token).me, me); assert.equal(s.last('B2', 'welcome').members[1].name, '乙');
  s.hello('B3', '', token); assert.equal(s.closed.get('B2'), CLOSE.replaced); assert.equal(s.last('A', 'members').members.length, 2);
  // 房主断了房间还在；回来还是房主
  const owner = s.last('A', 'welcome').token; s.room.gone('A'); assert.ok(s.room.open); assert.equal(s.hello('A2', '', owner).role, 'owner');
  // 没有心跳的当作断了，不断的留着
  s.now += 200_000; s.beat.set('A2', s.now); s.room.sweep(); assert.equal(s.closed.get('B3'), 1001); assert.deepEqual([...s.room.conns.keys()], ['A2']);
  s.room.gone('A2'); s.now += KEEP_MS - 1; s.room.sweep(); assert.ok(s.room.open); assert.equal(s.room.next(), s.now + 1); s.now += 1; s.room.sweep(); assert.ok(!s.room.open); assert.equal(s.saved.room, undefined);
  s.room.message('C', '{"t":"hello","v":1}'); assert.equal(s.closed.get('C'), CLOSE.missing);
});

await test('拒绝和限制', () => {
  const s = start(); s.room.message('C', '{"t":"do","op":"play"}'); assert.equal(s.closed.get('C'), CLOSE.hello); s.room.message('D', '{"t":"hello"}'); assert.equal(s.closed.get('D'), CLOSE.version);
  for (let i = 2; i < LIMIT.online; i++) s.hello('x' + i, ' \u202e名\n字 '.repeat(9)); assert.equal(s.last('x2', 'welcome').members[2].name.length, LIMIT.name); s.hello('last'); assert.equal(s.closed.get('last'), CLOSE.full);
  s.room.message('A', 'x'.repeat(LIMIT.text + 1)); assert.equal(s.last('A', 'no').why, 'big'); s.room.message('A', '[1'); assert.equal(s.last('A', 'no').why, 'invalid');
  assert.equal(s.do('B', 'end').why, 'owner'); s.now += 11_000; for (let i = 0; i < 41; i++) s.do('B', 'pause'); assert.equal(s.last('B', 'no').why, 'slow'); for (let i = 0; i < 170; i++) s.do('B', 'pause'); assert.equal(s.closed.get('B'), CLOSE.flood);
  s.room.message('A', '{"t":"time","c":7}'); assert.deepEqual(s.last('A', 'time'), { t: 'time', c: 7, s: s.now });
  s.do('A', 'end'); assert.equal(s.closed.get('A'), CLOSE.ended); assert.equal(s.closed.get('x2'), CLOSE.ended); assert.ok(!s.room.open);
});

await test('房间号和口令', async () => {
  const c = await newCode('key-one-two-three'); assert.match(c, /^[2-9A-Z]{12}$/); assert.equal(await readCode('key-one-two-three', c.toLowerCase().replace(/(.{4})/g, '$1 ')), c);
  assert.equal(await readCode('other-key-000000', c), ''); assert.equal(await readCode('key-one-two-three', c.slice(0, 11) + (c[11] === 'A' ? 'B' : 'A')), ''); assert.equal(await readCode('k', '../../x'), '');
  assert.ok(await same('a', 'a')); assert.ok(!(await same('a', 'ab')));
});
console.log('OK 房间规则 ' + count + ' 组');
