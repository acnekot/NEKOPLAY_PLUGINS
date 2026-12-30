#!/usr/bin/env node
// 自建房间的联调测试：真的 listen_together.js 和 relay/room.js，两台假的 NEKOPLAY，虚拟时钟，不联网。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { App, Clock, Relay, Server, track } from './listen-together-harness.mjs';
import { GAP, MODES, locate as timeline } from './relay/timeline.js';

const KEY = 'room-key-12345', ADDR = 'listen.example.com';
const random = (s) => () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
/** 房间里算的「现在」 */
const at = (r) => { const w = r.where(); return { title: r.list[w.i].title, pos: w.pos, playing: w.playing && !w.wait }; };
const heard = (x) => ({ title: x.player.track && x.player.track.title, pos: x.player.position, playing: x.player.playing });
/** 和房间差多少；出着声的必须是房间那首 */
const same = (x, r, what, max = 1000) => { const a = heard(x), b = at(r); assert.equal(a.title, b.title, what + '：同一首歌'); assert.equal(a.playing, b.playing, what + '：都在放 / 都停着'); assert.ok(Math.abs(a.pos - b.pos) < max, `${what}：和房间差 ${Math.round(a.pos - b.pos)}ms`); };
const titles = (x) => x.player.queue.map((t) => t.title);

async function setup({ a = {}, b = {}, n = 4, join = true } = {}) {
  const clock = new Clock(), server = new Server(clock), relay = new Relay(clock);
  const A = new App(clock, server, null, 'netease', { relay, sources: ['netease'], ...a }), B = new App(clock, server, null, 'netease', { relay, sources: ['qqmusic'], ...b });
  A.answers = [ADDR, KEY]; assert.match((await A.act('server')).toast, /能连上/);
  if (n) { A.play(Array.from({ length: n }, (_, i) => 500 + i)); await clock.run(5000); }
  assert.match((await A.act('createSelf')).toast, /房间开好了/); await clock.run(1000);
  const room = [...relay.rooms.values()][0]; await A.act('copy');
  if (join) { assert.equal((await B.act('join', '来听歌 ' + A.copied + '。')).toast, '已经进房'); await clock.run(8000); }
  return { clock, server, relay, room, A, B };
}

