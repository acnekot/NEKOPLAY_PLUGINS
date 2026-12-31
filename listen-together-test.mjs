#!/usr/bin/env node
// 网易云房间的两端联调测试（双方同级关系），底子在 listen-together-harness.mjs
import assert from 'node:assert/strict';
import { App, Clock, Server, track, USERS } from './listen-together-harness.mjs';

const near = (a, b, what, max = 2000) => {
  assert.equal(a.now.id, b.now.id, what + '：同一首歌');
  assert.equal(a.now.playing, b.now.playing, what + '：都在放 / 都停着');
  assert.ok(Math.abs(a.now.pos - b.now.pos) < max, `${what}：进度差 ${a.now.pos - b.now.pos}ms`);
};

async function setup(shape, { join = true, a = 'netease', b = 'netease' } = {}) {
  const clock = new Clock(), server = new Server(clock, shape), A = new App(clock, server, 'tokA', a), B = new App(clock, server, 'tokB', b);
  A.play([500, 501, 502, 503]); await clock.run(3000);
  assert.match((await A.act('create')).toast, /房间开好了/);
  await A.act('copy');
  if (join) { assert.equal((await B.act('join', '来和我一起听 ' + A.copied + ' （来自网易云音乐）')).toast, '已经进房'); await clock.run(6000); }
  return { clock, server, A, B };
}

const tests = {};
for (const shape of ['nested', 'string', 'notime']) tests[`A 操作：换歌、暂停、拖进度、改列表都同步给 B（playCommand 写法 ${shape}）`] = async () => {
  const { clock, server, A, B } = await setup(shape), slack = shape === 'notime' ? 5000 : 2000;
  near(A, B, '刚进房', shape === 'notime' ? 12000 : slack);
  assert.deepEqual(B.player.queue.map((t) => t.id), ['500', '501', '502', '503']);
  assert.equal(B.player.slot.locked, false, '双方同级，进房方队列不锁定');
  A.player.load(2, true); await clock.run(7000); near(A, B, '换歌', slack);
  A.player.toggle(); await clock.run(8000); near(A, B, '暂停', slack);
  A.player.toggle(); await clock.run(12000); near(A, B, '继续', slack);
  A.player.seek(40_000); await clock.run(8000); near(A, B, '拖进度', slack);
  const loads = B.player.loads;
  A.player.execute({ op: 'add', tracks: [track(510)], after: 'end' });
  await clock.run(6000);
  assert.deepEqual(B.player.queue.map((t) => t.id), ['500', '501', '502', '503', '510'], '新加的歌按原顺序同步过去');
  assert.equal(B.player.loads, loads, '改列表不打断正在放的歌');
  assert.equal(server.commands(2002).length, 0, 'B 没动过播放器时不会回发指令');
  await clock.run(90_000); near(A, B, '自然放完、连着放下去', slack);
  assert.ok(B.text().includes('正在一起听'), B.text());
};

