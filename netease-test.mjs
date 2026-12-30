#!/usr/bin/env node
// 网易云正式版和 Beta 的接口测试：假服务 + 按已知返回格式写的样本，检查请求发得对不对、返回转得对不对。
// 样本不是真账号录的，只能说明「返回长这样时插件处理正确」，不能说明网易云现在一定这样返回。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const ecb = (buf, key, dec) => { const c = dec ? crypto.createDecipheriv('aes-128-ecb', key, null) : crypto.createCipheriv('aes-128-ecb', key, null); return Buffer.concat([c.update(buf), c.final()]); };
const cbc = (buf, key, iv, dec) => { const c = dec ? crypto.createDecipheriv('aes-128-cbc', key, iv) : crypto.createCipheriv('aes-128-cbc', key, iv); return Buffer.concat([c.update(buf), c.final()]); };
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');

// 正式版的 header 是对象，Beta 的是 JSON 文本，两种客户端都这样发过
const headerOf = (h) => (typeof h === 'string' ? JSON.parse(h) : h);

/** 把发出去的请求解开：weapi / eapi 都还原成 {path, data} */
function open(o) {
  const u = new URL(o.url);
  if (u.pathname.startsWith('/weapi/')) {
    const inner = cbc(Buffer.from(o.form.params, 'base64'), 'nK7qPz3Wm9XvL2tR', '0102030405060708', true).toString();
    return { path: u.pathname.slice(6), channel: 'weapi', data: JSON.parse(cbc(Buffer.from(inner, 'base64'), '0CoJUm6Qyw8W8jud', '0102030405060708', true).toString()) };
  }
  if (u.pathname.startsWith('/eapi/')) {
    assert.match(o.form.params, /^[0-9A-F]+$/, 'eapi 参数要是大写十六进制');
    const [path, text, digest] = ecb(Buffer.from(o.form.params, 'hex'), 'e82ckenh8dichen8', true).toString().split('-36cd479b6b5-');
    assert.equal(path, u.pathname.replace('/eapi/', '/api/'));
    assert.equal(digest, md5('nobody' + path + 'use' + text + 'md5forencrypt'));
    return { path: u.pathname.slice(5), channel: 'eapi', data: { ...JSON.parse(text), header: headerOf(JSON.parse(text).header) } };
  }
  return { path: u.host + u.pathname, data: null };
}

let plugin = '';
function load(replies, cookie = 'MUSIC_U=u1; __csrf=c1') {
  const log = [];
  const store = { cookie };
  const nk = {
    register(s) { nk.source = s; }, log() {}, md5,
    aes: (o) => (o.mode === 'ecb' ? ecb(Buffer.from(o.data), o.key) : cbc(Buffer.from(o.data), o.key, o.iv)).toString('base64'),
    store: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v; } },
    host: { has: () => true, level: () => 1 },
    async http(o) {
      const r = open(o); log.push({ ...r, req: o });
      const hit = replies[r.path]; if (hit === undefined) throw new Error('测试没准备这个接口：' + r.path);
      const body = typeof hit === 'function' ? hit(r.data, o) : hit;
      const status = body && body.__status || 200;
      return { status, headers: {}, header: () => null, body: JSON.stringify(body), json: () => body };
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL('./' + plugin, import.meta.url), 'utf8'), { nk, console, setTimeout, clearTimeout });
  return { s: nk.source, log };
}
const plain = (v) => JSON.parse(JSON.stringify(v));

const song = { id: 347230, name: '海阔天空', ar: [{ id: 11127, name: 'Beyond' }], al: { id: 34209, name: '海阔天空', picUrl: 'http://p1.music.126.net/a.jpg' }, dt: 326000, fee: 1 };
const file = { handle: 'h1', name: '我的 歌.v2.flac', ext: 'flac', mime: 'audio/flac', size: 1234, md5: 'a'.repeat(32), title: '我的歌', artist: '我', album: '' };
const myself = { userId: 1001, nickname: '甲', avatarUrl: 'http://p1.music.126.net/w.jpg' }, you = { userId: 2002, nickname: '乙', avatarUrl: 'http://p1.music.126.net/y.jpg' };
const me = { '/w/nuser/account/get': { code: 200, profile: myself } };
const nos = { result: { resourceId: 'res1', objectKey: 'obj/ab/cd', token: 'tok1' } };
const node = 'nosup-jd1.127.net', uploadUrl = node + '/jd-musicrep-privatecloud-audio-public/obj%2Fab%2Fcd';

