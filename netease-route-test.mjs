#!/usr/bin/env node
// 网易云两条接口（客户端 / 网页）的测试：每个功能在两条上各跑一遍、自动切换、歇多久、改数据不重发、会员播放账号、从 Beta 搬过来。
// 假服务和假时钟，不联网。样本是按已知返回格式写的，不是真账号录的：说明不了网易云现在一定这样返回。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const run = (make, alg, key, iv, buf) => { const c = make(alg, key, iv); return Buffer.concat([c.update(buf), c.final()]); };
const enc = (alg, key, iv, buf) => run(crypto.createCipheriv, alg, key, iv, buf), dec = (alg, key, iv, buf) => run(crypto.createDecipheriv, alg, key, iv, buf);
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const plain = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function open(o) {
  const u = new URL(o.url);
  if (u.pathname.startsWith('/weapi/')) {
    const inner = dec('aes-128-cbc', 'nK7qPz3Wm9XvL2tR', '0102030405060708', Buffer.from(o.form.params, 'base64')).toString();
    return { ch: 'weapi', host: u.host, path: u.pathname.slice(7), data: JSON.parse(dec('aes-128-cbc', '0CoJUm6Qyw8W8jud', '0102030405060708', Buffer.from(inner, 'base64')).toString()) };
  }
  if (u.pathname.startsWith('/eapi/')) {
    const [path, text, digest] = dec('aes-128-ecb', 'e82ckenh8dichen8', null, Buffer.from(o.form.params, 'hex')).toString().split('-36cd479b6b5-');
    assert.equal(path, u.pathname.replace('/eapi/', '/api/')); assert.equal(digest, md5('nobody' + path + 'use' + text + 'md5forencrypt'));
    const data = JSON.parse(text); data.header = JSON.parse(data.header);
    return { ch: 'eapi', host: u.host, path: u.pathname.slice(6), data };
  }
  return { ch: '', host: u.host, path: u.host + u.pathname, data: null };
}

const read = (f) => fs.readFileSync(new URL('./' + f, import.meta.url), 'utf8'), SRC = read('netease.js'), BETA = read('netease_beta.js');
const NET = { fail: '网络错误：Unable to resolve host' };
/** replies：{ 路径: 返回 或 (请求) => 返回 }；down：没连上的接口；返回 NET 表示这次没连上 */
function load(replies = {}, { store = {}, slot = true, ecb = true, auth = {}, src = SRC, extra = {} } = {}) {
  let now = Date.UTC(2026, 11, 27, 3, 0, 0);
  class FakeDate extends Date { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } }
  const kv = { cookie: 'MUSIC_U=u1; __csrf=c1', ...store }, log = [], sent = [], down = new Set();
  const nk = {
    register(s) { nk.source = s; }, log(...a) { sent.push(a.join(' ')); }, md5,
    aes(o) { if (o.mode === 'ecb') { if (!ecb) throw new Error('不支持 ecb'); return enc('aes-128-ecb', o.key, null, Buffer.from(o.data)).toString('base64'); } return enc('aes-128-cbc', o.key, o.iv, Buffer.from(o.data)).toString('base64'); },
    store: { get: (k) => (k in kv && kv[k] != null ? plain(kv[k]) : null), set: (k, v) => { if (v == null) delete kv[k]; else kv[k] = plain(v); } },
    host: { has: (n) => slot || !/^(auth|source)\./.test(n), level: () => 1 }, ui: { copy(t) { nk.copied = t; }, refresh() { nk.redraws = (nk.redraws || 0) + 1; } },
    auth: { status: async () => ({ state: 'empty' }), open: (o) => ({ auth: { op: 'open', ...o } }), remove: (s) => ({ auth: { op: 'remove', slot: s } }), ...auth }, ...extra,
    async http(o) {
      const r = open(o); log.push({ ...r, req: o });
      if (down.has(r.ch)) throw new Error(NET.fail);
      const hit = replies[r.path], body = typeof hit === 'function' ? await hit(r) : hit;
      if (body === undefined) throw new Error('测试没准备这个接口：' + r.path);
      if (body === NET) throw new Error(NET.fail);
      const { __status: status = 200, __cookie: ck = [], __text: text, ...rest } = body;
      return { status, headers: { 'set-cookie': ck }, header: () => null, json: () => (text === undefined ? rest : JSON.parse(text)) };
    },
  };
  vm.runInNewContext(src, { nk, console, setTimeout, clearTimeout, Date: FakeDate });
  return { s: nk.source, log, kv, down, sent, nk, wait: (min) => { now += min * 60000; }, chs: () => log.splice(0).map((l) => l.ch) };
}
const risk = { code: -460 };