tests['同级控制：B 调进度、暂停、继续、换歌、改列表，A 全同步且不回环'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  near(A, B, '刚进房');
  assert.doesNotMatch(A.text(), /房主|朋友也能控制/, '网易云房间不区分房主开关');
  assert.doesNotMatch(B.text(), /房主/, '进房方也没有房主标签');
  assert.match(B.text(), /私信邀请/, '双方都能发起私信邀请');
  assert.match(B.text(), /双方同级/, '成员页写明双方同级');

  const aBase = server.commands(1001).length;
  // 1. B 拖进度（播放中）
  B.player.seek(32_000); await clock.run(6000);
  near(A, B, 'B 拖进度');
  assert.equal(server.commands(2002).at(-1).commandType, 'seek');
  assert.equal(server.commands(1001).length, aBase, 'A 照做后不回发');

  // 2. B 暂停，A 也跟着暂停
  B.player.toggle(); await clock.run(6000);
  assert.equal(B.now.playing, false); assert.equal(A.now.playing, false, 'B 暂停时 A 一起暂停');
  near(A, B, 'B 暂停');
  assert.equal(server.commands(2002).at(-1).commandType, 'PAUSE');
  assert.equal(server.commands(1001).length, aBase, 'A 暂停后不回发');

  // 3. 暂停状态下 B 拖进度，A 跟着对齐
  B.player.seek(12_000); await clock.run(12_000);
  near(A, B, 'B 暂停时拖进度');
  assert.equal(A.now.playing, false);

  // 4. B 继续播放，A 一起恢复
  B.player.toggle(); await clock.run(12_000);
  assert.equal(A.now.playing, true, 'B 继续播放时 A 一起恢复');
  near(A, B, 'B 继续播放');

  // 5. B 换歌，A 跟着换歌
  B.player.load(3, true); await clock.run(6000);
  assert.equal(A.now.id, '503');
  near(A, B, 'B 换歌');
  assert.equal(server.commands(1001).length, aBase, 'A 跟着换歌不回发');

  // 6. B 加歌、删歌、重排列表，A 无缝同步相同顺序且不打断当前播放
  const aLoads = A.player.loads;
  B.player.execute({ op: 'add', tracks: [track(520), track(521)], after: 'end' });
  await clock.run(6000);
  assert.deepEqual(A.player.queue.map((t) => t.id), ['500', '501', '502', '503', '520', '521'], 'B 加歌同步给 A');
  assert.equal(A.player.loads, aLoads, '加歌不打断 A 正在放的歌');

  // B 重排并删除 501（保持当前正在放的 503）
  B.player.execute({ op: 'swap', tracks: [track(520), track(503), track(500), track(521)], index: 1 });
  await clock.run(6000);
  assert.deepEqual(A.player.queue.map((t) => t.id), ['520', '503', '500', '521'], 'B 删歌重排同步给 A');
  assert.equal(A.player.loads, aLoads, '删歌重排不打断 A 正在放的歌');

  // 7. 接着再由 A 接管：A 暂停、换歌、拖进度，B 同样无缝同步
  const bBase = server.commands(2002).length;
  A.player.load(0, true); await clock.run(6000);
  near(A, B, 'A 切到 B 加的歌 520');
  assert.equal(B.now.id, '520');
  A.player.toggle(); await clock.run(6000);
  near(A, B, 'A 暂停');
  assert.equal(server.commands(2002).length, bBase, 'B 照做后不回发');
};

tests['B 点正在放的这首从头放：A 也从头'] = async () => {
  const { clock, A, B } = await setup('nested');
  await clock.run(20_000);
  B.player.load(0, true); await clock.run(9000);
  assert.equal(A.now.id, '500'); assert.equal(B.now.id, '500');
  assert.ok(A.now.playing && A.player.position < 10_000, 'A 也回到开头：' + A.player.position);
  near(A, B, 'B 重头放');
};

tests['双方都能把自己的列表加进网易云房间'] = async () => {
  const { clock, A, B } = await setup('nested', { join: false });
  B.play([610, 611]); await clock.run(1000);
  await B.act('join', A.copied); await clock.run(6000);
  const res = await B.act('addMine');
  assert.match(res.toast, /加了 2 首/);
  await clock.run(6000);
  assert.deepEqual(A.player.queue.map((t) => t.id), ['500', '501', '502', '503', '610', '611']);
};

for (const [a, b] of [['netease_beta', 'netease'], ['netease', 'netease_beta']]) tests[`音源插件可以不一样：A ${a}，B ${b}`] = async () => {
  const { clock, server, A, B } = await setup('nested', { a, b }); near(A, B, '进房');
  assert.equal(B.player.track.source, b); assert.deepEqual(server.room.list, ['500', '501', '502', '503'], '发出去的是网易云的歌曲号');
  A.player.load(3, true); await clock.run(8000); near(A, B, 'A 换歌');
  B.player.load(1, true); await clock.run(8000); near(A, B, 'B 换歌');
  B.restart(); await B.act('resume'); await clock.run(8000); near(A, B, '重开后还用原来那个插件');
};