const tests = {};
tests['开房声音不断；朋友用别的音源放同一首，进度对得上'] = async () => {
  const { clock, relay, room, A, B } = await setup();
  assert.match(A.copied, /^https:\/\/listen\.example\.com\/r\/[2-9A-Z]{12}$/); assert.equal(A.player.loads, 1, '开房不重新打开正在放的歌');
  assert.deepEqual(room.list.map((x) => x.title), ['歌500', '歌501', '歌502', '歌503']); same(A, room, '房主'); same(B, room, '朋友');
  assert.equal(B.player.track.source, 'qqmusic'); assert.match(B.text(), /听众 1 的房间\n在线\n2 人 · 正在一起听/); assert.match(B.page('room/people'), /听众 1\n房主\n听众 2（我）/);
  B.page('room/list'); assert.deepEqual(B.tree.children.at(-1), { type: 'queue', id: 'room', source: true, notes: { 503: '待匹配' } }, '还没轮到的最后一首没找过'); assert.equal(A.lamp + B.lamp, 'okok');
  await clock.run(10_000); assert.deepEqual(B.player.queue.slice(0, 3).map((t) => t.source), ['qqmusic', 'qqmusic', 'qqmusic'], '后面两首先找好，换进列表');
  assert.equal(B.player.loads, 1, '换列表不打断正在放的'); assert.deepEqual(B.pairs, ['wss://' + ADDR]);
  const all = relay.log.join('\n'); for (const s of ['MUSIC_U', 'local', 'http://', KEY]) assert.ok(!all.includes(s), '不该发出去：' + s);
};
tests['十首歌连着放，两边始终差不到一秒'] = async () => {
  const { clock, room, A, B } = await setup({ n: 10, b: { skew: 7_300_000, delay: 180 }, a: { skew: -4000 } });
  for (let i = 0; i < 10; i++) { for (const x of [A, B]) same(x, room, '第 ' + (i + 1) + ' 首'); await clock.run(30_000); for (const x of [A, B]) same(x, room, '第 ' + (i + 1) + ' 首后半'); await clock.run(31_500); }
  assert.equal(A.player.loads, 11); assert.equal(B.player.loads, 11, '每首只打开一次'); assert.ok(B.player.seeks <= 12, '拖进度的次数 ' + B.player.seeks);
};
tests['谁都能控制：暂停、继续、拖进度、换歌'] = async () => {
  const { clock, room, A, B } = await setup();
  const both = async (what, ms = 5000) => { await clock.run(ms); same(A, room, what + '（甲）'); same(B, room, what + '（乙）'); };
  B.player.toggle(); await both('乙暂停'); assert.equal(at(room).playing, false); await clock.run(20_000);
  A.player.toggle(); await both('甲继续'); assert.ok(at(room).playing);
  B.player.seek(45_000); await both('乙拖进度'); assert.ok(at(room).pos > 45_000);
  A.player.load(3, true); await both('甲点第四首', 7000); assert.equal(at(room).title, '歌503');
  B.player.load(0, true); await both('乙点第一首', 7000); assert.equal(at(room).title, '歌500');
  A.player.next(); await clock.run(200); B.player.next(); await both('同时按下一首', 9000); assert.equal(at(room).title, '歌501', '只跳一首');
  A.player.toggle(); await both('暂停'); A.player.seek(10_000); await both('停着拖进度'); assert.equal(at(room).pos, 10_000);
};
tests['点正在放的这首：整个房间从头放'] = async () => {
  for (const loadMs of [30, 150, 400, 1500, 3500]) {
    const { clock, room, A, B } = await setup(); A.player.loadMs = B.player.loadMs = loadMs;
    const again = async (x, what) => {
      await clock.run(20_000); const was = at(room), k = room.room.cur.k; assert.ok(was.pos > 15_000, what + '：先放一会儿');
      x.player.load(x.player.index, true); await clock.run(loadMs + 4000); what += '，打开要 ' + loadMs;
      assert.equal(at(room).title, was.title, what); assert.equal(room.room.cur.k, k); assert.ok(at(room).playing && at(room).pos < loadMs + 4100, what + '：房间在 ' + at(room).pos);
      same(A, room, what + '（甲）'); same(B, room, what + '（乙）');
    };
    await again(A, '房主点'); await again(B, '朋友点');
    A.player.toggle(); await clock.run(3000); assert.equal(at(room).playing, false); const n = B.player.position; assert.ok(n > 2000);
    B.player.load(B.player.index, true); await clock.run(loadMs + 4000); assert.ok(at(room).playing && at(room).pos < loadMs + 4100, '停着时点：从头放，房间在 ' + at(room).pos); same(A, room, '停着时点（甲）'); same(B, room, '停着时点（乙）');
  }
};
tests['从头放的别的走法：上一首、只有一首歌时按下一首、放完了再点最后一首、停着跟的时候点'] = async () => {
  const { clock, room, A, B } = await setup({ n: 3 }); const near = (what, ms = 7000) => { assert.ok(at(room).playing && at(room).pos < ms, what + '：房间在 ' + at(room).pos); same(A, room, what + '（甲）'); same(B, room, what + '（乙）'); };
  await clock.run(20_000); B.player.seek(0); await clock.run(5000); near('按上一首回到开头');
  // 来电停着，回来直接点这首
  await clock.run(15_000); B.player.interrupt(); await clock.run(5000); B.player.load(B.player.index, true); await clock.run(5000); near('自己停着时点');
  await A.act('mode', 'order'); await clock.run(200_000); assert.match(A.text(), /放完了/); assert.equal(at(room).title, '歌502');
  B.player.load(B.player.index, true); await clock.run(5000); assert.equal(at(room).title, '歌502', '点的是最后一首，就放这首'); near('放完了再点');
  const one = await setup({ n: 1 }); await one.clock.run(20_000); one.B.player.next(); await one.clock.run(5000);
  assert.ok(at(one.room).pos < 6000, '只有一首时按下一首，房间在 ' + at(one.room).pos); same(one.A, one.room, '一首（甲）'); same(one.B, one.room, '一首（乙）');
};
tests['不能控制的人点正在放的这首：只提示，接着跟房间'] = async () => {
  for (const loadMs of [30, 400, 1500]) {
    const { clock, room, A, B } = await setup(); B.player.loadMs = loadMs; await A.act('perm', 'role'); await clock.run(15_000);
    const pos = at(room).pos, n = B.toasts.length; B.player.load(B.player.index, true); await clock.run(loadMs + 8000);
    assert.ok(at(room).pos > pos + loadMs + 7000, '房间没动'); same(B, room, '拉回房间'); same(A, room, '房主'); assert.deepEqual(B.toasts.slice(n), ['房主设了只有管理员能控制，可以投票'], '只提示一次');
    A.player.toggle(); await clock.run(3000); const m = B.toasts.length; B.player.load(B.player.index, true); await clock.run(loadMs + 5000);
    assert.equal(at(room).playing, false); same(B, room, '停着时点'); assert.equal(B.toasts.length, m + 1, '停着时点也只提示一次');
  }
};
tests['改列表：加歌、删歌、调顺序、清空后面的'] = async () => {
  const { clock, room, A, B } = await setup(); const loads = [A.player.loads, B.player.loads];
  const order = () => room.list.map((x) => x.title).join(), check = (want, what) => { assert.equal(order(), want, what); for (const x of [A, B]) assert.equal(titles(x).join(), want, what); };
  const q = (id) => ({ ...track('x', 'qqmusic'), id: '@qqmusic:' + id, title: '歌' + id });
  const go = async (x, cmd) => { x.player.execute(cmd); await clock.run(4000); };
  await go(B, { op: 'add', tracks: [q(601)], after: 'current' }); check('歌500,歌601,歌501,歌502,歌503', '乙加到下一首');
  await go(A, { op: 'add', tracks: [track(700), track(701)], after: 'end' }); check('歌500,歌601,歌501,歌502,歌503,歌700,歌701', '甲加两首');
  // 连着改两次，第二次在第一次的回音之前
  A.player.execute({ op: 'add', tracks: [track(710)], after: 'end' }); await clock.run(30); await go(A, { op: 'add', tracks: [track(711)], after: 'end' }); check('歌500,歌601,歌501,歌502,歌503,歌700,歌701,歌710,歌711', '连着加');
  const l = B.player.queue; B.player.queue = [l[0], ...l.slice(2, 5).reverse(), l[1]]; B.player.items = B.player.queue.map((_, i) => 'n' + i); B.player.queueRev++; B.player.mark(); await clock.run(4000); check('歌500,歌503,歌502,歌501,歌601', '乙删了几首又调了顺序');
  assert.deepEqual([A.player.loads, B.player.loads], loads, '都没有打断'); await go(A, { op: 'clearUpcoming' }); check('歌500', '清空后面的');
  same(A, room, '最后'); same(B, room, '最后'); await go(B, { op: 'add', tracks: [q(800)], after: 'end' }); await clock.run(60_000); assert.equal(heard(A).title, '歌800', '甲那边用自己的音源放乙加的歌'); same(A, room, '乙加的歌');
  // 放着的时候把正在放的那首删了：房间换到下一首
  A.play; const S = room.list[0].k; B.player.execute({ op: 'swap', tracks: B.player.queue, index: B.player.index }); await clock.run(2000); assert.equal(room.list[0].k, S, '内容没变就不发');
};
tests['两个人同时改列表：都留下'] = async () => {
  const { clock, room, A, B } = await setup();
  A.player.execute({ op: 'add', tracks: [track(720)], after: 'end' }); B.player.execute({ op: 'add', tracks: [{ ...track('x', 'qqmusic'), id: '@qqmusic:721', title: '歌721' }], after: 'end' }); await clock.run(5000);
  assert.deepEqual(room.list.slice(4).map((x) => x.title).sort(), ['歌720', '歌721']); for (const x of [A, B]) assert.deepEqual(titles(x), room.list.map((y) => y.title));
};
tests['本机放不了、只有别的版本：不出声，等下一首自动接上'] = async () => {
  const { clock, room, A, B } = await setup({ b: { has: (p, t) => t.title !== '歌501', maybe: ['歌501'] } });
  await clock.run(60_000 - at(room).pos + 5000); assert.equal(at(room).title, '歌501'); same(A, room, '甲照常放'); assert.equal(heard(B).playing, false); assert.equal(heard(B).title, '歌501');
  assert.match(B.text(), /「歌501」本机放不了：只找到别的版本，等下一首/); const loads = B.player.loads; await clock.run(20_000); assert.equal(B.player.loads, loads, '不反复试'); assert.ok(at(room).playing, '不影响别人');
  await clock.run(40_000); same(B, room, '下一首接上'); assert.doesNotMatch(B.text(), /等下一首/);
  B.has = () => true; A.player.load(1, true); await clock.run(6000); assert.equal(heard(B).playing, false); await B.act('again'); await clock.run(4000); same(B, room, '再找一次找到了');
};
tests['各人那版长短差两三秒：短的等，长的切，不会越差越多'] = async () => {
  for (const wrong of [-2600, 2600]) { const { clock, room, A, B } = await setup({ b: { wrong } }); await clock.run(60_000 * 3 + 9000); same(A, room, '甲'); same(B, room, '乙 ' + wrong); assert.equal(at(room).title, '歌503'); }
};
tests['来电只停自己，回来接着跟；放到一半出错不会把大家都停了'] = async () => {
  const { clock, room, A, B } = await setup(); B.player.interrupt(); await clock.run(8000); assert.ok(at(room).playing); same(A, room, '甲不受影响'); assert.equal(heard(B).playing, false); assert.match(B.text(), /只停了你自己/);
  B.player.toggle(); await clock.run(5000); same(B, room, '接回来'); B.player.interrupt(); await clock.run(3000); await B.act('follow'); await clock.run(5000); same(B, room, '点接着跟');
  B.player.crash(); await clock.run(5000); assert.ok(at(room).playing); assert.match(B.text(), /出错/); await clock.run(14_000); same(B, room, '过一会儿自己重新打开'); A.player.next(); await clock.run(6000); same(B, room, '下一首照常');
};
tests['断网：歌照放，灯变红，恢复后对齐；断着时按的暂停不会丢下房间'] = async () => {
  const { clock, relay, room, A, B } = await setup(); relay.cut(B); await clock.run(8000); assert.equal(B.lamp, 'bad'); assert.match(B.text(), /连不上中转服务/); assert.ok(heard(B).playing); assert.match(A.text(), /等朋友进来/);
  await clock.run(60_000); assert.equal(heard(B).title, '歌501', '断着也按时间线放下一首'); A.player.load(3, true); await clock.run(3000); relay.cut(B, true); await clock.run(17_000); assert.equal(B.lamp, 'ok'); same(B, room, '恢复后'); assert.equal(room.members().length, 2, '回来还是同一个人');
  relay.cut(B); B.life('network', { online: false, kind: 'none' }); await clock.run(1000); assert.match(B.text(), /设备没有连上网络/); B.player.toggle(); await clock.run(2000); assert.equal(heard(B).playing, false);
  relay.cut(B, true); B.life('network', { online: true, kind: 'wifi' }); await clock.run(1500); assert.equal(B.lamp, 'ok', '网络恢复马上连上'); await clock.run(5000); same(B, room, '连上以后');
  // 连接还在但没声息：自己发现并重连
  for (const c of B.conns) c.over = true; await clock.run(95_000); assert.equal(B.lamp, 'ok'); assert.equal(B.conns.size, 1); same(B, room, '假死以后');
};
tests['额度用完、口令不对、房间没了、地址不对都说清楚'] = async () => {
  const { clock, relay, room, A, B } = await setup(); relay.http429 = true; relay.cut(B); B.net = true; await clock.run(8000); assert.match(B.text(), /免费额度用完了，\d\d:\d\d 恢复/); assert.ok(heard(B).playing); relay.http429 = false; await clock.run(310_000); assert.equal(B.lamp, 'ok');
  assert.match((await A.act('leave')).toast, /房间已结束/); await clock.run(1000); assert.match(B.text(), /房间已经结束，这份列表接着放/); assert.ok(heard(B).playing); assert.equal(B.lamp, ''); assert.equal(B.player.slot.stepped, false);
  assert.match((await A.act('join', 'https://' + ADDR + '/r/ROOM2345678A')).toast, /已经结束/); assert.equal(room.open, false);
  A.answers = ['随便写', '']; assert.match((await A.act('server')).toast, /认不出来/); A.answers = [ADDR, 'wrong-key-00000']; await A.act('server'); assert.match((await A.act('createSelf')).toast, /口令不对/); assert.equal(A.player.slot, null, '没开成不动列表');
  A.net = false; assert.match((await A.act('createSelf')).toast, /连不上中转服务/); A.net = true; A.pairOk = false; assert.match((await A.act('createSelf')).toast, /没有允许/); A.answers = ['']; await A.act('server'); assert.match(A.text(), /还没填地址和口令/); assert.equal(A.secure.has('roomKey'), false);
};
tests['首页分两栏：自建那边不提网易云，网易云那边不提中转服务；没装网易云插件也能用自建'] = async () => {
  const clock = new Clock(), server = new Server(clock), relay = new Relay(clock), A = new App(clock, server, 'tokA', 'netease', { relay }), col = async (x) => { await A.act('side', x); return A.page('').split('\n').slice(4).join('\n'); };
  assert.match(await col('self'), /还没填地址和口令/); assert.doesNotMatch(await col('self'), /\n开房间\n|网易云/); assert.match(await col('ncm'), /开房间/); assert.doesNotMatch(await col('ncm'), /中转|地址/);
  A.noNcm = true; A.restart(); assert.doesNotMatch(await col('self'), /网易云/); assert.match(await col('ncm'), /先安装「网易云音乐」插件[\s\S]*插件中心/); assert.doesNotMatch(await col('ncm'), /邀请链接/);
  A.answers = [ADDR, KEY]; await A.act('server'); A.play([{ id: '@qqmusic:9', source: 'qqmusic', title: '歌9', duration: 60_000 }]); A.sources = ['qqmusic']; await clock.run(1000); assert.match((await A.act('createSelf')).toast, /房间开好了/);
  assert.match((await A.act('join', 'https://163cn.tv/abc')).toast, /这是网易云的邀请，先安装/); assert.match((await A.act('join', '随便')).toast, /没有认出/); assert.doesNotMatch(A.text(), /网易云/);
};
tests['进房就打开房间页，悬浮窗跟着房间变；离开后回到首页，悬浮窗收掉'] = async () => {
  const { clock, relay, A, B } = await setup(); const ROOM = 'plugin:listen_together/room'; assert.deepEqual(B.float, { title: '歌500', cover: '', tone: 'ok', status: '在线', sub: '2 人', open: ROOM });
  A.player.load(2, true); await clock.run(6000); assert.equal(B.float.title, '歌502'); await B.act('mine'); await clock.run(1500); assert.equal(B.float.title, '歌502', '听自己的列表时还写着房间在放什么'); assert.match(B.page('room'), /接着听房间/);
  assert.match(B.page(''), /听众 1 的房间\n2 人 · 正在放 歌502\n在线/); assert.ok(!B.tree.children.some((x) => x.type === 'input'), '已经在房间里就不用再进'); await B.act('back'); await clock.run(3000); assert.ok(B.player.slot.active); assert.doesNotMatch(B.page('room'), /接着听房间/);
  relay.cut(B); await clock.run(8000); assert.equal(B.float.tone, 'bad'); assert.equal(B.float.status, '掉线'); relay.cut(B, true); await clock.run(16_000);
  const out = await B.act('leave'); assert.equal(out.open, 'plugin:listen_together'); assert.equal(out.replace, true); assert.equal(B.float, null); assert.match(B.page('room'), /现在没有在房间里\n回到一起听/);
  assert.equal((await B.act('join', A.copied)).open, ROOM); await clock.run(1000); await A.act('leave'); await clock.run(1000); assert.equal(B.float, null); assert.match(B.page('room'), /房间已经结束，这份列表接着放\n听自己的列表\n回到一起听/);
};
tests['在一种房间里去另一种：先问一句，答应了才离开'] = async () => {
  const { clock, server, relay, room, A } = await setup({ a: {}, join: false }); A.stores.netease.set('cookie', JSON.stringify('MUSIC_U=tokA; __csrf=abc')); await clock.run(3000);
  await A.act('side', 'ncm'); assert.match(A.page(''), /你在自建房间里/); A.confirm = false; assert.equal((await A.act('create')).toast, undefined); assert.ok(room.open); assert.equal(server.room, null);
  A.confirm = true; assert.match((await A.act('create')).toast, /房间开好了/); await clock.run(3000); assert.equal(room.open, false, '自建的结束了'); assert.ok(server.room); assert.match(A.page('room'), /等朋友进来|正在一起听/); assert.equal(A.float.sub, '1 人');
  assert.match((await A.act('createSelf')).toast, /房间开好了/); await clock.run(3000); assert.equal(server.room, null); assert.equal([...relay.rooms.values()].at(-1).open, true); same(A, [...relay.rooms.values()].at(-1), '换回自建');
};
tests['空着开房：等人加歌，把自己的列表加进去'] = async () => {
  const { clock, room, A, B } = await setup({ n: 0, join: false }); assert.match(A.text(), /等人加歌/);
  B.play([600, 601].map(String)); B.player.queue.forEach((t) => { t.id = '@qqmusic:' + t.id; t.source = 'qqmusic'; }); await clock.run(1000); await B.act('join', A.copied); await clock.run(3000);
  assert.match((await B.act('addMine')).toast, /加了 2 首/); await clock.run(6000); same(A, room, '甲'); same(B, room, '乙'); assert.equal(at(room).title, '歌600'); assert.match((await B.act('addMine')).toast, /没有新的歌/);
};
tests['播放模式三种都同步'] = async () => {
  const { clock, room, A, B } = await setup({ n: 2 }); await A.act('mode', 'one'); await clock.run(2000); assert.equal(B.player.mode, 'loop_one'); await clock.run(66_000); assert.equal(at(room).title, '歌500'); same(B, room, '单曲循环'); same(A, room, '单曲循环');
  B.player.mode = 'loop_all'; B.player.mark(); await clock.run(2000); assert.equal(room.room.mode, 'all', '在播放页改模式也算'); await B.act('mode', 'order'); await clock.run(150_000); assert.match(A.text(), /放完了/); assert.equal(heard(A).playing, false); assert.equal(heard(B).playing, false);
  A.player.toggle(); await clock.run(6000); assert.equal(at(room).title, '歌500', '再按播放从头来'); same(A, room, '甲'); same(B, room, '乙');
};
tests['切回自己的列表：房间照走，回来接上；点别的列表也一样'] = async () => {
  const { clock, room, A, B } = await setup({ join: false }); B.play([650, 651]); B.player.queue.forEach((t) => { t.id = '@qqmusic:' + t.id; }); await clock.run(4000); await B.act('join', A.copied); await clock.run(5000); same(B, room, '进房');
  await B.act('mine'); await clock.run(2000); assert.equal(heard(B).title, '歌650'); assert.match(B.text(), /房间挂着/); B.player.seek(1000); B.player.toggle(); await clock.run(3000); assert.ok(at(room).playing, '自己这边的操作不进房间'); same(A, room, '甲');
  A.player.load(2, true); await clock.run(6000); assert.equal(heard(B).title, '歌650'); B.player.use(true); await clock.run(5000); same(B, room, '切回来'); assert.equal(B.lamp, 'ok');
  B.player.pick([{ ...track(660), id: '@qqmusic:660' }], 0); await clock.run(3000); assert.equal(heard(B).title, '歌660'); assert.ok(!room.list.some((x) => x.title === '歌660'), '在别处点歌回到自己的列表'); same(A, room, '甲不受影响');
  B.player.use(true); await clock.run(4000); await B.act('leave'); await clock.run(500); assert.equal(B.player.slot, null); assert.equal(heard(B).title, '歌660'); assert.equal(B.clock.q.filter((t) => B.timers.has(t.id)).length, 0, '退出后不留定时器'); assert.match(A.text(), /等朋友进来/);
};
tests['两个人的操作编号撞上：不把别人的回音当成自己的'] = async () => {
  const { clock, room, A, B } = await setup(); await clock.run(3000);
  // 两边各数各的，让编号对齐：乙没权限删歌，回音前先收到甲同号的操作
  const ids = { A: 0, B: 0 }, act = room.act.bind(room); room.act = (conn, mid, m) => { ids[mid === room.room.members[0].id ? 'A' : 'B'] = m.id; return act(conn, mid, m); };
  await A.act('mode', 'one'); await clock.run(1000); await B.act('mode', 'all'); await clock.run(1000);
  while (ids.B < ids.A) { await B.act('mode', room.room.mode === 'all' ? 'one' : 'all'); await clock.run(1000); } while (ids.A < ids.B) { await A.act('mode', room.room.mode === 'all' ? 'one' : 'all'); await clock.run(1000); }
  assert.equal(ids.A, ids.B); B.delay = 900; await A.act('perm', 'role'); B.player.execute({ op: 'clearUpcoming' }); await clock.run(6000);
  assert.equal(room.list.length, 4); for (const x of [A, B]) assert.deepEqual(titles(x), room.list.map((t) => t.title), '没删成就恢复');
};
tests['对时差一点：别人动了进度，不会先跳回开头、也不会断一下'] = async () => {
  for (const off of [-3, -120, -300, 250]) {
    const { clock, room, A, B } = await setup(); await clock.run(10_000); A.skew += off; const seeks = A.player.seeks; B.player.seek(45_000); let gaps = 0, low = 1e9;
    for (let i = 0; i < 40; i++) { await clock.run(50); if (A.player.seeks > seeks) low = Math.min(low, A.player.position); if (!A.player.playing) gaps++; }
    assert.ok(low > 44_000, off + '：跳到过 ' + low); assert.equal(gaps, 0, off + '：断了'); same(A, room, '差 ' + off);
  }
};
tests['重开应用回到房间；房主重开还是房主；停用就离开'] = async () => {
  const { clock, relay, room, A, B } = await setup(); for (const c of [...A.conns]) c.lose(1006); A.restart(); assert.match(A.text(), /回到上次的房间/); await clock.run(20_000); assert.ok(at(room).playing);
  assert.match((await A.act('resume', undefined, { kind: 'self' })).toast, /回到房间/); await clock.run(6000); same(A, room, '回来'); assert.match(A.text(), /结束房间/); B.life('disable'); await clock.run(1000); assert.equal(room.members().length, 1);
  await A.act('nick', '小猫'); await clock.run(500); assert.equal(room.members()[0].name, '小猫'); assert.equal(relay.rooms.size, 1);
};
tests['排查信息里没有地址、房间号、口令、名字；长列表只交一段'] = async () => {
  const { clock, room, A, B } = await setup({ n: 0, join: false }); A.play(Array.from({ length: 700 }, (_, i) => 1000 + i), 650); await clock.run(1000);
  await A.act('leave'); await A.act('createSelf'); await clock.run(3000); const r = [...A.relay.rooms.values()][1]; assert.equal(r.list.length, 500); assert.equal(at(r).title, '歌1650'); same(A, r, '长列表'); assert.equal(A.player.queue.length, 500);
  await A.act('nick', '小猫'); await clock.run(500); await A.act('diag'); for (const s of [ADDR, 'ROOM', KEY, '小猫', 'secret']) assert.ok(!A.copied.includes(s), '不该出现 ' + s); assert.match(A.copied, /进自建房间/); assert.ok(!room.open && B);
};