const song = { id: 5, name: '歌', ar: [{ id: 6, name: '人' }], al: { id: 7, name: '专', picUrl: 'http://p1.music.126.net/a.jpg' }, dt: 1000, fee: 0 };
const user = { userId: 1001, nickname: '甲', avatarUrl: 'http://p1.music.126.net/w.jpg', birthday: 0, gender: 1 }, list = { id: 9, name: '单', trackCount: 1, coverImgUrl: 'http://p1.music.126.net/c.jpg', trackIds: [{ id: 5 }], creator: user };
const ok = (o) => ({ code: 200, ...o }), cmt = { commentId: 1, user, content: '好', time: 9, likedCount: 1 };
/** 两条接口共用的假网易云：路径 → 返回（客户端和网页后面是同一批数据） */
const SERVER = {
  'cloudsearch/pc': ({ data }) => ok({ result: { songs: [song], albums: [{ id: 7, name: '专' }], artists: [{ id: 6, name: '人' }], playlists: [list], userprofiles: [user] }[data.type] || { songs: [song], albums: [{ id: 7, name: '专' }], artists: [{ id: 6, name: '人' }], playlists: [list], userprofiles: [user] } }),
  'search/suggest/keyword': ok({ result: { allMatch: [{ keyword: '歌' }] } }), 'search/suggest/keyword/get': ok({ result: { allMatch: [{ keyword: '歌' }] } }), 'hotsearchlist/get': ok({ data: [{ searchWord: '热' }] }), 'v3/song/detail': ok({ songs: [song] }),
  'song/enhance/player/url/v1': ({ data }) => ok({ data: [{ id: 5, url: 'http://m1.music.126.net/x.flac', type: 'FLAC', br: 999000, level: data.level, fee: 0 }] }),
  'song/lyric': ok({ lrc: { lyric: '[00:01]词' }, yrc: { lyric: '[1,2](1,2,0)词' } }), 'song/lyric/v1': ok({ lrc: { lyric: '[00:01]词' }, yrc: { lyric: '[1,2](1,2,0)词' } }),
  'v6/playlist/detail': ok({ playlist: { ...list, subscribed: true, description: '介绍' } }), 'playlist/v4/detail': ok({ playlist: { ...list, subscribed: true, description: '介绍' } }),
  'v1/album/7': ok({ album: { id: 7, name: '专', picUrl: 'http://p1.music.126.net/a.jpg' }, songs: [song] }), 'v1/artist/6': ok({ artist: { id: 6, name: '人' }, hotSongs: [song] }), 'artist/albums/6': ok({ hotAlbums: [{ id: 7, name: '专' }], more: false }),
  'v1/user/detail/1001': ok({ profile: user, level: 9 }), 'user/getfollows/1001': ok({ follow: [user], more: true }), 'user/getfolloweds': ok({ followeds: [user] }), 'user/getfolloweds/1001': ok({ followeds: [user] }), 'user/playlist': ok({ playlist: [list] }),
  'v3/discovery/recommend/songs': ok({ data: { dailySongs: [song] } }), 'v1/radio/get': ok({ data: [song] }), toplist: ok({ list: [list] }), 'toplist/detail/v2': ok({ list: [list] }), 'personalized/playlist': ok({ result: [list] }),
  'playlist/catalogue': ok({ sub: [{ name: '华语', hot: true }] }), 'playlist/list': ok({ playlists: [list], more: true }), 'album/new': ok({ albums: [{ id: 7, name: '专' }] }), 'v1/discovery/new/songs': ok({ data: [song] }),
  'discovery/recommend/songs/history/recent': ok({ data: { dates: ['2026-12-26'] } }), 'discovery/recommend/songs/history/detail': ok({ data: { songs: [song] } }),
  'homepage/daily/song/config/get': ok({ data: { categorys: [{ categoryId: 1, categoryName: '曲风', tagVOList: [{ tagId: 2, tagName: '流行' }] }] } }), 'homepage/category/daily/song/list': ok({ data: { dailySongs: [song] } }), 'homepage/daily/song/tag/save': ok({ data: {} }),
  'playmode/intelligence/list': ok({ data: [{ songInfo: song, recommended: true }] }), 'v1/discovery/simiSong': ok({ songs: [song] }), 'discovery/simiArtist': ok({ artists: [{ id: 6, name: '人' }] }), 'discovery/simiPlaylist': ok({ playlists: [list] }),
  'song/play/about/block/page': ok({ data: { blocks: [{ code: 'SONG_PLAY_ABOUT_SONG_BASIC', creatives: [{ uiElement: { mainTitle: { title: '曲风' }, textLinks: [{ text: '流行' }] } }] }] } }),
  'v2/resource/comments': ok({ data: { comments: [cmt], totalCount: 3 } }), 'resource/comment/floor/get': ok({ data: { comments: [cmt], hasMore: false } }), 'v2/resource/comment/floor/get': ok({ data: { comments: [cmt], hasMore: false } }),
  'v1/comment/like': ok(), 'resource/comments/add': ok(), 'resource/comments/reply': ok(), 'w/nuser/account/get': ok({ profile: user, account: { vipType: 11 } }), 'user/profile/update': ok(), 'user/avatar/upload/v1': ok(),
  'nos/token/alloc': ok({ result: { objectKey: 'k', token: 't', docId: 'd1', resourceId: 'r1' } }), 'nosup-hz1.127.net/yyimgs/k': ok(), 'music-vip-membership/client/vip/info': ok({ data: { redVipLevel: 7, associator: { expireTime: 4e12 } } }),
  'radio/like': ok(), 'radio/trash/add': ok(), 'playlist/create': ok({ id: 9 }), 'playlist/remove': ok(), 'playlist/manipulate/tracks': ok(), 'playlist/update/name': ok(), 'playlist/desc/update': ok(), 'playlist/cover/update': ok(),
  'playlist/subscribe': ok(), 'artist/sub': ok(), 'user/follow/1001': ok(), 'album/sub': ok(), 'album/sublist': ok({ data: [{ id: 7, name: '专' }] }), 'artist/sublist': ok({ data: [{ id: 6, name: '人' }] }),
  'v1/play/record': ok({ weekData: [{ song, playCount: 3 }], allData: [{ song, playCount: 9 }] }), 'point/dailyTask': ok({ point: 3 }), 'feedback/weblog': ok(), 'v1/cloud/get': ok({ data: [{ simpleSong: song }], hasMore: false }), 'play-record/song/list': ok({ data: { list: [{ data: song, playTime: 1 }] } }),
  'artist/mvs': ok({ mvs: [{ id: 8, name: 'MV' }] }), 'personalized/mv': ok({ result: [{ id: 8, name: 'MV' }] }), 'mv/toplist': ok({ data: [{ id: 8, name: 'MV' }] }), 'song/enhance/play/mv/url': ok({ data: { url: 'http://v/x.mp4' } }),
  'djradio/hot/v1': ok({ djRadios: [{ id: 3, name: '台' }] }), 'dj/program/byradio': ok({ programs: [{ name: '期', mainSong: song }] }), 'v1/dj/program/byradio': ok({ programs: [{ name: '期', mainSong: song }] }), 'msg/private/users': ok({ msgs: [] }), 'msg/private/history': ok({ msgs: [] }), 'msg/recentcontact/get': ok({ data: { follow: [] } }),
  'cloudvideo/playurl': ok({ urls: [{ url: 'http://v.126.net/x.mp4' }] }),
  'search/default/keyword/get/v2': ok({ data: { showKeyword: '默认词', realkeyword: '真词' } }),
  'search/defaultkeyword/get': ok({ data: { showKeyword: '旧词', realkeyword: '旧真词' } }),
  'song/enhance/privilege': ok({ data: [{ id: 5, fee: 0, st: 0, maxbr: 999000, playMaxLevel: 'lossless', downloadMaxLevel: 'hires' }] }),
  'search/resource/lyric': ok({ data: { resources: [song] } }),
  'search/voicelist/get': ok({ data: { resources: [{ baseInfo: { id: 77, name: '播客', coverUrl: 'http://p/c.jpg', description: '简介', programCount: 12 } }] } }),
  'playlist/shared/contributors/get': ok({ data: { contributors: [user] } }),
  'playlist/shared/invite': ok({ data: {} }),
  'playlist/shared/quit': ok({ data: {} }),
  'podcast/playback/speed/get': ok({ data: { speed: 1.5 } }),
  'podcast/playback/speed/set': ok({ data: {} }),
  'playlist/highquality/tags': ok({ tags: [{ name: '华语' }] }),
  'playlist/highquality/list': ok({ playlists: [{ id: 9, name: '精品' }], more: false, lasttime: 123 }),
  'mv/all': ok({ data: [{ id: 8, name: 'MV' }], hasMore: false }),
  'mv/first/allarea': ok({ data: [{ id: 8, name: 'MV' }] }),
  'mv/exclusive/rcmd': ok({ data: [{ id: 8, name: 'MV' }], more: false }),
  'comment/recenthotcomment/get': ok({ data: { comments: [cmt] } }),
  'resource/comments/musiciansaid/get': ok({ data: { comments: [cmt] } }),
  'play-record/album/list': ok({ data: { list: [{ data: { id: 7, name: '专' } }] } }),
  'play-record/playlist/list': ok({ data: { list: [{ data: { id: 9, name: '单' } }] } }),
  'play-record/djradio/list': ok({ data: { list: [{ data: { id: 3, name: '台' } }] } }),
  'djradio/v4/get': ok({ data: { id: 3, name: '台', programCount: 5, subed: true } }),
  'dj/program/detail': ok({ program: { name: '期', mainSong: song } }),
  'dj/voice/collect': ok({ data: {} }),
  'listen/together/common/liked/song/report': ok({ data: { count: 2 } }),
  'listen/together/relation/statistics/get/v2': ok({ data: { listenDuration: 3600, songCount: 15 } }),
  'listen/together/emoticon/get': ok({ data: { emoticons: [{ id: 1, name: '比心' }] } }),
};
/** 读数据的功能，自动时都先走客户端接口 */
const READS = {
  search: ['歌', 'track', 1], suggest: ['歌'], hotSearch: [], details: [['5']], track: ['5'], stream: ['5', 3], lyric: ['5'], playlist: ['9'], playlistSubscribed: ['9'], album: ['7'], artist: ['6'], artistAlbums: ['6', 0, 30], user: ['1001'],
  userFollows: ['1001', 0, 30], userFans: ['1001', 0, 30], userPlaylists: ['1001'], daily: [], fm: ['FAMILIAR'], toplists: [], recPlaylists: [], categories: [], square: ['全部', 0], newAlbums: ['ZH', 0], newSongs: [7], historyDates: [], dailyStyles: [], dailyStyleSongs: [],
  heartbeat: ['5', '9'], historySongs: ['2026-12-26'], simiSongs: ['5'], simiArtists: ['6'], songWiki: ['5'], simiPlaylists: ['5'], comments: ['5', true, 0, 0], commentFloor: ['5', 1, -1], account: [], profileInfo: [], vipInfo: [], myPlaylists: [], playlistInfo: ['9'],
  subAlbums: [], subArtists: [], playRecord: ['1001', true], cloud: [], recentPlays: [100], messageThreads: [0, 30], messages: ['2002', 0, 30], messageContacts: [], messageVideo: ['video:ABC'], artistMvs: ['6'], recMvs: [], topMvs: [], mvUrl: ['8'], hotRadios: [0], radioPrograms: ['3'],
  defaultSearchKeyword: [], songPrivileges: [['5']], searchLyric: ['词', 1], searchVoices: ['播客', 1], sharedPlaylistContributors: ['9'], podcastSpeed: [],
  highqualityTags: [], highqualityPlaylists: ['华语', 20, 0], mvAll: ['全部', '全部', '上升最快', 0, 20], mvFirst: ['', 20], mvExclusive: [0, 20],
  recentHotComments: ['5', 10], musicianComments: ['5', 10], recentAlbums: [20], recentPlaylists: [20], recentRadios: [20],
  radioDetail: ['3'], programDetail: ['11'], togetherCommonLiked: ['r1'], togetherStats: ['r1'], togetherEmoticons: [],
};
/** 改数据的功能：[参数, 自动时第一次走哪条] */
const WRITES = {
  updateProfile: [[{ name: '乙' }], 'eapi', 'user/profile/update'], avatarUpload: [['AAAA'], 'eapi', 'user/avatar/upload/v1'], editPlaylist: [['9', 'add', ['5']], 'eapi', 'playlist/manipulate/tracks'], reorderPlaylist: [['9', ['5']], 'eapi', 'playlist/manipulate/tracks'],
  updatePlaylist: [['9', { name: '新' }], 'eapi', 'playlist/update/name'], signin: [[], 'eapi', 'point/dailyTask'],
  like: [['5', true], 'weapi', 'radio/like'], createPlaylist: [['新', false], 'weapi', 'playlist/create'], deletePlaylist: [['9'], 'weapi', 'playlist/remove'], playlistCover: [['9', 'AAAA'], 'weapi', 'playlist/cover/update'], subscribePlaylist: [['9', true], 'weapi', 'playlist/subscribe'],
  followArtist: [['6', true], 'weapi', 'artist/sub'], followUser: [['1001', true], 'weapi', 'user/follow/1001'], subAlbum: [['7', true], 'weapi', 'album/sub'], commentLike: [['5', 1, true], 'weapi', 'v1/comment/like'], commentPost: [['5', '好'], 'weapi', 'resource/comments/add'],
  setDailyStyle: [['1', ['2']], 'weapi', 'homepage/daily/song/tag/save'], fmTrash: [['5'], 'weapi', 'radio/trash/add'], scrobble: [['5', 60], 'weapi', 'feedback/weblog'], scrobbleStart: [['5'], 'weapi', 'feedback/weblog'],
  sharedPlaylistInvite: [['9', ['2002']], 'eapi', 'playlist/shared/invite'], sharedPlaylistQuit: [['9'], 'eapi', 'playlist/shared/quit'], setPodcastSpeed: [[1.5], 'eapi', 'podcast/playback/speed/set'],
  collectVoice: [['11', true], 'eapi', 'dj/voice/collect'],
};