tests['设置里关掉：退出房间'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  assert.equal([...A.ui.settings].map((x) => x.section + ' ' + x.type + ' ' + x.default).join(), 'labs switch false');
  await A.act('enable', true); assert.ok(server.room); await A.act('enable', false); await clock.run(500); assert.equal(server.room, null);
};

tests['发出去的指令和次数合理，换歌缓冲完再报'] = async () => {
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
  assert.match((await A.act('leave')).toast, /退出/); assert.equal(server.room, null); assert.equal(A.clock.q.filter((t) => A.timers.has(t.id)).length, 0, '退出后不留定时器');
};

tests['点正在放的这首从头放：朋友也从头'] = async () => {
  for (const loadMs of [50, 400, 1500]) {
    const { clock, A, B } = await setup('nested'); A.player.loadMs = loadMs; await clock.run(20_000);
    const check = (what) => { for (const x of [A, B]) { assert.equal(x.now.id, '500', what); assert.ok(x.now.playing && x.player.position < loadMs + 9500, `${what}：放到 ${x.player.position}`); } assert.ok(Math.abs(A.player.position - B.player.position) < 1500, what + '：差得太多'); };
    A.player.load(0, true); await clock.run(loadMs + 9000); check('放着时点');
    await clock.run(15_000); A.player.toggle(); await clock.run(8000); A.player.load(0, true); await clock.run(loadMs + 9000); check('停着时点');
  }
};

tests['官方客户端那边操作：本机照做，而且不发回去'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false });
  server.room.users.push(USERS.tokB); await clock.run(6000);
  const n = server.commands().length;
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 502, clientSeq: 1, userId: 2002, serverSeq: clock.now }; await clock.run(8000);
  assert.equal(A.now.id, '502'); assert.ok(A.now.playing); assert.equal(server.commands(1001).length, n, '照做之后不再报一遍');
  server.room.cmd = { commandType: 'PAUSE', playStatus: 'PAUSE', progress: 9000, targetSongId: 502, clientSeq: 2, userId: 2002, serverSeq: clock.now }; await clock.run(12000);
  assert.equal(A.now.playing, false); assert.equal(server.commands(1001).length, n);
  server.room.cmd = { commandType: 'GOTO', playStatus: 'PLAY', progress: 0, targetSongId: 600, clientSeq: 3, userId: 2002, serverSeq: clock.now }; await clock.run(14000);
  assert.equal(A.now.id, '600', '朋友点了列表里没有的歌：加进来再放'); assert.ok(server.room.list.includes('600'));
};

tests['本机放不了的歌不暂停对方，且自己也能直接切下一首'] = async () => {
  const { clock, A, B } = await setup('nested');
  B.player.blocked.add('501'); A.player.load(1, true); await clock.run(9000);
  assert.equal(B.now.id, '501'); assert.equal(B.now.playing, false); assert.equal(A.now.playing, true, 'B 放不了时不把 A 暂停');
  assert.match(B.text(), /「歌501」本机放不了/);
  const loads = B.player.loads; await clock.run(15_000); assert.equal(B.player.loads, loads, '不反复重试');
  // B 自己就能换到下一首，两边一起切走
  B.player.load(2, true); await clock.run(8000); near(A, B, 'B 换到能放的下一首'); assert.doesNotMatch(B.text(), /放不了/);
};

tests['进房时正在放的那首就放不了'] = async () => {
  const { clock, A, B } = await setup('nested', { join: false });
  B.player.blocked.add('500'); await B.act('join', A.copied); await clock.run(5000);
  assert.match(B.text(), /「歌500」本机放不了/); assert.equal(A.now.playing, true, '不把对方暂停');
  A.player.load(1, true); await clock.run(8000); near(A, B, '换了能放的');
};