const tests = {
  async 最近播放() {
    const { s, log } = load({ '/play-record/song/list': { code: 200, data: { total: 3, list: [
      { resourceId: '347230', resourceType: 'SONG', playTime: 1798290000000, data: song, multiTerminalInfo: { os: 'iphone', osText: 'iPhone' } },
      { resourceId: '1', playTime: 1798280000000, data: { ...song, id: 1 } },
      { resourceId: '2', playTime: 1, data: null },
    ] } } });
    const l = plain(await s.recentPlays(300));
    assert.equal(log[0].data.limit, 300);
    assert.equal(l.length, 2);
    assert.deepEqual([l[0].id, l[0].title, l[0].artist, l[0].playedAt, l[0].device], ['347230', '海阔天空', 'Beyond', 1798290000000, 'iPhone']);
    assert.equal(l[1].device, '');
    assert.deepEqual(plain(await load({ '/play-record/song/list': { code: 200 } }).s.recentPlays()), []);
  },
  async 副歌() {
    const { s, log } = load({ '/song/chorus': { code: 200, chorus: [{ id: 347230, startTime: 58770, endTime: 82870 }] } });
    assert.deepEqual(plain(await s.songChorus('347230')), [{ start: 58770, end: 82870 }]);
    assert.equal(log[0].data.ids, '[347230]');
    assert.equal(log[0].data.header.MUSIC_U, 'u1');
    assert.equal(log[0].req.url, 'https://interface.music.163.com/eapi/song/chorus');
    assert.deepEqual(plain(await load({ '/song/chorus': { code: 200, chorus: [] } }).s.songChorus('1')), []);
  },
  async 动态封面() {
    const hit = load({ '/songplay/dynamic-cover': { code: 200, data: { videoPlayUrl: 'http://vodkgeyttp8.vod.126.net/x.mp4' } } });
    assert.deepEqual(plain(await hit.s.dynamicCover('9')), { url: 'https://vodkgeyttp8.vod.126.net/x.mp4' });
    assert.equal(hit.log[0].data.songId, 9);
    assert.equal(await load({ '/songplay/dynamic-cover': { code: 200, data: null } }).s.dynamicCover('9'), null);
  },
  async 云盘上传() {
    const { s, log } = load({
      '/cloud/upload/check': { code: 200, needUpload: true, songId: 's0' }, '/nos/token/alloc': { code: 200, ...nos },
      'wanproxy.127.net/lbs': { upload: ['http://' + node] }, [uploadUrl]: { requestId: 'x' },
      '/upload/cloud/info/v2': { code: 200, songId: 's1' }, '/cloud/pub/v2': { code: 200 },
    });
    assert.deepEqual(plain(await s.cloudUpload(file)), { id: 's1', existed: false });
    const by = Object.fromEntries(log.map((l) => [l.path, l]));
    assert.equal(by['/cloud/upload/check'].data.length, 1234);
    assert.deepEqual([by['/nos/token/alloc'].data.filename, by['/nos/token/alloc'].data.ext], ['我的歌_v2', 'flac']);
    const up = by[uploadUrl].req;
    assert.equal(up.bodyFile, 'h1'); assert.equal(up.headers['x-nos-token'], 'tok1'); assert.equal(up.headers['Content-MD5'], file.md5);
    assert.ok(!('Cookie' in up.headers), '登录信息不能发给存储节点');
    const info = by['/upload/cloud/info/v2'].data;
    assert.deepEqual([info.songid, info.song, info.album, info.resourceId, info.filename], ['s0', '我的歌', '未知专辑', 'res1', file.name]);
    assert.equal(by['/cloud/pub/v2'].data.songid, 's1');
  },
  async 云盘上传_网易云已经有这个文件() {
    const { s, log } = load({
      '/cloud/upload/check': { code: 200, needUpload: false, songId: 's0' }, '/nos/token/alloc': { code: 200, ...nos },
      '/upload/cloud/info/v2': { code: 200, songId: 's1' }, '/cloud/pub/v2': { code: 200 },
    });
    assert.equal((await s.cloudUpload(file)).existed, true);
    assert.ok(!log.some((l) => l.req.bodyFile), '不用再传文件');
  },
  async 云盘上传_只分到IP地址的节点() {
    const { s, log } = load({
      '/cloud/upload/check': { code: 200, needUpload: true, songId: 's0' }, '/nos/token/alloc': { code: 200, ...nos },
      'wanproxy.127.net/lbs': { upload: ['http://1.2.3.4'] }, [uploadUrl.replace(node, '1.2.3.4')]: { requestId: 'x' },
      '/upload/cloud/info/v2': { code: 200, songId: 's1' }, '/cloud/pub/v2': { code: 200 },
    });
    // Beta 的文件头用 @hosts 限定了域名，连不了 IP 地址；正式版没限定
    if (plugin === 'netease_beta.js') await assert.rejects(s.cloudUpload(file), /请用正式版/);
    else assert.equal((await s.cloudUpload(file)).id, 's1');
    assert.equal(log.some((l) => l.path === '/cloud/pub/v2'), plugin !== 'netease_beta.js');
  },
  async 云盘上传_出错() {
    await assert.rejects(load({}, '').s.cloudUpload(file), /请先登录/);
    const base = { '/cloud/upload/check': { code: 200, needUpload: true, songId: 's0' }, '/nos/token/alloc': { code: 200, ...nos } };
    await assert.rejects(load({ ...base, 'wanproxy.127.net/lbs': {} }).s.cloudUpload(file), /上传服务器/);
    const bad = load({ ...base, 'wanproxy.127.net/lbs': { upload: ['http://' + node] }, [uploadUrl]: { __status: 403 } });
    await assert.rejects(bad.s.cloudUpload(file), /403/);
    assert.ok(!bad.log.some((l) => l.path.includes('cloud/info')), '没传成就不能登记');
    await assert.rejects(load({ '/cloud/upload/check': { code: 301 } }).s.cloudUpload(file), /请先登录/);
  },
  async 私信_会话列表() {
    const { s, log } = load({ ...me, '/msg/private/users': { code: 200, more: true, newMsgCount: 2, msgs: [
      { fromUser: you, toUser: myself, lastMsg: JSON.stringify({ type: 6, msg: '在吗' }), newMsgCount: 2, lastMsgTime: 1798290000000 },
      { fromUser: myself, toUser: { ...you, userId: 3003, nickname: '丙' }, lastMsg: JSON.stringify({ type: 1, msg: '听这首', song }), newMsgCount: 0, lastMsgTime: 1798280000000 },
      { fromUser: null, toUser: null, lastMsg: '坏的' },
    ] } });
    const r = plain(await s.messageThreads(0, 30));
    assert.deepEqual(r, { more: true, ...(plugin === 'netease.js' ? { next: 3 } : {}), items: [
      { user: { uid: '2002', name: '乙', avatar: 'https://p1.music.126.net/y.jpg' }, text: '在吗', time: 1798290000000, unread: 2 },
      { user: { uid: '3003', name: '丙', avatar: 'https://p1.music.126.net/y.jpg' }, text: '[单曲] 海阔天空 听这首', time: 1798280000000, unread: 0 },
    ] });
    const q = log.find((l) => l.path === '/msg/private/users').data; assert.deepEqual([q.offset, q.limit, q.total], [0, 30, 'true']);
    assert.deepEqual(plain(await load({ ...me, '/msg/private/users': { code: 200 } }).s.messageThreads(0)), { items: [], more: false, ...(plugin === 'netease.js' ? { next: 0 } : {}) });
    await assert.rejects(load({}, '').s.messageThreads(0), /请先登录/);
  },
  async 私信_官方号收进文件夹() {
    const T = 1798290000000, own = (id, name) => ({ userId: id, nickname: name, avatarUrl: 'http://p1.music.126.net/o.jpg' });
    const row = (u, msg, time, n) => ({ fromUser: u, toUser: myself, lastMsg: JSON.stringify({ type: 6, msg }), newMsgCount: n, lastMsgTime: time });
    const USERS = '/msg/private/users', LIST = '/communication/aggregation/dialogue/list';
    const all = [row(own(8888, '官方号消息'), '通知甲', T, 3), row(own(9001, '官号甲'), '通知甲', T, 3), row(you, '在吗', T - 5, 1), row(own(9002, '官号乙'), '通知乙', T - 9, 2)];
    const rec = (id, name, briefText, time, unreadCount) => ({ userInfoVO: { userInfoDetailList: [own(id, name)] }, lastMsg: { time, briefText }, msgCountVO: unreadCount === undefined ? undefined : { unreadCount } });
    const server = { ...me, [USERS]: ({ offset }) => (offset ? { code: 200, more: false, msgs: [row(own(9002, '官号乙'), '通知乙', T - 9, 2), row({ ...you, userId: 3003, nickname: '丙' }, '早', T - 20, 0)] } : { code: 200, more: true, msgs: all }),
      [LIST]: (d) => (JSON.parse(d.dialogueAggregationQueryMeta).time === -1 ? { code: 200, data: { more: true, records: JSON.stringify([rec(9001, '官号甲', '通知甲', T, 3), rec(9002, '官号乙', '', T - 9)]) } } : { code: 200, data: { more: false, records: [rec(9003, '官号丙', '旧通知', T - 99, 0)] } }) };
    const { s, log } = load(server), r = plain(await s.messageThreads(0, 30));
    assert.deepEqual(r.items.map((i) => [i.user.uid, i.unread, i.folder || '']), [['8888', 5, '8888'], ['2002', 1, '']], '里面的号不再单独列一遍，条数是里面加起来的');
    assert.deepEqual(r.items[0].items.map((i) => [i.user.name, i.text, i.unread]), [['官号甲', '通知甲', 3], ['官号乙', '通知乙', 2], ['官号丙', '旧通知', 0]]);
    assert.deepEqual([r.more, r.next], [true, 4], '下一页按网易云给的条数算');
    const asked = log.filter((l) => l.path === LIST).map((l) => [l.channel, JSON.parse(l.data.dialogueAggregationQueryMeta)]);
    assert.deepEqual(asked, [['eapi', { aggregationType: 1, relatedId: 8888, time: -1, limit: 20 }], ['eapi', { aggregationType: 1, relatedId: 8888, time: T - 9, limit: 20 }]]);
    const p2 = plain(await s.messageThreads(4, 30)); assert.deepEqual(p2.items.map((i) => i.user.uid), ['3003'], '后面几页里的官方号也收进去'); assert.equal(log.filter((l) => l.path === LIST).length, 2, '翻页不重复问');
    assert.equal(plain(await s.messageFolder('8888')).items.length, 3); assert.deepEqual(plain(await s.messageFolder('1')), { items: [], more: false });
    const bad = plain(await load({ ...server, [LIST]: { code: 500 } }).s.messageThreads(0, 30)); assert.deepEqual(bad.items.map((i) => i.user.uid), ['9001', '2002', '9002'], '没问到文件夹时，里面的号照常列出来，不重复');
    const none = load({ ...me, [USERS]: { code: 200, more: false, msgs: all.slice(2, 3) } }); await none.s.messageThreads(0, 30); assert.ok(!none.log.some((l) => l.path === LIST), '没有这一行就不多问');
  },
  async 私信_看过了告诉网易云() {
    const READ = '/communication/msg/unread/count/clean', { s, log } = load({ ...me, [READ]: { code: 200, data: { success: true } } }), hits = (l) => l.filter((x) => x.path === READ);
    assert.equal(await s.markRead('2002', 5), true);
    assert.deepEqual(hits(log).map((l) => [l.channel, l.data.userId]), [['eapi', '2002']], '只清这一个人');
    for (const id of ['', 0, null, undefined, '8888', 'x', '[2002]']) assert.equal(await s.markRead(id, 5), false);
    assert.equal(hits(log).length, 1, '认不出是谁就不发，免得把全部都清了');
    for (const reply of [{ code: 200, data: false }, { code: 200, data: { success: false } }, { code: 500 }]) { const t = load({ ...me, [READ]: reply }); await assert.rejects(t.s.markRead('2002', 5)); assert.equal(hits(t.log).length, 1); }
    await assert.rejects(load({}, '').s.markRead('2002', 5), /请先登录/);
  },
  async 私信_对话() {
    const link = 'https://st.music.163.com/listen-together/share/?songId=1&roomId=R1_abc&inviterId=2002', want = 'https://st.music.163.com/listen-together/share/?songId=&roomId=R1_abc&inviterId=2002';
    const m = (id, from, msg) => ({ id, fromUser: from, toUser: from === you ? myself : you, time: 1000 + id, msg: typeof msg === 'string' ? msg : JSON.stringify(msg) });
    const { s, log } = load({ ...me, '/msg/private/history': { code: 200, more: false, msgs: [
      m(12, you, { type: 6, msg: '房间 roomId=abc 是什么' }), m(11, you, { type: 2, msg: '', album: { id: 34209, name: '海阔天空', picUrl: 'http://p1.music.126.net/a.jpg' } }), m(10, you, { type: 16, msg: '', picInfo: { url: 'x' } }), m(9, you, { type: 99 }), m(8, you, '不是 JSON'),
      m(7, you, { type: 6, msg: '一起听 https://163cn.tv/AbC12 点开' }), m(6, you, { type: 6, msg: '看看 https://163cn.tv/AbC12' }),
      m(5, you, { type: 23, msg: '', generalMsg: { title: '邀请你一起听歌', subTitle: '点开进房', nativeUrl: 'orpheus://rnpage?x=' + encodeURIComponent(encodeURIComponent('roomId=R1_abc&inviterId=2002')) } }),
      m(4, you, { type: 7, msg: '', promotionUrl: { title: '一起听', text: '来听歌', url: link } }), m(3, myself, { type: 6, msg: '来和我一起听歌，点开就能进房：' + link }),
      m(2, you, { type: 4, msg: '听这个', playlist: { id: 9, name: '我的歌单', coverImgUrl: 'http://p1.music.126.net/c.jpg', trackCount: 3, creator: { nickname: '乙' } } }), m(1, you, { type: 1, msg: '', song }),
    ] } });
    const r = plain(await s.messages('2002', 5000, 20)), by = Object.fromEntries(r.items.map((x) => [x.id, x]));
    const q = log.find((l) => l.path === '/msg/private/history').data; assert.deepEqual([q.userId, q.time, q.limit], ['2002', 5000, 20]);
    assert.equal(by[1].song.title, '海阔天空'); assert.equal(by[1].mine, false); assert.equal(by[1].time, 1001); assert.equal(by[1].text, '');
    assert.equal(by[2].playlist.name, '我的歌单'); assert.equal(by[2].text, '听这个'); assert.equal(by[11].album.id, '34209');
    assert.equal(by[3].mine, true);
    for (const i of [3, 4, 5]) assert.deepEqual([by[i].open.plugin, by[i].open.action, by[i].open.value], ['listen_together', 'join', want], '第 ' + i + ' 条要认出邀请');
    assert.equal(by[7].open.value, 'https://163cn.tv/AbC12'); assert.equal(by[6].open, undefined, '没写一起听的短链接不当邀请'); assert.equal(by[12].open, undefined);
    assert.equal(by[8].text, '不是 JSON'); assert.match(by[9].text, /网易云 App/); assert.equal(by[10].text, '[图片]');
    assert.ok(!log.some((l) => /163cn|st\.music/.test(l.path)), '不会自己去打开消息里的链接');
  },
  async 私信_图片视频表情() {
    const m = (id, msg) => ({ id, fromUser: you, toUser: myself, time: 1000 + id, msg: JSON.stringify(msg) });
    const pic = 'https://p1.music.126.net/x/1.jpg';
    const { s } = load({ ...me, '/msg/private/history': { code: 200, more: false, msgs: [
      m(1, { type: 16, msg: '[图片]', picInfo: { picUrl: 'http://p1.music.126.net/x/1.jpg', width: 900, height: 1200 } }), m(2, { type: 16, picInfo: JSON.stringify({ picId: '109951163626295026', format: 'gif' }) }),
      m(3, { type: 16, imageInfo: [{ url: 'https://evil.test/a.jpg' }] }), m(4, { type: 20, stickerInfo: { url: pic, w: 240, h: 240 } }),
      m(5, { type: 9, video: { vid: 'ABC', title: '海边', coverUrl: pic, durationms: 83000, width: 1280, height: 720 } }), m(6, { type: 21, mlog: { resource: { mlogId: 'a1x', content: { }, title: '片段' } } }),
      m(7, { type: 6, msg: '哈哈[多多笑哭][大笑][没有这个][constructor]' }), m(8, { type: 5, mv: { id: 13, name: '现场', artistName: '丙', imgurl: 'http://p1.music.126.net/m.jpg' } }),
      m(9, { type: 3, artist: { id: 11, name: '丙', picUrl: 'http://p1.music.126.net/r.jpg' } }), m(10, { type: 8, djRadio: { id: 12, name: '夜谈', picUrl: 'http://p1.music.126.net/d.jpg' } }),
      m(11, { type: 8, program: { id: 1, name: '第一期', coverUrl: 'http://p1.music.126.net/p.jpg', dj: { nickname: '丁' }, mainSong: song } }), m(12, { type: 99, weird: { secret: '不能出现的内容', link: 'https://x.test/abc' } }),
    ] } });
    const by = Object.fromEntries(plain(await s.messages('2002', 0, 30)).items.map((x) => [x.id, x]));
    assert.deepEqual(by[1].image, { url: pic, w: 900, h: 1200, gif: false }); assert.equal(by[1].text, '');
    assert.match(by[2].image.url, /^https:\/\/p1\.music\.126\.net\/[\w-]+==\/109951163626295026\.gif$/); assert.equal(by[2].image.gif, true);
    assert.equal(by[3].image, undefined, '别的域名的图不要'); assert.equal(by[3].text, '[图片]'); assert.equal(by[4].sticker.w, 240);
    assert.deepEqual(by[5].video, { id: 'video:ABC', name: '海边', cover: pic, ms: 83000, w: 1280, h: 720 }); assert.equal(by[6].video.id, 'mlog:a1x');
    assert.deepEqual(Object.keys(by[7].emojis), ['[多多笑哭]', '[大笑]']); assert.equal(by[7].emojis['[大笑]'], 'https://s1.music.126.net/style/web2/emoji/emoji_86@2x.png');
    assert.match(by[7].emojis['[多多笑哭]'], /\/109951163626295026\.jpg$/); assert.equal(by[7].debug, undefined, '普通文字不带排查信息');
    assert.equal(by[8].mv.artist, '丙'); assert.equal(by[9].artist.id, '11'); assert.equal(by[10].radio.name, '夜谈'); assert.deepEqual([by[11].song.title, by[11].song.artist], ['第一期', '丁']);
    assert.equal(by[12].debug, 'type=99 {type:number,weird:{secret:string,link:url}}', '只有类型和字段名');
    assert.ok(!JSON.stringify(by[12]).includes('不能出现') && !JSON.stringify(by[12]).includes('x.test'));
  },
  async 私信_官方通知() {
    const m = (id, msg) => ({ id, fromUser: you, toUser: myself, time: 1000 + id, msg: JSON.stringify(msg) });
    const { s, log } = load({ ...me, '/msg/private/history': { code: 200, more: false, msgs: [
      m(1, { type: 12, msg: '看看今年的报告', promotionUrl: { title: '年度报告', url: 'http://music.163.com/m/report?y=1', coverUrl: 'http://p1.music.126.net/n.jpg' } }),
      m(2, { type: 12, msg: '去看看', promotionUrl: { title: '一起存歌', text: 'by 丙', url: 'orpheus://playlist/9988', coverUrl: 'http://p1.music.126.net/n.jpg' } }),
      m(3, { type: 23, generalMsg: { title: '领礼物', subTitle: '今天截止', cover: 'https://evil.test/a.jpg', webUrl: 'https://evil.test/x', noticeMsg: '给你留了礼物' } }),
      m(4, { type: 12, msg: '老地址', promotionUrl: { title: '歌单', url: 'https://y.music.163.com/m/playlist?id=77&userid=1' } }),
    ] } });
    const by = Object.fromEntries(plain(await s.messages('2002', 0, 30)).items.map((x) => [x.id, x]));
    assert.deepEqual(by[1].link, { title: '年度报告', sub: '', cover: 'https://p1.music.126.net/n.jpg', url: 'https://music.163.com/m/report?y=1' }); assert.equal(by[1].text, '看看今年的报告');
    assert.deepEqual([by[2].playlist.id, by[2].playlist.creator, by[2].link], ['9988', '丙', undefined]); assert.equal(by[4].playlist.id, '77');
    assert.deepEqual([by[3].link.url, by[3].link.cover, by[3].link.sub, by[3].text], ['', '', '今天截止', '给你留了礼物'], '不是网易的地址不给');
    assert.ok(log.every((l) => l.path.startsWith('/')), '不会自己去打开链接');
  },
  async 私信_官方邀请卡片() {
    const m = (id, msg) => ({ id, fromUser: you, toUser: myself, time: 1000 + id, msg: JSON.stringify(msg) });
    const wrap = (u) => 'orpheus://open?url1=' + encodeURIComponent(u) + '&url2=' + encodeURIComponent('https://st.music.163.com/app-upgrade/index/index.html?type=listenTogether');
    const say = '我的耳机分你一半，和我一起听歌吧~', gen = (nativeUrl, o) => ({ title: '加入一起听', inboxBriefContent: say, cover: 'http://p1.music.126.net/u.jpg', nativeUrl, webUrl: 'https://st.music.163.com/app-upgrade/index/index.html?type=listenTogether', ...o });
    const { s } = load({ ...me, '/msg/private/history': { code: 200, more: false, msgs: [
      m(1, { type: 23, msg: say, bizChannel: 'listen_together_private', generalMsg: gen(wrap('orpheus://nm/play/listenTogether?roomId=room_42&inviterId=2002&showWindow=1')) }),
      m(2, { type: 23, msg: say, generalMsg: gen('orpheus://nm/play/other') }),
      m(3, { type: 23, msg: '来玩', generalMsg: gen(wrap('orpheus://nm/multiListenTogether/join?roomId=room_43&inviterId=2002'), { title: '加入多人一起听' }) }),
      m(4, { type: 23, msg: '新专辑', generalMsg: { title: '灯塔', subTitle: '丙', webUrl: 'https://music.163.com/', nativeUrl: wrap('orpheus://nm/album/detail?id=5') } }),
      m(5, { type: 16, msg: '当前版本无法显示该信息，请在应用市场下载最新版app', picInfo: { picUrl: 'http://p1.music.126.net/e.jpg', origUrl: 'http://p1.music.126.net/o.jpg', width: 240, height: 240, format: 'jpg', emojiGroupId: 4001 } }),
      m(6, { type: 10, comment: { content: '这首真好' } }),
    ] } });
    const by = Object.fromEntries(plain(await s.messages('2002', 0, 30)).items.map((x) => [x.id, x]));
    assert.deepEqual(by[1].open, { plugin: 'listen_together', action: 'join', name: '一起听', title: '加入一起听', button: '进房', value: 'https://st.music.163.com/listen-together/share/?songId=&roomId=room_42&inviterId=2002', cover: 'https://p1.music.126.net/u.jpg' });
    assert.equal(by[1].text, say); assert.equal(by[1].debug, undefined);
    for (const i of [2, 3]) { assert.equal(by[i].open.value, '', '认不出房间就没有进房'); assert.ok(by[i].debug); }
    assert.equal(by[3].open.title, '加入多人一起听'); assert.deepEqual([by[4].album.id, by[4].album.artist], ['5', '丙']);
    assert.deepEqual([by[5].sticker.url, by[5].image, by[5].text], ['https://p1.music.126.net/o.jpg', undefined, '']); assert.equal(by[6].text, '[评论] 这首真好');
  },
  async 私信_另一种卡片格式() {
    const m = (id, msg) => ({ id, fromUser: you, toUser: myself, time: 1000 + id, msg: JSON.stringify(msg) });
    const res = (o) => ({ cover: 'http://p1.music.126.net/r.jpg', mainTitle: { title: '加入一起听', tag: '' }, subTitle: { title: '', tag: '' }, resId: '0', resType: 1030, text: { atBody: '', textBody: '一起听歌吧' }, uiconfig: {}, ...o });
    const { s } = load({ ...me, '/msg/private/history': { code: 200, more: false, msgs: [
      m(1, res({ nativeUrl: 'orpheus://nm/play/listenTogether?roomId=room_42&inviterId=2002' })), m(2, { type: 47, content: JSON.stringify(res({ nativeUrl: 'orpheus://open?url1=' + encodeURIComponent('orpheus://nm/play/listenTogether?roomId=room_42&inviterId=2002') })) }),
      m(3, { type: 2, resCard: res({ mainTitle: { title: '加入多人一起听' }, nativeUrl: 'orpheus://nm/multiListenTogether/joinRoom?roomId=room_43&inviterId=2002' }) }),
      m(4, { type: 2, resCard: res({ resType: 0, mainTitle: { title: '开车听' }, subTitle: { title: 'by 丙' }, nativeUrl: 'orpheus://playlist/77' }) }),
    ] } });
    const by = Object.fromEntries(plain(await s.messages('2002', 0, 30)).items.map((x) => [x.id, x]));
    for (const i of [1, 2]) assert.deepEqual([by[i].open.value, by[i].open.title, by[i].open.cover, by[i].text], ['https://st.music.163.com/listen-together/share/?songId=&roomId=room_42&inviterId=2002', '加入一起听', 'https://p1.music.126.net/r.jpg', '一起听歌吧'], '第 ' + i + ' 条');
    assert.deepEqual([by[3].open.title, by[3].open.value], ['加入多人一起听', ''], '多人房间是另一套，不给进房'); assert.deepEqual([by[4].playlist.id, by[4].playlist.name, by[4].playlist.creator], ['77', '开车听', '丙']);
  },
  async 私信_发邀请卡片() {
    const P = '/listen/together/invite/message/send', sent = (l) => l.filter((x) => x.path === P);
    const { s, log } = load({ ...me, [P]: { code: 200, data: { result: true } } });
    await s.sendCard('2002', { type: 'together', roomId: 'room_42' });
    assert.equal(sent(log).length, 1); assert.equal(sent(log)[0].channel, 'eapi'); assert.deepEqual([sent(log)[0].data.roomId, sent(log)[0].data.acceptorId], ['room_42', '2002']);
    for (const a of [['2002', { type: 'x', roomId: 'room_42' }], ['2002', { type: 'together', roomId: 'a b' }], ['2002', null], ['1001', { type: 'together', roomId: 'room_42' }], ['2002,3', { type: 'together', roomId: 'room_42' }]]) await assert.rejects(s.sendCard(...a));
    assert.equal(sent(log).length, 1); assert.equal(sent(log)[0].data.ltType, undefined, '不知道房间类型就不带');
    await s.sendCard('2002', { type: 'together', roomId: 'room_42', ltType: 1 }); assert.equal(sent(log)[1].data.ltType, '1', '官方客户端是字符串');
    for (const [reply, why] of [[{ code: -462 }, /风控/], [{ code: 400, message: '房间不存在' }, /房间不存在（400）/], [{ code: 200, data: { result: false } }, /没有发出/], [{ code: 200, data: {} }, /没说发没发成/]]) {
      const t = load({ ...me, [P]: reply }); await assert.rejects(t.s.sendCard('2002', { type: 'together', roomId: 'room_42' }), why);
      assert.deepEqual([sent(t.log).length, t.log.filter((l) => l.path === '/msg/private/send').length], [1, 0], '出错只试一次，也不改发别的');
    }
  },
  async 私信_分享歌和歌单() {
    const sent = (l) => l.filter((x) => x.path === '/msg/private/send');
    const { s, log } = load({ ...me, '/msg/private/send': { code: 200 } });
    await s.shareMessage('2002', 'song', '123', ' 听听 '); await s.shareMessage('2002', 'playlist', '9', '');
    assert.deepEqual(sent(log).map((l) => [l.data.type, l.data.id, l.data.msg, l.data.userIds]), [['song', '123', '听听', '[2002]'], ['playlist', '9', '', '[2002]']]);
    for (const a of [['2002', 'album', '1'], ['2002', 'song', 'abc'], ['1001', 'song', '1'], ['2002,3', 'song', '1']]) await assert.rejects(s.shareMessage(...a));
    assert.equal(sent(log).length, 2);
    const t = load({ ...me, '/msg/private/send': { code: -462 } }); await assert.rejects(t.s.shareMessage('2002', 'song', '1'), /风控/); assert.equal(sent(t.log).length, 1, '出错也只发一次');
  },
  async 私信_发图片() {
    const sent = (l) => l.filter((x) => x.path === '/msg/private/send'), S = '/msg/private/send';
    const alloc = { '/nos/token/alloc': { code: 200, result: { objectKey: 'key/1', token: 'tk', docId: '109951170000000001' } }, 'nosup-hz1.127.net/yyimgs/key/1': { code: 200 } };
    const { s, log } = load({ ...me, ...alloc, [S]: { code: 200, sendblacklist: [] } });
    const up = plain(await s.uploadImage({ base64: 'AAAA', w: 900, h: 1200 }));
    assert.deepEqual(up, { doc: '109951170000000001', w: 900, h: 1200 }); assert.equal(sent(log).length, 0, '上传时什么都没发');
    await s.sendImage('2002', up);
    assert.equal(sent(log).length, 1); assert.equal(sent(log)[0].channel, 'eapi'); assert.deepEqual([sent(log)[0].data.type, sent(log)[0].data.userIds], ['pic', '[2002]']);
    assert.deepEqual(JSON.parse(sent(log)[0].data.picinfo), { picIdStr: '109951170000000001', width: 900, height: 1200, format: 'jpg', type: 0 });
    for (const a of [['1001', up], ['2002,3', up], ['2002', null], ['2002', { doc: 'x', w: 1, h: 1 }]]) await assert.rejects(s.sendImage(...a));
    for (const a of [null, { base64: '', w: 1, h: 1 }, { base64: 'AAAA', w: 0, h: 1 }]) await assert.rejects(s.uploadImage(a), /读不了/);
    assert.equal(sent(log).length, 1);
    for (const r of [{ code: 200, result: {} }, { code: 200, result: { objectKey: 'k', token: 't' } }]) {
      const t = load({ ...me, '/nos/token/alloc': r, [S]: { code: 200 } }); await assert.rejects(t.s.uploadImage({ base64: 'AAAA', w: 1, h: 1 })); assert.equal(sent(t.log).length, 0);
    }
    const t2 = load({ ...me, ...alloc, 'nosup-hz1.127.net/yyimgs/key/1': { __status: 403 }, [S]: { code: 200 } });
    await assert.rejects(t2.s.uploadImage({ base64: 'AAAA', w: 1, h: 1 }), /403/); assert.deepEqual([t2.log.filter((x) => x.path.startsWith('nosup')).length, sent(t2.log).length], [1, 0], '上传也只试一次');
    for (const [reply, why] of [[{ code: -462 }, /风控/], [{ code: 200, sendblacklist: [2002] }, /不接收/], [{ code: 400, message: '图片不合规' }, /图片不合规（400）/]]) {
      const t = load({ ...me, [S]: reply }); await assert.rejects(t.s.sendImage('2002', up), why); assert.equal(sent(t.log).length, 1, '出错也只发一次');
    }
  },
  async 私信_视频地址() {
    const { s } = load({ ...me, '/cloudvideo/playurl': { code: 200, urls: [{ url: 'http://vodkgeyttp8.vod.126.net/a.mp4' }] }, '/mlog/video/convert/id': { code: 200, data: { vid: 'V9' } } });
    assert.equal(await s.messageVideo('video:ABC'), 'https://vodkgeyttp8.vod.126.net/a.mp4'); assert.equal(await s.messageVideo('mlog:a1x'), 'https://vodkgeyttp8.vod.126.net/a.mp4');
    assert.equal(await s.messageVideo('https://evil.test/a.mp4'), null); assert.equal(await load({ ...me, '/cloudvideo/playurl': { code: 200, urls: [] } }).s.messageVideo('video:ABC'), null);
  },
  async 私信_发送() {
    const { s, log } = load({ ...me, '/msg/private/send': { code: 200, newMsgs: [], sendblacklist: [] } });
    await s.sendMessage('2002', ' 你好 ');
    const sent = log.filter((l) => l.path === '/msg/private/send');
    assert.equal(sent.length, 1); assert.equal(sent[0].channel, 'eapi'); assert.deepEqual([sent[0].data.type, sent[0].data.msg, sent[0].data.userIds], ['text', '你好', '[2002]']);
    await assert.rejects(s.sendMessage('1001', 'x'), /自己/); await assert.rejects(s.sendMessage('2002,3003', 'x'), /收信人/); await assert.rejects(s.sendMessage('2002', '  '), /写点什么/);
    assert.equal(log.filter((l) => l.path === '/msg/private/send').length, 1);
    for (const [reply, why] of [[{ code: -462 }, /风控/], [{ code: 301 }, /登录/], [{ code: 500, message: '发送太频繁' }, /发送太频繁（500）/], [{ __status: 502 }, /502/], [{ code: 200, sendblacklist: [2002] }, /不接收/]]) {
      const t = load({ ...me, '/msg/private/send': reply }); await assert.rejects(t.s.sendMessage('2002', 'x'), why);
      assert.equal(t.log.filter((l) => l.path === '/msg/private/send').length, 1, '出错也只发一次');
    }
  },
  async 私信_最近联系() {
    for (const body of [{ data: { follow: [you, myself] } }, { data: [you] }, { follow: [{ user: you }] }]) {
      assert.deepEqual(plain(await load({ ...me, '/msg/recentcontact/get': { code: 200, ...body } }).s.messageContacts()), [{ uid: '2002', name: '乙', avatar: 'https://p1.music.126.net/y.jpg' }]);
    }
    assert.deepEqual(plain(await load({ ...me, '/msg/recentcontact/get': { code: 200 } }).s.messageContacts()), []);
  },
};
// Beta 停更了，后来加的只在正式版里
const ONLY_NEW = ['私信_图片视频表情', '私信_官方通知', '私信_官方邀请卡片', '私信_另一种卡片格式', '私信_发邀请卡片', '私信_分享歌和歌单', '私信_视频地址', '私信_发图片', '私信_官方号收进文件夹', '私信_看过了告诉网易云'];
for (plugin of ['netease.js', 'netease_beta.js']) for (const [name, fn] of Object.entries(tests)) { if (plugin !== 'netease.js' && ONLY_NEW.includes(name)) continue; await fn(); console.log('ok', plugin, name); }