const tests = {
  async '每个读数据的功能：自动时只走客户端接口，指定网页接口时只走网页，两边结果一样'() {
    for (const [fn, args] of Object.entries(READS)) {
      const a = load(SERVER), b = load(SERVER, { store: { transport: 'weapi', playTransport: 'weapi' } }), c = load(SERVER);
      c.down.add('eapi');
      const ra = plain(await a.s[fn](...args)), rb = plain(await b.s[fn](...args)), rc = plain(await c.s[fn](...args));
      assert.deepEqual([...new Set(a.log.map((l) => l.ch))], ['eapi'], fn + ' 自动时');
      assert.deepEqual([...new Set(b.log.map((l) => l.ch))], ['weapi'], fn + ' 指定网页时');
      assert.ok(!(ra && ra.error), fn + ' ' + JSON.stringify(ra)); assert.deepEqual(ra, rb, fn); assert.deepEqual(ra, rc, fn + ' 客户端断了悄悄换');
    }
    const missing = Object.keys(load().s).filter((k) => typeof load().s[k] === 'function' && !(k in READS) && !(k in WRITES));
    assert.deepEqual(missing.sort(), ['cloudUpload', 'dynamicCover', 'exportCredentials', 'fmModes', 'importCredentials', 'loginCheck', 'loginModes', 'loginQr', 'logout', 'markRead', 'messageFolder', 'onAction', 'onPluginMessage', 'regions', 'render', 'resolvePlayback', 'sendCard', 'sendImage', 'sendMessage', 'sessionProfile', 'setCookie', 'shareMessage', 'songChorus', 'uploadImage', 'verifyCredentials'], '新加的功能要放进上面两张表里');
  },
  async '每个改数据的功能：只发一次，没成也不换接口重发，下一次点才走另一条'() {
    for (const [fn, [args, first, path]] of Object.entries(WRITES)) {
      const t = load(SERVER); await t.s[fn](...args);
      const hits = () => t.log.filter((l) => l.path === path).map((l) => l.ch);
      assert.deepEqual(hits(), [first], fn);
      for (const bad of [NET, { __status: 502 }, { __text: '<html>' }, risk, { code: 400, message: '参数错误' }]) {
        const w = load({ ...SERVER, [path]: bad }), n = () => w.log.filter((l) => l.path === path).map((l) => l.ch);
        if (fn === 'signin' && bad.code === 400) await w.s[fn](...args); else await assert.rejects(w.s[fn](...args), fn);
        assert.deepEqual(n(), [first], fn + ' 出错也只发一次');
        await w.s[fn](...args).catch(() => {});
        assert.deepEqual(n(), [first, first === 'eapi' ? 'weapi' : 'eapi'], fn + ' 再点一次走另一条');
      }
    }
  },
  async '改数据时正常的拒绝不算接口坏了'() {
    const t = load({ ...SERVER, 'playlist/manipulate/tracks': { code: 502 }, 'user/profile/update': { code: 505 } });
    await assert.rejects(t.s.editPlaylist('9', 'add', ['5']), /已经在歌单里/); await assert.rejects(t.s.updateProfile({ name: 'x' }), /已经有人用/);
    assert.equal(Object.keys(t.kv.route || {}).length, 0);
  },
  async '只有客户端才有的功能：指定网页接口时照样走客户端，不换'() {
    const only = { 'song/chorus': ok({ chorus: [] }), 'songplay/dynamic-cover': ok({ data: {} }), 'msg/private/send': ok(), 'communication/msg/unread/count/clean': ok({ data: { success: true } }), 'communication/aggregation/dialogue/list': ok({ data: { more: false, records: '[]' } }) };
    const t = load({ ...SERVER, ...only }, { store: { transport: 'weapi' } });
    await t.s.songChorus('5'); await t.s.dynamicCover('5'); await t.s.sendMessage('2002', '在吗'); await t.s.markRead('2002', 1); await t.s.messageFolder('8888');
    assert.deepEqual(t.log.filter((l) => l.path in only).map((l) => l.ch), ['eapi', 'eapi', 'eapi', 'eapi', 'eapi']);
    for (const bad of [NET, { __status: 502 }, risk]) { const w = load({ ...SERVER, 'msg/private/send': bad }); await assert.rejects(w.s.sendMessage('2002', 'x')); assert.equal(w.log.filter((l) => l.path === 'msg/private/send').length, 1); }
  },
  async '客户端断了：第一次两条各发一次，歇着的时候直接走网页，到点再回去'() {
    const t = load(SERVER); t.down.add('eapi');
    await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi', 'weapi']);
    await t.s.album('7'); await t.s.toplists(); assert.deepEqual(t.chs(), ['weapi', 'weapi'], '别的功能也不再去碰断了的');
    assert.match(JSON.stringify(await t.s.render()), /现在走网页接口，客户端接口刚才没连上/); await new Promise((r) => setTimeout(r, 5)); t.chs();
    t.wait(1.1); await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi', 'weapi']);
    t.wait(1.1); await t.s.album('7'); assert.deepEqual(t.chs(), ['weapi'], '第二次歇得更久');
    t.wait(1.1); t.down.clear(); await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi'], '好了就回到客户端');
    assert.ok(!/网页接口，/.test(JSON.stringify(await t.s.render()))); assert.equal(Object.keys(t.kv.route).length, 0);
  },
  async '一起发的请求一起失败，只算一次'() {
    const t = load(SERVER); t.down.add('eapi');
    await Promise.all(['album', 'toplists', 'recMvs', 'hotSearch'].map((f) => t.s[f](...READS[f])));
    assert.equal(t.kv.route.eapi.n, 1);
  },
  async '两条都没连上（比如没网）：报看得懂的错，不记谁坏了，网好了照旧先走客户端'() {
    const t = load(SERVER); t.down.add('eapi'); t.down.add('weapi');
    await assert.rejects(t.s.album('7'), /^Error: 网络错误：客户端接口和网页接口都没连上/);
    const st = await t.s.stream('5', 4); assert.match(st.error, /都没连上/); assert.equal(t.log.length, 4, '取流不会每档音质都试一遍');
    assert.equal(Object.keys(t.kv.route || {}).length, 0); t.down.clear(); t.chs();
    await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi']);
    await assert.rejects(load({ 'w/nuser/account/get': NET }).s.account(), /网络错误/, '断网不能当成没登录');
  },
  async '风控：换另一条，只有这个路径歇着；三个路径都被拦才整条歇；两条都拦就先不发'() {
    const only = (ch, good) => (r) => (r.ch === ch ? risk : good);
    const t = load({ ...SERVER, 'v1/album/7': only('eapi', SERVER['v1/album/7']), toplist: only('eapi', SERVER.toplist), 'toplist/detail/v2': only('eapi', SERVER['toplist/detail/v2']), 'personalized/mv': only('eapi', SERVER['personalized/mv']) });
    await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi', 'weapi']); await t.s.album('7'); assert.deepEqual(t.chs(), ['weapi']);
    await t.s.artist('6'); assert.deepEqual(t.chs(), ['eapi'], '别的功能照走客户端');
    await t.s.toplists(); await t.s.recMvs(); t.chs(); await t.s.artist('6'); assert.deepEqual(t.chs(), ['weapi']);
    const b = load({ ...SERVER, 'v1/album/7': risk });
    await assert.rejects(b.s.album('7'), /风控/); assert.equal(b.chs().length, 2);
    for (let i = 0; i < 5; i++) await assert.rejects(b.s.album('7'), /2 分钟后再试/); assert.equal(b.chs().length, 0, '歇着的时候一次都不发');
    b.wait(2.1); await assert.rejects(b.s.album('7'), /风控/); assert.equal(b.chs().length, 2);
    b.wait(2.1); await assert.rejects(b.s.album('7'), /分钟后再试/); assert.equal(b.chs().length, 0, '第二次歇得更久');
    const m = load({ ...SERVER, 'v1/album/7': risk }, { store: { transport: 'eapi' } });
    await assert.rejects(m.s.album('7'), /风控/); await assert.rejects(m.s.album('7'), /分钟后再试/); assert.deepEqual(m.chs(), ['eapi'], '指定一条时不会偷偷走另一条');
  },
  async '客户端答得不对（缺字段、返回码不对、不是数据）：这次换网页，这个路径先不走客户端'() {
    for (const bad of [ok({}), { code: 404 }, { code: 301 }, { __text: '<html>' }, { __status: 404 }]) {
      const t = load({ ...SERVER, 'v1/album/7': (r) => (r.ch === 'eapi' ? bad : SERVER['v1/album/7']) });
      assert.equal((await t.s.album('7')).album.name, '专'); assert.deepEqual(t.chs(), ['eapi', 'weapi']);
      await t.s.album('7'); await t.s.toplists(); assert.deepEqual(t.chs(), ['weapi', 'eapi']);
    }
    const none = load({ ...SERVER, 'v1/artist/8': { code: 404 } });
    assert.equal(await none.s.artist('8'), null); assert.equal(Object.keys(none.kv.route || {}).length, 0, '两条都说没有，就是没有');
  },
  async '登录状态：两条都说没登录才算'() {
    const web = (r) => (r.ch === 'eapi' ? ok({ profile: null }) : SERVER['w/nuser/account/get']);
    const t = load({ ...SERVER, 'w/nuser/account/get': web }); assert.equal((await t.s.account()).name, '甲');
    assert.equal(await load({ 'w/nuser/account/get': ok({ profile: null }) }).s.account(), null); assert.equal(await load({ 'w/nuser/account/get': { code: 301 } }).s.account(), null);
    await assert.rejects(load({ 'w/nuser/account/get': (r) => (r.ch === 'eapi' ? { code: 301 } : NET) }).s.account(), /网络错误/);
    await assert.rejects(load({ 'w/nuser/account/get': risk }).s.account(), /风控/);
  },
  async '手机客户端的写法：设备信息、登录、签到和二维码的参数'() {
    const t = load(SERVER); await t.s.signin(); await t.s.userFans('1001', 0, 30); await t.s.album('7');
    const [a, fans, b] = t.log; assert.deepEqual([a.data.type, a.data.header.os, a.data.header.MUSIC_U, a.data.header.__csrf], [0, 'android', 'u1', 'c1']);
    assert.match(a.req.headers['User-Agent'], /^NeteaseMusic/); assert.equal(a.data.header.deviceId, b.data.header.deviceId); assert.equal(fans.path, 'user/getfolloweds/1001');
    const w = load(SERVER, { store: { transport: 'weapi' } }); await w.s.signin(); await w.s.userFans('1001', 0, 30); assert.deepEqual([w.log[0].data.type, w.log[1].path], [1, 'user/getfolloweds']);
    assert.notEqual(load(SERVER).s && a.data.header.deviceId, (await (async () => { const x = load(SERVER); await x.s.album('7'); return x.log[0].data.header.deviceId; })()), '每台机器自己的设备号');
  },
  async '扫码：在哪条拿的码就在哪条查；要额外验证时，刷新出来的码走另一条'() {
    const done = { code: 803, __cookie: ['MUSIC_U=new; Path=/', '__csrf=c2; Path=/', 'other=1'] };
    for (const ch of ['eapi', 'weapi']) {
      const t = load({ 'login/qrcode/unikey': ok({ unikey: 'k1' }), 'login/qrcode/client/login': done }, { store: { cookie: null, transport: ch } });
      const q = await t.s.loginQr('qr'); assert.equal(q.text, 'https://music.163.com/login?codekey=k1');
      assert.equal((await t.s.loginCheck(q.key)).state, 'done'); assert.deepEqual(t.log.map((l) => [l.ch, l.data.type]), [[ch, ch === 'eapi' ? 3 : 1], [ch, ch === 'eapi' ? 3 : 1]]); assert.equal(t.log[1].data.key, 'k1');
      assert.equal(t.kv.cookie, 'MUSIC_U=new; __csrf=c2');
    }
    const t = load({ 'login/qrcode/unikey': ok({ unikey: 'k1' }), 'login/qrcode/client/login': (r) => (r.ch === 'eapi' ? { code: 8821, message: '需要行为验证码验证' } : done) }, { store: { cookie: null } });
    await assert.rejects(t.s.loginCheck((await t.s.loginQr()).key), /验证码/); const q = await t.s.loginQr(); assert.match(q.key, /^weapi/); assert.equal((await t.s.loginCheck(q.key)).state, 'done');
    for (const [code, state] of [[800, 'expired'], [801, 'wait'], [802, 'scanned']]) assert.equal((await load({ 'login/qrcode/client/login': { code } }).s.loginCheck('eapi|k')).state, state);
  },
  async '取流：客户端给不出完整的，再问一次网页；会员限制要说清楚'() {
    const path = 'song/enhance/player/url/v1', trial = ({ data }) => ok({ data: [{ url: 'http://m/t.mp3', type: 'mp3', level: data.level, fee: 1, freeTrialInfo: { start: 0 } }] });
    const t = load({ ...SERVER, [path]: (r) => (r.ch === 'eapi' ? ok({ data: [{ url: null, fee: 0 }] }) : SERVER[path](r)) });
    assert.equal((await t.s.stream('5', 1)).level, 'higher'); assert.deepEqual(t.chs(), ['eapi', 'eapi', 'weapi']); await t.s.stream('5', 1); assert.deepEqual(t.chs(), ['weapi']);
    const v = load({ [path]: trial }, { store: { vipFrom: 'own' } }); let r = plain(await v.s.stream('5', 2));
    assert.deepEqual([r.trial, r.restriction, r.url], [true, 'vip', 'https://m/t.mp3'], '放不了整首就放试听'); assert.match(r.message, /试听/);
    v.kv.allowTrial = false; r = plain(await v.s.stream('5', 2)); assert.equal(r.trial, true, '以前关过的也一样');
    r = plain(await load({ [path]: ok({ data: [{ url: null, fee: 0 }] }) }).s.stream('5', 0)); assert.equal(r.restriction, undefined, '没版权不算会员限制');
  },
  async '取流：接口答应了却给低一档，再问一次另一条，用更好的那份；之后先走给得好的'() {
    const path = 'song/enhance/player/url/v1', give = (level, br, type = 'mp3', fee = 0) => ok({ data: [{ url: 'http://m/' + level + '.' + type, type, br, level, fee }] });
    const lossless = give('lossless', 999000, 'flac'), exhigh = give('exhigh', 320000);
    const t = load({ ...SERVER, [path]: (r) => (r.ch === 'eapi' ? exhigh : lossless) });
    let r = plain(await t.s.stream('5', 3)); assert.deepEqual([r.level, r.ext, r.kbps], ['lossless', 'flac', 999]); assert.deepEqual(t.chs(), ['eapi', 'weapi']);
    r = await t.s.stream('5', 3); assert.equal(r.level, 'lossless'); assert.deepEqual(t.chs(), ['weapi'], '之后先走给得好的，不多发');
    await t.s.album('7'); assert.deepEqual(t.chs(), ['eapi'], '别的功能照走客户端');
    await t.s.onAction('copyInfo'); assert.match(t.nk.copied, /客户端接口 → 网页接口 给的音质偏低/); assert.match(t.nk.copied, /取歌 要无损 给无损 999kbps fee=0 网页接口/);
    t.wait(11); await t.s.stream('5', 3); assert.deepEqual(t.chs(), ['eapi', 'weapi'], '过一会再回客户端看看'); t.wait(11); await t.s.stream('5', 3); assert.deepEqual(t.chs(), ['weapi'], '还是低就歇得更久');
    // 写着无损、给的却是 MP3，也算低
    const lie = load({ ...SERVER, [path]: (x) => (x.ch === 'eapi' ? give('lossless', 128000) : lossless) }); assert.equal((await lie.s.stream('5', 3)).ext, 'flac');
    const both = load({ ...SERVER, [path]: give('lossless', 128000) }); assert.equal((await both.s.stream('5', 3)).level, 'standard', '显示和缓存按实际给的档位');
    // 要什么给什么的，一次都不多问；用户指定了接口的也不问
    for (const [i, n] of [[2, 1], [0, 1]]) { const x = load({ ...SERVER, [path]: exhigh }); await x.s.stream('5', i); assert.equal(x.chs().length, n); }
    for (const ch of ['eapi', 'weapi']) { const x = load({ ...SERVER, [path]: exhigh }, { store: { playTransport: ch } }); assert.equal((await x.s.stream('5', 3)).level, 'exhigh'); assert.deepEqual(x.chs(), [ch]); }
    // 会员播放账号走同一段，也不往本机写东西
    const v = load({ ...SERVER, [path]: (x) => (x.ch === 'eapi' ? exhigh : lossless) }), before = plain(v.kv);
    assert.equal((await v.s.resolvePlayback('5', 3, null, { credential: { cookie: 'MUSIC_U=vip9' }, slot: 'vip' })).level, 'lossless'); assert.deepEqual(plain(v.kv), before);
  },
  async '取流：两条一样低时用手上这份，连着三首都一样就不再多问；这首本来就没有更高的，一次都不问'() {
    const path = 'song/enhance/player/url/v1', exhigh = ok({ data: [{ url: 'http://m/a.mp3', type: 'mp3', br: 320000, level: 'exhigh', fee: 8 }] });
    const t = load({ ...SERVER, [path]: exhigh }), n = [];
    for (let i = 1; i <= 5; i++) { assert.equal((await t.s.stream(String(i), 3)).level, 'exhigh'); n.push(t.chs().length); }
    assert.deepEqual(n, [2, 2, 2, 1, 1]); assert.equal(Object.keys(t.kv.route || {}).length, 0, '不算客户端接口不好');
    t.wait(361); await t.s.stream('6', 3); assert.equal(t.chs().length, 2); await t.s.stream('7', 3); assert.equal(t.chs().length, 1, '隔 6 小时只再看一首');
    await t.s.setCookie('MUSIC_U=u2; __csrf=c'); t.chs(); await t.s.stream('8', 3); assert.equal(t.chs().length, 2, '换了账号重新看');
    const br = (x) => ({ br: x, size: 1 }), info = (o) => ({ 'v3/song/detail': ok({ songs: [{ ...song, l: br(128000), m: br(192000), h: br(320000), sq: null, hr: null, ...o }] }) });
    const m = load({ ...SERVER, ...info({}), [path]: exhigh }); await m.s.details(['5']); m.chs(); await m.s.stream('5', 3); assert.deepEqual(m.chs(), ['eapi'], '这首最高就是极高');
    const q = load({ ...SERVER, ...info({ sq: br(900000) }), [path]: exhigh }); await q.s.details(['5']); q.chs(); await q.s.stream('5', 3); assert.deepEqual(q.chs(), ['eapi', 'weapi'], '这首有无损，没给就要问');
  },
  async '取流：另一条没连上、被拦或只给试听，不影响手上能放的这份'() {
    const path = 'song/enhance/player/url/v1', exhigh = ok({ data: [{ url: 'http://m/a.mp3', type: 'mp3', br: 320000, level: 'exhigh', fee: 1 }] });
    for (const bad of [NET, risk, { code: 301 }, { __text: '<html>' }, ok({ data: [] }), ok({ data: [{ url: 'http://m/t.flac', type: 'flac', br: 999000, level: 'lossless', fee: 1, freeTrialInfo: { start: 0 } }] })]) {
      const t = load({ ...SERVER, [path]: (r) => (r.ch === 'eapi' ? exhigh : bad) }), r = plain(await t.s.stream('5', 3));
      assert.deepEqual([r.url, r.level, r.trial, r.error], ['https://m/a.mp3', 'exhigh', undefined, undefined], JSON.stringify(bad));
      assert.equal(t.log[1].req.timeout, 4, '已经有能放的，不久等');
      assert.equal((await t.s.stream('5', 3)).level, 'exhigh'); assert.equal(t.log[2].ch, 'eapi');
    }
  },
  async '会员播放账号：只用它自己的凭证，不碰主账号'() {
    const path = 'song/enhance/player/url/v1', vip = { credential: { cookie: 'MUSIC_U=vip9; __csrf=v' }, slot: 'vip' };
    const t = load(SERVER), before = plain(t.kv); const r = plain(await t.s.resolvePlayback('5', 3, null, vip));
    assert.deepEqual([r.status, r.badge], ['ok', '会员账号']); assert.equal(t.log[0].data.header.MUSIC_U, 'vip9'); assert.ok(!JSON.stringify(t.log.map((l) => [l.data, l.req.headers])).includes('u1'), '主账号的登录不能混进去'); assert.deepEqual(plain(t.kv), before);
    assert.equal((await t.s.resolvePlayback('5', 3, null, { credential: {} })).status, 'relogin');
    const empty = { [path]: ok({ data: [{ url: null, fee: 1 }] }) };
    assert.equal((await load({ ...empty, 'w/nuser/account/get': { code: 301 } }).s.resolvePlayback('5', 0, null, vip)).status, 'relogin');
    assert.equal(await load({ ...empty, 'w/nuser/account/get': ok({ profile: user }) }).s.resolvePlayback('5', 0, null, vip), null);
    assert.equal((await load({ ...empty, 'w/nuser/account/get': NET }).s.resolvePlayback('5', 0, null, vip)).status, 'temporaryError');
    const q = load({ 'login/qrcode/unikey': ok({ unikey: 'k1' }), 'login/qrcode/client/login': { code: 803, __cookie: ['MUSIC_U=vip9; Path=/'] } });
    const d = plain(await q.s.loginCheck((await q.s.loginQr('qr', { slot: 'vip' })).key, { slot: 'vip' }));
    assert.deepEqual(d, { state: 'done', credential: { cookie: 'MUSIC_U=vip9' } }); assert.equal(q.kv.cookie, 'MUSIC_U=u1; __csrf=c1'); assert.ok(!JSON.stringify(q.log).includes('u1'));
  },
  async '两个账号各选各的接口：指定的、歇着的都互不影响'() {
    const path = 'song/enhance/player/url/v1';
    const t = load(SERVER, { store: { transport: 'weapi', playTransport: 'eapi' } });
    await t.s.album('7'); await t.s.stream('5', 1); assert.deepEqual(t.chs(), ['weapi', 'eapi']);
    await t.s.onAction('setTransport', { value: 'eapi' }); await t.s.onAction('setPlayTransport', { value: 'weapi' });
    await t.s.album('7'); await t.s.stream('5', 1); assert.deepEqual(t.chs(), ['eapi', 'weapi']);
    // 取歌的一边断了：歌单照走客户端；反过来也一样
    const p = load({ ...SERVER, [path]: (r) => (r.ch === 'eapi' ? NET : SERVER[path](r)) });
    await p.s.stream('5', 1); assert.deepEqual(p.chs(), ['eapi', 'weapi']); await p.s.album('7'); await p.s.stream('5', 1); assert.deepEqual(p.chs(), ['eapi', 'weapi']);
    assert.deepEqual([Object.keys(p.kv.route || {}), Object.keys(p.kv.playRoute)], [[], ['eapi']]);
    const q = load({ ...SERVER, 'v1/album/7': (r) => (r.ch === 'eapi' ? NET : SERVER['v1/album/7']) });
    await q.s.album('7'); q.chs(); await q.s.stream('5', 1); await q.s.album('7'); assert.deepEqual(q.chs(), ['eapi', 'weapi']);
    await q.s.onAction('copyInfo'); const [, a, b] = q.nk.copied.split(/【(?=登录账号|会员账号)/);
    assert.match(a, /^登录账号】自动 · 现在走网页接口，客户端接口刚才没连上/); assert.match(a, /歇着 eapi 没连上/); assert.match(b, /^会员账号】沿用登录账号 · 自动 · 现在走客户端接口/); assert.ok(!/歇着/.test(b));
  },
  async '更新：以前选过的接口两块都沿用，之后再改互不带动；Beta 搬来的也一样'() {
    for (const m of ['eapi', 'weapi']) {
      const t = load(SERVER, { store: { transport: m } }); assert.equal(t.kv.playTransport, m);
      await t.s.album('7'); await t.s.stream('5', 1); assert.deepEqual(t.chs(), [m, m]);
    }
    const n = load(SERVER); assert.equal(n.kv.playTransport, 'auto'); await n.s.onAction('setTransport', { value: 'weapi' });
    const again = load(SERVER, { store: plain(n.kv) }); assert.equal(again.kv.playTransport, 'auto', '再打开时不能又抄一遍');
    const b = load(SERVER, { store: { cookie: null } }); await b.s.onPluginMessage({ from: 'netease_beta', topic: 'beta.move', data: { transport: 'weapi' } }); assert.deepEqual([b.kv.transport, b.kv.playTransport], ['weapi', 'weapi']);
  },
  async '会员账号用谁：没扫过码的沿用登录账号，扫过的更新后还是单独登录，切回沿用不删'() {
    const path = 'song/enhance/player/url/v1', none = { ...SERVER, [path]: ok({ data: [{ url: null, fee: 1 }] }) }, trial = { ...SERVER, [path]: ({ data }) => ok({ data: [{ url: 'http://m/t.mp3', type: 'mp3', level: data.level, fee: 1, freeTrialInfo: {} }] }) };
    const st = (state) => ({ auth: { status: async () => ({ state }) } }), cred = { credential: { cookie: 'MUSIC_U=vip9' }, slot: 'vip' };
    for (const [state, from] of [['empty', 'login'], ['unsupported', 'login'], ['ready', 'own'], ['relogin', 'own']]) {
      const t = load(none, st(state)), r = plain(await t.s.stream('5', 0)); assert.equal(t.kv.vipFrom, from, state); assert.equal(r.restriction, from === 'own' ? 'vip' : undefined, state); assert.match(r.error, /VIP/);
    }
    const bad = load(none, { auth: { status: async () => { throw new Error('locked'); } } }); assert.equal((await bad.s.stream('5', 0)).restriction, 'vip'); assert.equal(bad.kv.vipFrom, undefined, '密钥库这次读不出来，不能当成没扫过');
    const t = load(trial, st('ready')); let r = plain(await t.s.stream('5', 0)); assert.deepEqual([r.vip.from, r.restriction], ['own', 'vip']);
    assert.match(JSON.stringify(await t.s.render()), /已登录.*换一个账号.*移除/);
    await t.s.onAction('setVipFrom', { value: 'login' }); r = plain(await t.s.stream('5', 0)); assert.deepEqual([r.vip.from, r.restriction, r.trial], ['login', 'vip', true], '试听的要标出来，本体才不会当整首缓存');
    t.chs(); assert.equal(await t.s.resolvePlayback('5', 0, r, cred), null); assert.deepEqual(t.chs(), [], '沿用时不碰单独登录的账号');
    assert.ok(!/扫码登录|换一个账号|移除/.test(JSON.stringify(await t.s.render()))); await t.s.onAction('setVipFrom', { value: 'own' }); assert.match(JSON.stringify(await t.s.render()), /已登录.*换一个账号/, '换回来不用重新扫码');
  },
  async '单独登录的会员账号：照会员账号那块选的接口走，刚断了的不再碰，自己记的不写进本机'() {
    const cred = { credential: { cookie: 'MUSIC_U=vip9' }, slot: 'vip' }, vipPath = 'song/enhance/player/url/v1';
    const main = (o) => load({ ...SERVER, [vipPath]: ok({ data: [{ url: null, fee: 1 }] }) }, o);
    for (const m of ['eapi', 'weapi']) {
      const p = plain(await main({ store: { vipFrom: 'own', playTransport: m } }).s.stream('5', 1)); assert.equal(p.vip.mode, m); assert.ok(!/MUSIC_U|u1/.test(JSON.stringify(p)));
      const t = load(SERVER, { store: { cookie: null } }), before = plain(t.kv); assert.equal((await t.s.resolvePlayback('5', 1, p, cred)).status, 'ok'); assert.deepEqual(t.chs(), [m]); assert.deepEqual(plain(t.kv), before);
    }
    const d = main({ store: { vipFrom: 'own' } }); d.down.add('eapi'); const p = plain(await d.s.stream('5', 1)); assert.deepEqual(Object.keys(p.vip.rest), ['eapi']);
    const t = load(SERVER, { store: { cookie: null } }); await t.s.resolvePlayback('5', 1, p, cred); assert.deepEqual(t.chs(), ['weapi'], '不用再等一次超时');
    const none = load(SERVER); await none.s.resolvePlayback('5', 1, null, cred); assert.deepEqual(none.chs(), ['eapi'], '老本体或没带的，当自动');
  },
  async '单独登录：登录账号给的完整但音质偏低，播放时换会员账号取更好的；没有更好的就放手上这份'() {
    const path = 'song/enhance/player/url/v1', cred = { credential: { cookie: 'MUSIC_U=vip9' }, slot: 'vip' }, own = { store: { vipFrom: 'own' } };
    const give = (level, br, type = 'mp3') => ok({ data: [{ url: 'http://m/' + level + '.' + type, type, br, level, fee: 8 }] }), low = give('standard', 128000), flac = give('lossless', 999000, 'flac');
    const a = load({ ...SERVER, [path]: low }, own), p = plain(await a.s.stream('5', 3));
    assert.deepEqual([p.url, p.level, p.restriction, p.vip.from, p.error], ['https://m/standard.mp3', 'standard', 'quality', 'own', undefined], '地址照给，借不到也能放');
    const b = load({ ...SERVER, [path]: flac }), r = plain(await b.s.resolvePlayback('5', 3, p, cred)); assert.deepEqual([r.status, r.level, r.badge], ['ok', 'lossless', '会员账号']); assert.equal(b.log[0].data.header.MUSIC_U, 'vip9');
    for (const same of [low, trialOnly()]) assert.equal(await load({ ...SERVER, [path]: same }).s.resolvePlayback('5', 3, p, cred), null, '不比手上的好就不用');
    assert.equal((await load({ ...SERVER, [path]: low, 'w/nuser/account/get': { code: 301 } }).s.resolvePlayback('5', 3, p, cred)).status, 'relogin', '会员账号失效要认出来');
    // 沿用登录账号、给够了、这首最高就这一档：都不去找会员账号
    assert.equal((await load({ ...SERVER, [path]: low }).s.stream('5', 3)).restriction, undefined); assert.equal((await load({ ...SERVER, [path]: flac }, own).s.stream('5', 3)).restriction, undefined);
    const br = (x) => ({ br: x, size: 1 }), m = load({ ...SERVER, [path]: low, 'v3/song/detail': ok({ songs: [{ ...song, l: br(128000), m: null, h: null, sq: null, hr: null }] }) }, own);
    await m.s.details(['5']); assert.equal((await m.s.stream('5', 3)).restriction, undefined);
    // 登录账号没登录，会员账号照样能取歌
    const out = plain(await load({ ...SERVER, [path]: { code: 301 } }, own).s.stream('5', 0)); assert.deepEqual([out.restriction, out.vip.from, out.error], ['vip', 'own', '请先登录网易云']);
    function trialOnly() { return ok({ data: [{ url: 'http://m/t.flac', type: 'flac', br: 999000, level: 'lossless', fee: 1, freeTrialInfo: { start: 0 } }] }); }
  },
  async '账号和接口页：头像和用户名先显示存着的，再悄悄更新；没问到就照旧，失效了写明是哪个号'() {
    const tick = () => new Promise((r) => setTimeout(r, 5)), acct = 'w/nuser/account/get', page = async (t) => { const x = JSON.stringify(await t.s.render()); await tick(); return x; };
    const t = load(SERVER); assert.match(await page(t), /已登录/); assert.equal(t.nk.redraws, 1);
    let x = await page(t); assert.match(x, /"type":"cover","url":"https:\/\/p1\.music\.126\.net\/w\.jpg","title":"甲"/); assert.match(x, /"text":"甲"/); assert.ok(!/"已登录"/.test(x)); assert.equal(t.log.length, 1, '十分钟内不重复问');
    const re = load({ [acct]: NET }, { store: plain(t.kv) }); assert.match(await page(re), /甲/); await page(re); assert.equal(re.log.length, 2, '两条各试一次就先歇着'); assert.equal(re.nk.redraws, undefined);
    const dead = load({ [acct]: { code: 301 } }, { store: plain(t.kv) }); await page(dead); x = await page(dead); assert.match(x, /甲.*登录已失效，要重新登录/); await dead.s.setCookie('MUSIC_U=n; __csrf=n'); assert.ok(!/甲|失效/.test(await page(dead)), '换了号不能还显示上一个');
    await t.s.logout(); assert.ok(!/甲/.test(await page(t))); assert.equal(t.kv.loginCard, undefined);
    // 单独登录的会员账号：名字由本体在独立环境里问来
    let state = 'ready', rev = 1, who = { name: '乙', avatar: '' }, n = 0;
    const v = load(SERVER, { store: { vipFrom: 'own' }, auth: { status: async () => ({ state, rev }), profile: async () => { n++; return who; } } });
    await page(v); x = await page(v); assert.match(x, /"title":"乙"/); assert.equal(n, 1); who = { name: '丙', avatar: 'https://x/c.jpg' }; rev = 2; assert.ok(!/乙/.test(await page(v))); assert.match(await page(v), /丙/);
    state = 'relogin'; assert.match(await page(v), /丙.*登录已失效，要重新扫码/); await v.s.onAction('copyInfo'); assert.ok(!/甲|乙|丙|1001|jpg/.test(v.nk.copied), '排查信息里没有名字');
    await v.s.onAction('setVipFrom', { value: 'login' }); assert.ok(!/丙/.test(await page(v)), '沿用时不重复显示'); await v.s.onAction('setVipFrom', { value: 'own' }); state = 'empty'; assert.match(await page(v), /未登录/); assert.equal(v.kv.vipCard, undefined);
    const cred = { slot: 'vip', credential: { cookie: 'MUSIC_U=vip9' } }, s = load(SERVER), before = plain(s.kv); assert.deepEqual(plain(await s.s.sessionProfile(cred)), { name: '甲', avatar: 'https://p1.music.126.net/w.jpg' }); assert.equal(s.log[0].data.header.MUSIC_U, 'vip9'); assert.deepEqual(plain(s.kv), before);
    assert.deepEqual(plain(await load({ [acct]: { code: 301 } }).s.sessionProfile(cred)), { status: 'relogin' }); await assert.rejects(load({ [acct]: NET }).s.sessionProfile(cred));
  },
  async '设置：设置 → 播放 只留一个入口，选项都在插件自己那一页；没有密钥库的设备直接放在设置里'() {
    const t = load(SERVER), keys = (x) => plain(x.s.settings.map((y) => y.key)); assert.deepEqual(keys(t), ['accounts']); assert.deepEqual(plain(await t.s.onAction('openPage')), { open: 'plugin:netease' });
    const cards = plain(await t.s.render()).children.filter((x) => x.type === 'card'); assert.deepEqual(cards.map((x) => x.children[0].text), ['接口版本', '登录账号', '会员账号']);
    const pick = (x) => x.children.filter((y) => y.type === 'select').map((y) => [y.label, y.value, y.options.map((o) => o.label).join('/')]);
    assert.deepEqual(pick(cards[0]), [['版本', 'auto', '自动（优先新版 9.6.48）/新版（9.6.48）/旧版（兼容）']]);
    assert.deepEqual(pick(cards[1]), [['接口', 'auto', '自动/客户端接口/网页接口']]); assert.deepEqual(pick(cards[2]), [['账号', 'login', '沿用登录账号/单独登录'], ['接口', 'auto', '自动/客户端接口/网页接口']]);
    await t.s.onAction('setTransport', { value: '乱写' }); assert.equal(t.kv.transport, 'auto');
    assert.deepEqual(plain(await t.s.onAction('vipSignIn')), { auth: { op: 'open', slot: 'vip', mode: 'qr' } }); await t.s.onAction('setVipFrom', { value: 'own' }); assert.match(JSON.stringify(await t.s.render()), /扫码登录/);
    const old = load(SERVER, { slot: false }); assert.deepEqual(keys(old), ['apiVer', 'transport', 'playTransport', 'lanes']); assert.ok(!/试听/.test(JSON.stringify([old.s.settings, await t.s.render()])), '试听片段没有开关'); assert.ok(old.s.settings.every((x) => !x.desc), '设置项只放标题'); assert.ok(!/扫码登录|沿用/.test(JSON.stringify(await old.s.render())));
    assert.equal((await load({ ...SERVER, 'song/enhance/player/url/v1': ok({ data: [{ url: null, fee: 1 }] }) }, { slot: false }).s.stream('5', 0)).restriction, undefined);
    const ecb = load(SERVER, { ecb: false }); assert.equal((await ecb.s.album('7')).album.name, '专'); assert.deepEqual(ecb.chs(), ['weapi'], '本体加不了客户端接口的密，就走网页');
  },
  async '排查信息和日志里没有登录信息和编号'() {
    const t = load({ ...SERVER, 'v1/album/347230': (r) => (r.ch === 'eapi' ? risk : SERVER['v1/album/7']) }); await t.s.album('347230'); await t.s.onAction('copyInfo');
    assert.match(t.nk.copied, /v1\/album\/\* 客户端接口 → 网页接口 被风控拦截/); for (const x of [t.nk.copied, ...t.sent, JSON.stringify(t.kv.route), JSON.stringify(t.kv.routeLog)]) assert.ok(!/347230|u1|MUSIC_U/.test(x), x);
    assert.equal(t.sent.length, 1);
  },
  async '从 Beta 搬过来：这边没登录才接，已经登录、选过的设置不动，别的插件搬不进来'() {
    const msg = (t, from, data) => t.s.onPluginMessage({ from, topic: 'beta.move', data });
    const t = load(SERVER, { store: { cookie: null } }); assert.deepEqual(plain(await msg(t, 'netease_beta', { cookie: 'MUSIC_U=b1; __csrf=b', transport: 'weapi', allowTrial: true })), { ok: true, login: 'moved', name: '甲' });
    assert.deepEqual([t.kv.cookie, t.kv.transport, t.kv.allowTrial], ['MUSIC_U=b1; __csrf=b', 'weapi', undefined]);
    const k = load(SERVER, { store: { transport: 'eapi' } }); assert.equal((await msg(k, 'netease_beta', { cookie: 'MUSIC_U=b1', transport: 'weapi' })).login, 'kept'); assert.deepEqual([k.kv.cookie, k.kv.transport], ['MUSIC_U=u1; __csrf=c1', 'eapi']);
    const e = load(SERVER, { store: { cookie: null } }); for (const from of ['other', 'listen_together']) assert.equal(await msg(e, from, { cookie: 'MUSIC_U=x' }), null); assert.ok(!e.kv.cookie);
    assert.equal((await msg(e, 'netease_beta', {})).login, 'none');
  },
  async 'Beta 最后一版：照样能用，提示一次，点「搬过去」交给正式版，改数据不重发'() {
    const main = load(SERVER, { store: { cookie: null } }), toasts = []; let peers = [];
    const bus = { peers: () => peers, send: (to, topic, data) => main.s.onPluginMessage({ from: 'netease_beta', topic, data: plain(data) }) };
    const b = load(SERVER, { src: BETA, extra: { bus, ui: { toast: (x) => toasts.push(x) } } });
    assert.equal((await b.s.account()).name, '甲'); await b.s.account(); assert.equal(toasts.length, 1); assert.equal((await b.s.search('歌', 'track', 1))[0].title, '歌');
    assert.match((await b.s.onAction('moveOver')).toast, /先装上/); peers = [{ id: 'netease', version: '1.11.0' }]; assert.match((await b.s.onAction('moveOver')).toast, /更新到 2.0/); assert.ok(!main.kv.cookie);
    peers[0].version = '2.0.0'; assert.match((await b.s.onAction('moveOver')).toast, /登录已经搬过去（甲）/); assert.equal(main.kv.cookie, 'MUSIC_U=u1; __csrf=c1');
    assert.match((await b.s.onAction('moveOver')).toast, /已经登录着/); assert.match(JSON.stringify(await b.s.render()), /搬过去/);
    b.chs(); await b.s.logout(); assert.deepEqual(b.chs(), [], '退出只清本机，不能把正式版一起登出');
    for (const [fn, [args]] of Object.entries(WRITES)) {
      const w = load(SERVER, { src: BETA, extra: { bus } }); if (typeof w.s[fn] !== 'function') continue; w.down.add('eapi'); await w.s[fn](...args).catch(() => {});
      const sent = w.log.filter((l) => !/^(nos|nosup|w\/nuser)/.test(l.path)); assert.equal(sent.length, 1, fn + ' 只发一次：' + sent.map((l) => l.ch + ' ' + l.path));
    }
  },
  async '接口版本：可选 v2 / v1，自动优先新版 9.6.48 并失败回退旧版'() {
    const v2 = load(SERVER, { store: { apiVer: 'v2' } });
    await v2.s.lyric('5');
    assert.equal(v2.log.at(-1).path, 'song/lyric/v1');
    assert.equal(v2.log.at(-1).data.header.appver, '9.6.48');
    const v1 = load(SERVER, { store: { apiVer: 'v1' } });
    await v1.s.lyric('5');
    assert.equal(v1.log.at(-1).path, 'song/lyric');
    assert.equal(v1.log.at(-1).data.header.appver, '9.0.50');
    const auto = load({ ...SERVER, 'song/lyric/v1': () => ({ code: 404, message: 'not found' }) }, { store: { apiVer: 'auto' } });
    const lrc = await auto.s.lyric('5');
    assert.equal(lrc.lrc, '[00:01]词');
    assert.ok(auto.log.some((l) => l.path === 'song/lyric/v1') && auto.log.some((l) => l.path === 'song/lyric'));
  },
  async '9.6.48 新功能：默认搜索词、权限预检、歌词/播客搜索、共享歌单、播客倍速'() {
    const ext = {
      ...SERVER,
      'search/default/keyword/get/v2': ok({ data: { showKeyword: '默认词', realkeyword: '真词' } }),
      'search/defaultkeyword/get': ok({ data: { showKeyword: '旧词', realkeyword: '旧真词' } }),
      'song/enhance/privilege': ok({ data: [{ id: 5, fee: 0, st: 0, maxbr: 999000, playMaxLevel: 'lossless', downloadMaxLevel: 'hires' }] }),
      'search/resource/lyric': ok({ data: { resources: [song] } }),
      'search/voicelist/get': ok({ data: { resources: [{ baseInfo: { id: 77, name: '播客', coverUrl: 'http://p/c.jpg', description: '简介', programCount: 12 } }] } }),
      'playlist/shared/contributors/get': ok({ data: { contributors: [user] } }),
      'playlist/shared/invite': ok({ data: {} }),
      'playlist/shared/quit': ok({ data: {} }),
      'podcast/playback/speed/get': ok({ data: { speed: 1.5 } }),
      'podcast/playback/speed/set': ok({ data: {} }),
    };
    const t = load(ext, { store: { apiVer: 'v2' } });
    assert.deepEqual(plain(await t.s.defaultSearchKeyword()), { show: '默认词', keyword: '真词' });
    const priv = plain(await t.s.songPrivileges(['5']));
    assert.equal(priv[0].playable, true); assert.equal(priv[0].playMaxLevel, 'lossless');
    assert.equal((await t.s.searchLyric('词', 1))[0].title, '歌');
    assert.equal((await t.s.searchVoices('播客', 1))[0].name, '播客');
    assert.equal((await t.s.sharedPlaylistContributors('9'))[0].name, '甲');
    await t.s.sharedPlaylistInvite('9', ['2002']);
    await t.s.sharedPlaylistQuit('9');
    assert.equal(await t.s.podcastSpeed(), 1.5);
    assert.equal(await t.s.setPodcastSpeed(2), 2);
  },
};
let bad = 0;
for (const [name, fn] of Object.entries(tests)) { try { await fn(); console.log('OK  ' + name); } catch (e) { bad++; console.log('BAD ' + name + '\n' + (e.stack || e)); } }
if (bad) { console.log(bad + ' 个没过'); process.exit(1); }
console.log(`NETEASE ROUTES: ${Object.keys(tests).length} TESTS PASSED`);