tests['来电打断只停自己，按播放或点「接着跟」接上；放别的列表互不干扰'] = async () => {
  const { clock, A, B } = await setup('nested');
  B.player.interrupt(); await clock.run(5000);
  assert.equal(B.now.playing, false); assert.equal(A.now.playing, true, '系统打断不暂停对方');
  assert.match(B.text(), /只停了你自己/);
  A.player.load(2, true); await clock.run(8000); assert.equal(B.now.id, '500', '打断期间不抢着放起来');
  B.player.toggle(); await clock.run(8000); near(A, B, '按播放接着跟');
  B.play([700, 701]); await clock.run(6000); assert.equal(B.now.id, '700', '在别处点列表切去听自己的'); assert.ok(B.now.playing); assert.match(B.text(), /你在听自己的列表/);
  assert.equal(A.now.id, '502', '不影响房间里正在放的');
  B.player.use(true); await clock.run(8000); near(A, B, '切回一起听');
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
  await clock.run(60_000); assert.ok(A.now.playing && B.now.playing); assert.equal(A.now.id, '501', '到头接着放下一首'); assert.equal(B.now.id, '501', '另一方也接着放');
  A.player.load(3, true); await clock.run(5000); assert.equal(B.now.id, '501');
  server.down = false; await clock.run(25_000); near(A, B, '恢复以后'); assert.equal(B.now.id, '503');
  for (const x of [A, B]) { assert.equal(x.lamp, 'ok'); assert.match(x.text(), /正在一起听/); }
};

tests['先黄后红：断一下只算连接中'] = async () => {
  const { clock, server, A } = await setup('nested', { join: false }); const seen = [];
  const watch = clock.set(() => { if (seen.at(-1) !== A.lamp) seen.push(A.lamp); }, 50, 50);
  server.down = true; await clock.run(6500); server.down = false; await clock.run(4000); assert.ok(['ok,busy,ok', 'ok,busy,bad,ok'].includes(seen.join()), seen.join());
  server.down = true; await clock.run(15_000); assert.equal(seen.at(-2) + seen.at(-1), 'busybad'); clock.clear(watch);
};