tests['随机播放：谁开都一样，两边同一个顺序，不断；关掉排回去'] = async () => {
  const { clock, room, A, B } = await setup({ n: 9 }); const loads = [A.player.loads, B.player.loads], before = titles(A).join(); A.player.mode = 'shuffle'; A.player.mark(); await clock.run(4000);
  assert.equal(room.room.mode, 'shuffle', '在播放页点随机也算'); assert.notEqual(titles(A).join(), before); for (const x of [A, B]) { assert.deepEqual(titles(x), room.list.map((t) => t.title)); assert.equal(x.player.mode, 'loop_all'); same(x, room, '打乱以后'); }
  assert.deepEqual([A.player.loads, B.player.loads], loads); await clock.run(62_000); assert.equal(room.where().i, 1); same(A, room, '下一首'); same(B, room, '下一首'); await B.act('mode', 'all'); await clock.run(3000); assert.equal(titles(A).join(), before); same(A, room, '关掉'); same(B, room, '关掉');
};
tests['只有管理员能控制：普通成员的操作不算，按下一首当投票，能加歌'] = async () => {
  const { clock, room, A, B } = await setup(); const me = room.members()[1].id, both = (w) => { same(A, room, w); same(B, room, w); };
  assert.match(A.text(), /谁能控制[\s\S]*设管理员/); assert.doesNotMatch(B.text(), /谁能控制|设管理员/); await A.act('perm', 'role'); await clock.run(500); assert.match(B.text(), /投票切歌[\s\S]*投票暂停/); assert.doesNotMatch(B.text(), /列表循环/);
  B.player.seek(50_000); await clock.run(6000); assert.match(B.toasts.at(-1), /只有管理员能控制/); both('拖进度拉回来'); B.player.load(3, true); await clock.run(6000); assert.equal(at(room).title, '歌500'); both('切歌拉回来');
  B.player.toggle(); await clock.run(3000); assert.ok(at(room).playing, '暂停只停自己'); assert.match(B.text(), /只停了你自己/); B.player.toggle(); await clock.run(4000); both('接回来');
  const l = titles(B).join(); B.player.put(B.player.queue.slice(0, 2), 0); B.player.mark(); await clock.run(3000); assert.equal(titles(B).join(), l, '删歌不算'); assert.equal(room.list.length, 4); B.player.execute({ op: 'add', tracks: [{ ...track('x', 'qqmusic'), id: '@qqmusic:77', title: '歌77' }], after: 'current' }); await clock.run(3000); assert.equal(room.list[1].title, '歌77', '能加歌'); assert.deepEqual(titles(A), titles(B));
  // 两个人的房间过半是两票：一个人投不够，房主点同意就切
  B.player.next(); await clock.run(3000); assert.equal(at(room).title, '歌500'); assert.match(B.toasts.at(-1), /已投票切歌/); same(B, room, '投票时照常放'); assert.match(A.text(), /投票切歌：1\/2，听众 2 发起\n同意切歌/); await A.act('vote', undefined, { what: 'next' }); await clock.run(5000); assert.equal(at(room).title, '歌77'); both('投票通过'); assert.doesNotMatch(A.text(), /投票切歌/);
  assert.match((await B.act('vote', undefined, { what: 'pause' })).toast, /已投票暂停/); assert.match((await B.act('vote', undefined, { what: 'pause' })).toast, /已经投过了/); await clock.run(46_000); assert.ok(at(room).playing); assert.match(B.text(), /投票暂停/); assert.doesNotMatch(B.text(), /1\/2/, '过期就没了');
  A.pick = [me]; await A.act('admins'); await clock.run(500); assert.match(A.text(), /听众 2\n管理员/); B.player.toggle(); await clock.run(3000); assert.equal(at(room).playing, false, '当了管理员就能控制'); B.player.toggle(); await clock.run(4000); both('继续'); A.pick = []; await A.act('admins'); await clock.run(500); assert.doesNotMatch(A.text(), /听众 2\n管理员/);
  for (const c of [...A.conns]) c.lose(1006); A.restart(); await clock.run(1000); assert.match(B.text(), /现在由你管理/); B.player.toggle(); await clock.run(2000); assert.equal(at(room).playing, false); await A.act('resume', undefined, { kind: 'self' }); await clock.run(3000); assert.doesNotMatch(B.text(), /由你管理/); assert.match(A.text(), /谁能控制/);
};
tests['聊天：两边都看得到，没看时数新的；掉线重连不刷屏；没发出去的放回输入框；不进排查信息'] = async () => {
  const { clock, relay, A, B } = await setup(), chat = (x) => x.page('room/chat'), label = (x) => x.page('room/list').match(/聊天.*/)[0]; assert.equal(label(A), '聊天'); await B.act('say', '这首好听'); await clock.run(500);
  assert.equal(label(A), '聊天 1'); assert.match(chat(B), /听众 2 进来了\n[^\n]*这首好听/); assert.equal(B.tree.stick, 'end'); assert.deepEqual([B.tree.children.at(-1).mine, B.tree.footer.action], [true, 'say']);
  assert.match(chat(A), /这首好听/); assert.deepEqual([A.tree.children.at(-1).mine, A.tree.children.at(-1).name], [false, '听众 2']); assert.equal(label(A), '聊天', '看了就不数了');
  await clock.run(1000); await B.act('say', '再来一句'); await B.act('say', '太快了'); await clock.run(300); assert.match(B.toasts.at(-1), /发得太快/); chat(B); assert.equal(B.tree.footer.value, '太快了'); assert.equal(B.tree.footer.rev, 1); assert.doesNotMatch(chat(A), /太快了/);
  relay.cut(B); assert.match((await B.act('say', '断着说的')).toast, /没发出去/); chat(B); assert.equal(B.tree.footer.value, '断着说的'); await clock.run(3000); assert.match(chat(A), /听众 2 离开了/);
  relay.cut(B, true); await clock.run(8000); assert.doesNotMatch(chat(A), /听众 2 离开了/); assert.match(chat(B), /这首好听/, '重连后还在'); await A.act('diag'); assert.ok(!A.copied.includes('好听'));
};
tests['没有系统密钥库的设备也能用，口令只记在内存里'] = async () => {
  const clock = new Clock(), server = new Server(clock), relay = new Relay(clock), A = new App(clock, server, null, 'netease', { relay, lacks: ['storage.secure'] }); A.restart(); A.answers = [ADDR, KEY]; assert.match((await A.act('server')).toast, /只记到关掉应用/);
  A.play([500]); await clock.run(1000); assert.match((await A.act('createSelf')).toast, /房间开好了/); assert.equal(A.secure.size, 0); assert.ok(![...A.stores.listen_together.values()].join().includes(KEY)); await A.act('leave'); A.restart(); assert.match((await A.act('createSelf')).toast, /还没填开房口令/);
};
tests['插件里的时间线算法和中转服务的一样'] = async () => {
  const body = fs.readFileSync(new URL('./listen_together.js', import.meta.url), 'utf8').match(/\nfunction locate\(list, mode, cur, now, gap\) \{[\s\S]*?\n\}/)[0], mine = new Function(body + '; return locate;')(), rnd = random(7);
  for (let i = 0; i < 4000; i++) {
    const list = Array.from({ length: Math.floor(rnd() * 6) }, (_, n) => ({ k: 'k' + n, dur: rnd() < .1 ? 0 : Math.floor(rnd() * 9000) + 1 })), mode = MODES[Math.floor(rnd() * 3)], cur = rnd() < .05 ? null : { k: 'k' + Math.floor(rnd() * 6), pos: Math.floor(rnd() * 9000), at: 50_000, playing: rnd() < .9 }, now = Math.floor(rnd() * 400_000);
    assert.deepEqual(mine(list, mode, cur, now, GAP), timeline(list, mode, cur, now));
  }
};
tests['两边乱按一气：停手以后总能对上'] = async () => {
  for (let seed = Number(process.env.FROM || 1), end = seed + Number(process.env.SEEDS || 12); seed < end; seed++) {
    const rnd = random(seed), int = (n) => Math.floor(rnd() * n), { clock, relay, room, A, B } = await setup({ n: 5, a: { delay: 20 + int(200), skew: int(90_000) - 45_000 }, b: { delay: 20 + int(400), wrong: int(5000) - 2500 } }), done = []; let id = 900;
    const acts = {
      toggle: (x) => x.player.track && x.player.toggle(), next: (x) => x.player.queue.length && x.player.next(), pick: (x) => x.player.queue.length && x.player.load(int(x.player.queue.length), true), again: (x) => x.player.track && x.player.load(x.player.index, true), seek: (x) => x.player.track && x.player.seek(int(55_000)),
      add: (x) => x.player.execute({ op: 'add', tracks: [{ ...track(++id), id: x === B ? '@qqmusic:' + id : String(id), source: x === B ? 'qqmusic' : 'netease' }], after: rnd() < .5 ? 'current' : 'end' }),
      del: (x) => { const p = x.player, i = int(p.queue.length); if (p.queue.length > 2 && i !== p.index) { p.put(p.queue.filter((_, n) => n !== i), i < p.index ? p.index - 1 : p.index); p.mark(); } },
      move: (x) => { const p = x.player, i = int(p.queue.length); if (i !== p.index) { const cur = p.track, q = p.queue.slice(), [t] = q.splice(i, 1); q.push(t); p.put(q, q.indexOf(cur)); p.mark(); } },
      mode: (x) => { x.player.mode = ['loop_all', 'loop_one', 'shuffle'][int(3)]; x.player.mark(); }, perm: () => { A.ui.onAction('perm', { value: rnd() < .5 ? 'role' : 'all' }); }, vote: (x) => { x.ui.onAction('vote', { what: ['next', 'pause', 'play'][int(3)] }); },
      net: (x) => { relay.cut(x); clock.set(() => relay.cut(x, true), int(9000)); }, away: (x) => { x.player.use(false); clock.set(() => x.player.use(true), int(6000)); }, call: (x) => { if (x.player.playing) { x.player.interrupt(); clock.set(() => { if (!x.player.playing && !x.player.loading) x.player.toggle(); }, int(5000) + 1500); } },
    };
    for (let round = 0; round < 6; round++) {
      for (let i = 0; i < 4; i++) { const x = rnd() < .5 ? A : B, name = Object.keys(acts)[int(Object.keys(acts).length)]; done.push((x === A ? '甲' : '乙') + name); acts[name](x); await clock.run(int(2500)); }
      await clock.run(30_000); if (at(room).playing === false && room.where().wait) await clock.run(3000);
      const who = `种子 ${seed}，按过 ${done.join(' ')}`, check = () => { for (const x of [A, B]) { if (x.player.ended) assert.equal(room.where().i, x.player.index, who); else same(x, room, who + (x === A ? '：甲' : '：乙')); assert.deepEqual(titles(x), room.list.map((t) => t.title), who); assert.equal(x.lamp, 'ok', who); } };
      // 可能正好赶上换歌，或者来电后自己停着（要点「接着跟」）：再看一次，还对不上就是真的
      try { check(); } catch { for (const x of [A, B]) if (x.text().includes('你停在这里')) await x.act('follow'); await clock.run(5000); if (room.where().wait) await clock.run(3000); try { check(); } catch (e) { for (const x of [A, B]) { await x.act('diag'); e.stack += '\n' + x.copied; } throw e; } }
    }
  }
};

let failed = 0; const only = process.argv[2];
for (const [name, fn] of Object.entries(tests)) {
  if (only && !name.includes(only)) continue;
  try { await fn(); console.log('OK  ' + name); } catch (e) { failed++; console.error('BAD ' + name + '\n    ' + (e.stack || e).toString().split('\n').slice(0, 60).join('\n    ')); }
}
if (failed) { console.error(failed + ' 项没过'); process.exit(1); }
console.log('SELF ROOM: ' + Object.keys(tests).length + ' TESTS PASSED');