tests['掉线时自己按了暂停：连上以后不给他放起来'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  server.down = true; await clock.run(10_000); B.player.toggle(); await clock.run(5000); server.down = false; await clock.run(25_000);
  assert.equal(B.lamp, 'ok'); assert.equal(B.now.playing, false); assert.match(B.text(), /你按了暂停/);
  B.player.toggle(); await clock.run(8000); near(A, B, '再按播放');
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

tests['本体太旧：装的时候就说要更新'] = async () => {
  const clock = new Clock(), server = new Server(clock); assert.throws(() => new App(clock, server, 'tokA', 'netease', { old: true }), /需要更新 NEKOPLAY/);
};

tests['重开应用：回到上次的房间，双方照样能控制'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  const seq = Math.max(...server.commands().map((c) => c.clientSeq));
  A.restart(); B.restart(); assert.match(A.text(), /回到上次的房间/);
  assert.match((await A.act('resume')).toast, /回到房间/); assert.match((await B.act('resume')).toast, /回到房间/);
  await clock.run(6000);
  A.player.load(1, true); await clock.run(9000); near(A, B, '重开后 A 换歌');
  assert.ok(server.commands(1001).at(-1).clientSeq > seq, '指令序号接着往上走');
  B.player.load(2, true); await clock.run(9000); near(A, B, '重开后 B 也能换歌');
  await A.act('leave'); await clock.run(20_000); assert.match(B.text(), /房间已经结束/);
  B.restart(); assert.doesNotMatch(B.text(), /回到上次的房间/);
};

tests['读不到播放指令：说清楚，只同步列表'] = async () => {
  const { clock, B } = await setup('none'); await clock.run(8000);
  assert.deepEqual(B.player.queue.map((t) => t.id), ['500', '501', '502', '503']); assert.equal(B.now.playing, false); assert.match(B.text(), /读不到对方的播放进度/);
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
  assert.equal((await p).toast, '已经进房'); assert.ok(server.of('end/v2', 2002).length === 1); assert.match(B.text(), /正在一起听|房间挂着/);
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
  A.player.put(Array.from({ length: 2200 }, (_, i) => track(500 + i)), 300); A.player.load(300, true); await clock.run(4000);
  assert.equal(server.room.list.length, 2000); assert.ok(server.room.list.includes('800')); assert.doesNotMatch(A.text(), /不是网易云的歌/);
};

tests['退出后回到自己原来的列表和位置；停用插件时结束房间'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  B.play([650, 651], 1); await clock.run(5000); const pos = B.now.pos; await B.act('join', A.copied); await clock.run(4000); near(A, B, '进房'); await B.act('leave');
  await clock.run(1000); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']); assert.equal(B.now.id, '651'); assert.equal(B.now.playing, false); assert.ok(Math.abs(B.now.pos - pos) < 1000, '位置还在');
  await A.act('create'); assert.ok(server.room); A.ui.onLifecycle({ type: 'disable' }); await clock.run(1500); assert.equal(server.room, null);
};

tests['B 切回自己的列表：各听各的，房间照样挂着，切回来跟上'] = async () => {
  const { clock, server, A, B } = await setup('nested', { join: false });
  B.play([650, 651], 1); await clock.run(5000); await B.act('join', A.copied); await clock.run(6000); near(A, B, '进房');
  await B.act('mine'); await clock.run(3000); assert.equal(B.now.id, '651'); assert.ok(B.now.playing, '自己的列表接着放'); assert.match(B.text(), /房间挂着/);
  const beats = server.of('heartbeat', 2002).length, loads = B.player.loads;
  A.player.load(2, true); await clock.run(8000); A.player.toggle(); await clock.run(8000);
  assert.equal(B.now.id, '651', '对方换歌、暂停都不动自己在听的'); assert.ok(B.now.playing); assert.equal(B.player.loads, loads);
  A.player.execute({ slot: 'room', op: 'add', tracks: [track(510)], after: 'end' }); A.player.toggle(); await clock.run(20_000);
  assert.ok(B.player.view({}).queue.some((t) => t.id === '510'), '停着的那份也跟着改列表'); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']);
  assert.ok(server.of('heartbeat', 2002).length > beats, '没退房，还在报平安'); assert.equal(server.commands(2002).length, 0, '自己的操作不发进房间');
  B.player.use(true); await clock.run(6000); near(A, B, '切回一起听'); assert.match(B.text(), /正在一起听/);
  await B.act('mine'); await clock.run(2000); assert.deepEqual(B.player.queue.map((t) => t.id), ['650', '651']); assert.ok(B.now.playing, '自己的列表和位置没丢');
};

tests['A 切回自己的列表：B 那边不停、自然接着放并可控制，A 切回来接上'] = async () => {
  const { clock, server, A, B } = await setup('nested');
  await A.act('mine'); await clock.run(1000); A.player.pick([track(660), track(661)], 0); await clock.run(3000);
  const n = server.commands(1001).length; assert.equal(A.now.id, '660'); assert.ok(!server.room.list.includes('660'), '自己的列表不进房间');
  A.player.seek(30_000); A.player.toggle(); await clock.run(4000); assert.equal(server.commands(1001).length, n, '自己拖进度、暂停都不报');
  assert.ok(B.now.playing); assert.equal(B.now.id, '500');
  await clock.run(60_000);
  assert.equal(server.room.cmd.targetSongId, 501, 'B 放完自动进下一首并报给房间');
  assert.equal(B.now.id, '501'); assert.ok(B.now.playing);
  // B 主动切到 503
  B.player.load(3, true); await clock.run(8000);
  assert.equal(A.now.id, '660', '朋友换歌也不动自己在听的'); assert.equal(A.player.view({}).track.id, '503');
  A.player.use(true); await clock.run(5000); assert.equal(A.now.id, '503', '切回一起听'); near(A, B, '切回对齐');
  assert.equal(server.commands(1001).length, n, '切回来对齐不发多余指令');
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
