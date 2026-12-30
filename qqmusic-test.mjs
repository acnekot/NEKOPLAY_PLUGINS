#!/usr/bin/env node
// QQ 音乐的接口测试：假服务 + 按公开资料里的返回格式写的样本，检查请求发得对不对、返回转得对不对。
// 样本不是真账号录的，只能说明「返回长这样时插件处理正确」，不能说明 QQ 音乐现在一定这样返回。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const sha1 = (d, enc) => crypto.createHash('sha1').update(enc === 'base64' ? Buffer.from(d, 'base64') : d).digest('hex');
const hmac = (alg, key, d) => crypto.createHmac(alg, key).update(d).digest('hex');
const plain = (v) => JSON.parse(JSON.stringify(v));
const ME = { id: 10001, key: 'Q_TEST', type: 2, nick: '甲', avatar: 'https://q.qlogo.cn/a.jpg', euin: 'meEUIN' };

/** replies：键是「方法名」，手机版身份专用的写成「app:方法名」；值是 data、{ __code } 或函数。普通网址按路径最后一段找 */
function load(replies, cred = ME, more = {}) {
  const log = [], store = Object.assign(cred ? { cred } : {}, more.store);
  const nk = {
    register(s) { nk.source = s; }, log() {}, md5: (s) => crypto.createHash('md5').update(s).digest('hex'),
    base64: { encode: (s) => Buffer.from(s).toString('base64'), decode: (s) => Buffer.from(s, 'base64').toString() },
    crypto: { sha1, hmac }, ui: { copy: (t) => { nk.copied = t; }, refresh: () => { nk.redraws = (nk.redraws || 0) + 1; } }, auth: more.auth,
    store: { get: (k) => store[k] ?? null, set: (k, v) => { store[k] = v === null ? undefined : plain(v); } },
    host: { has: () => !more.old, level: () => 1 },
    async http(o) {
      const u = new URL(o.url), body = o.json || (typeof o.body === 'string' ? JSON.parse(o.body) : null), q = body && body.req_0;
      const who = body ? (body.comm.ct === 11 ? 'app' : 'pc') : 'web', name = q ? q.method : u.pathname.split('/').pop();
      log.push({ who, name, module: q && q.module, param: q ? q.param : Object.fromEntries(u.searchParams), comm: body && body.comm, req: o });
      const hit = `${who}:${name}` in replies ? replies[`${who}:${name}`] : replies[name];
      if (hit === undefined) throw new Error('测试没准备这个接口：' + who + ':' + name);
      const d = typeof hit === 'function' ? hit(q ? q.param : u.searchParams, o) : hit;
      if (d instanceof Error) throw d;
      const out = q ? { req_0: d && d.__code ? { code: d.__code } : { code: 0, data: d } } : d;
      return { status: (d && d.__status) || 200, headers: {}, header: () => null, body: JSON.stringify(out), json: () => plain(out) };
    },
  };
  vm.runInNewContext(fs.readFileSync(new URL('./qqmusic.js', import.meta.url), 'utf8'), { nk, console, setTimeout, clearTimeout });
  return { s: nk.source, log, store, nk, named: (n) => log.filter((x) => x.name === n) };
}

const T = (mid, id, more) => Object.assign({ mid, id, name: '歌' + mid, type: 0, singer: [{ mid: 's1', name: '歌手' }], album: { mid: 'a1', name: '专辑' }, interval: 200, file: { media_mid: mid, size_128mp3: 9, size_320mp3: 9, size_flac: 0, size_hires: 0 }, pay: { pay_play: 0 } }, more);
const infos = (list) => ({ CgiGetTrackInfo: (p) => ({ tracks: list.filter((t) => p.mids.includes(t.mid)) }) });
const mine = { GetPlaylistByUin: { v_playlist: [{ tid: 900, dirId: 201, dirName: '我喜欢', songNum: 2 }, { tid: 901, dirId: 5, dirName: '旧名', songNum: 3 }] } };
const dir = (o) => ({ dirinfo: Object.assign({ dirid: 5, title: '旧名', desc: '旧简介', picurl: 'http://y.gtimg.cn/old.jpg', picurl2: '', tag: [{ id: 7, name: 'x' }, { id: 8, name: 'y' }], dir_show: 2 }, o) });
const ok = { retCode: 0, result: { dirId: 5, tid: 901 } };

const tests = {
  // ---------- 身份和错误 ----------
  async 手机版身份被拒_换电脑版再问_之后先歇着() {
    const x = load({ 'app:SRFVipQuery_V2': { __code: 1000 }, 'pc:SRFVipQuery_V2': { infoMap: { 10001: { iVipFlag: 1, HugeVip: 0 } } }, vip_login_base: {} });
    assert.equal((await x.s.vipInfo()).name, '绿钻');
    assert.deepEqual(x.log.map((l) => l.who + ':' + l.name), ['app:SRFVipQuery_V2', 'pc:SRFVipQuery_V2', 'pc:vip_login_base']);
    assert.equal(x.log[0].comm.authst, 'Q_TEST');
  },
  async 网络不通时不换身份重问() {
    const x = load({ SRFVipQuery_V2: new Error('网络错误') });
    await assert.rejects(x.s.vipInfo(), /网络错误/); assert.equal(x.log.length, 1);
  },
  async 两种身份都说登录过期() {
    await assert.rejects(load({ get_aiHistoryinfo: { __code: 104401 } }).s.historyDates(), /登录已过期/);
  },
  async 改数据只发一次() {
    const bad = { __code: 2001 };
    const x = load({ ...infos([T('m1', 11)]), ...mine, uniform_get_Dissinfo: dir(), AddDislike: bad, EditPlaylist: bad, AddComment: bad, FavPlaylist: bad, DelPlaylist: bad, AddSonglist: bad, SeqSonglist: bad, CgiGetDiss: { songlist: [T('m1', 11)], total_song_num: 1 }, 'fcg_order_singer_add.fcg': { code: 1000 } });
    await assert.rejects(x.s.fmTrash('m1')); await assert.rejects(x.s.updatePlaylist('901', { name: 'n' })); await assert.rejects(x.s.commentPost('m1', '好'));
    await assert.rejects(x.s.subscribePlaylist('77', true)); await assert.rejects(x.s.deletePlaylist('901')); await assert.rejects(x.s.editPlaylist('901', 'add', ['m1']));
    await assert.rejects(x.s.reorderPlaylist('901', ['m1'])); await assert.rejects(x.s.followArtist('ars1', true), /登录已过期/);
    for (const n of ['AddDislike', 'EditPlaylist', 'AddComment', 'FavPlaylist', 'DelPlaylist', 'AddSonglist', 'SeqSonglist', 'fcg_order_singer_add.fcg']) assert.equal(x.named(n).length, 1, n);
  },
  async 没登录时要登录的功能都直说() {
    for (const [fn, ...a] of [['historyDates'], ['heartbeat', 'm1', 'liked'], ['userFollows', '1', 0, 30], ['recentPlays', 10], ['cloud'], ['fmTrash', 'm1'], ['createPlaylist', 'x'], ['commentPost', 'm1', 'x'], ['search', 'x', 'user', 1]]) {
      const x = load({}, null); await assert.rejects(x.s[fn](...a), /请先登录/, fn); assert.equal(x.log.length, 0, fn + ' 不该联网');
    }
    assert.equal(await load({}, null).s.vipInfo(), null);
    assert.deepEqual(plain(await load({}, null).s.fmModes()), []);
    assert.equal(await load({}, null).s.playlistSubscribed('1'), false);
  },
  // ---------- 登录 ----------
  async 微信19位的号不变样() {
    const x = load({ 'fcg_get_profile_homepage.fcg': { data: { creator: { nick: '乙', headpic: 'http://a/b.jpg', encrypt_uin: 'EU' } } } }, null);
    await x.s.setCookie('wxuin=1152921504612345678; qm_keyst=W_X_TEST; tmeLoginType=1');
    assert.deepEqual([x.store.cred.id, x.store.cred.type, x.store.cred.euin, x.store.cred.nick], ['1152921504612345678', 1, 'EU', '乙']);
    assert.equal((await x.s.account()).uid, '1152921504612345678');
    const q = load({ 'fcg_get_profile_homepage.fcg': { data: {} } }, null);
    await q.s.setCookie('uin=o010001; qm_keyst=Q_TEST'); assert.equal(q.store.cred.id, 10001);
  },
  async 搬账号() {
    const p = plain(load({}).s.exportCredentials());
    const x = load({ GetLoginUserInfo: {} }, null);
    assert.deepEqual(plain(x.s.importCredentials(p)), { ok: true }); assert.deepEqual(x.store.cred, ME);
    assert.deepEqual(plain(await x.s.verifyCredentials()), { ok: true });
    assert.equal(plain(x.s.importCredentials({ format: 'qqm-v1', cred: { id: 1 } })).ok, false);
    assert.equal((await load({ GetLoginUserInfo: { __code: 1000 } }).s.verifyCredentials()).reason, 'expired');
    assert.equal((await load({ GetLoginUserInfo: new Error('网络错误') }).s.verifyCredentials()).reason, 'network');
    assert.equal(load({}, null).s.exportCredentials(), null);
  },
  async 退出登录清掉上一个账号的东西() {
    const x = load({ ...mine, CgiGetPlaylistFavInfo: { v_list: [] } });
    await x.s.myPlaylists(); await x.s.logout();
    assert.equal(x.store.cred, undefined); await assert.rejects(x.s.deletePlaylist('901'), /请先登录/);
  },
  // ---------- 搜索 ----------
  async 搜歌词和用户() {
    const x = load({ DoSearchForQQMusicMobile: (p) => ({ body: p.search_type === 7 ? { item_song: [T('m1', 11)] } : { item_user: [{ encrypt_uin: 'EU1', nick: '<em>乙</em>', pic: 'http://a/b.jpg' }, { encrypt_uin: 'meEUIN', nick: '甲' }, { nick: '没有号' }] } }) });
    assert.equal((await x.s.search('词', 'lyric', 1))[0].id, 'm1');
    assert.deepEqual(plain(await x.s.search('乙', 'user', 2)).map((u) => [u.uid, u.name, u.avatar]), [['EU1', '乙', 'https://a/b.jpg'], ['10001', '甲', '']]);
    assert.deepEqual(x.log.map((l) => [l.param.search_type, l.param.page_num]), [[7, 1], [8, 2]]);
  },
  async 电脑版搜索被拦时换手机版() {
    const x = load({ DoSearchForQQMusicDesktop: { __code: 2001 }, DoSearchForQQMusicMobile: { body: { item_song: [T('m1', 11)] } } }, null);
    assert.equal((await x.s.search('x', 'track', 1)).length, 1);
    await assert.rejects(load({ DoSearchForQQMusicDesktop: { __code: 2001 }, DoSearchForQQMusicMobile: { __code: 5 } }, null).s.search('x', 'track', 1), /风控/);
  },
  async 单曲() {
    const x = load(infos([T('m1', 11)])); assert.equal((await x.s.track('m1')).title, '歌m1'); assert.equal(await x.s.track('zz'), null);
  },
  // ---------- 播放 ----------
  async 放不了整首就放试听_以前关过的也一样() {
    const r = { ...infos([T('m1', 11, { vs: ['tr1'] })]), CgiGetVkey: { midurlinfo: [{}] }, UrlGetVkey: (p) => ({ midurlinfo: [{ purl: p.filename[0].startsWith('RS02') ? 'try.mp3?vkey=1' : '' }] }) };
    const x = load(r, ME, { store: { allowTrial: false } }), t = plain(await x.s.stream('m1', 2)); assert.deepEqual([t.trial, t.restriction, t.vip.from], [true, 'vip', 'login'], '要标出来，本体才不会当整首缓存和下载');
    assert.equal(await load({}).s.resolvePlayback('m1', 2, t, { credential: { id: 2, key: 'K', type: 2 } }), null, '沿用时不碰单独登录的账号');
    assert.equal((await load(r, ME, { store: { vipFrom: 'own' } }).s.stream('m1', 2)).vip.from, 'own');
    const none = load({ ...r, ...infos([T('m1', 11)]) }); assert.match((await none.s.stream('m1', 2)).error, /会员/);
    x.s.onAction('copyInfo'); assert.match(x.nk.copied, /QQ 音乐 [\d.]+[\s\S]*要 exhigh 给 没给/); assert.ok(!/Q_TEST|10001|m1|meEUIN/.test(x.nk.copied), '排查信息里不能有登录信息和歌曲编号');
  },
  // ---------- 会员账号 ----------
  async 会员账号_默认沿用_选了单独登录才去找() {
    const none = { ...infos([T('v1', 11, { pay: { pay_play: 1 } })]), UrlGetVkey: { midurlinfo: [{}] }, CgiGetVkey: { midurlinfo: [{}] } };
    assert.equal((await load(none).s.stream('v1', 2)).restriction, undefined);
    const own = { store: { vipFrom: 'own' } };
    assert.equal((await load(none, ME, own).s.stream('v1', 2)).restriction, 'vip');
    assert.equal((await load(none, ME, { ...own, old: true }).s.stream('v1', 2)).restriction, undefined, '没有系统密钥库的设备用不了');
    assert.equal((await load({ ...none, ...infos([T('m1', 11)]) }, ME, own).s.stream('m1', 2)).restriction, undefined, '不是会员歌的，换账号也没用');
    // 有 320 却只给了 128：音质偏低
    const low = { ...infos([T('m1', 11)]), UrlGetVkey: (p) => ({ midurlinfo: [{ purl: p.filename[0].startsWith('M500') ? 'x.mp3' : '' }] }), CgiGetVkey: {} };
    const r = await load(low, ME, own).s.stream('m1', 4); assert.deepEqual([r.level, r.restriction], ['standard', 'quality']);
    assert.equal((await load(low, ME, own).s.stream('m1', 0)).restriction, undefined); assert.equal((await load(low).s.stream('m1', 4)).restriction, undefined);
  },
  async 会员账号取歌_只用那个号自己的登录() {
    const ctx = { slot: 'vip', credential: { id: 20002, key: 'VIP_KEY', type: 2 } };
    const full = { ...infos([T('v1', 11, { pay: { pay_play: 1 } })]), UrlGetVkey: { midurlinfo: [{ purl: 'full.mp3' }] }, GetLoginUserInfo: {} };
    const x = load(full), before = plain(x.store), r = await x.s.resolvePlayback('v1', 2, null, ctx);
    assert.deepEqual([r.status, r.level, r.badge], ['ok', 'exhigh', '会员账号']); assert.deepEqual(x.store, before, '登录账号的东西不能动');
    for (const l of x.log) { assert.equal(l.comm.authst, 'VIP_KEY'); assert.ok(!JSON.stringify(l.req).includes('Q_TEST')); }
    assert.equal(x.named('UrlGetVkey')[0].param.uin, '20002');
    assert.equal(await load(full).s.resolvePlayback('v1', 2, { restriction: 'quality', level: 'exhigh' }, ctx), null, '不比手上的好就不用');
    const none = { ...full, UrlGetVkey: { midurlinfo: [{}] }, CgiGetVkey: { midurlinfo: [{}] } };
    assert.equal(await load(none).s.resolvePlayback('v1', 2, null, ctx), null);
    assert.equal((await load({ ...none, GetLoginUserInfo: { __code: 1000 } }).s.resolvePlayback('v1', 2, null, ctx)).status, 'relogin');
    assert.equal(await load({ ...none, 'app:GetLoginUserInfo': { __code: 1000 }, 'pc:GetLoginUserInfo': {} }).s.resolvePlayback('v1', 2, null, ctx), null, '有一种身份还认就不算失效');
    assert.equal((await load({ ...none, 'app:GetLoginUserInfo': { __code: 1000 }, 'pc:GetLoginUserInfo': { __code: 2001 } }).s.resolvePlayback('v1', 2, null, ctx)).status, 'temporaryError');
    assert.equal((await load({ ...none, GetLoginUserInfo: new Error('网络错误') }).s.resolvePlayback('v1', 2, null, ctx)).status, 'temporaryError');
    assert.equal((await load(full).s.resolvePlayback('v1', 2, null, { credential: {} })).status, 'relogin');
  },
  async 会员账号是谁() {
    const ctx = { slot: 'vip', credential: { id: '1152921504612345678', key: 'VIP_KEY', type: 1 } };
    const x = load({ GetLoginUserInfo: {}, 'fcg_get_profile_homepage.fcg': { data: { creator: { nick: '会员号', headpic: 'http://a/v.jpg' } } } });
    assert.deepEqual(plain(await x.s.sessionProfile(ctx)), { name: '会员号', avatar: 'https://a/v.jpg' }); assert.ok(!JSON.stringify(x.log).includes('Q_TEST')); assert.deepEqual(x.store.cred, ME);
    assert.equal((await load({ GetLoginUserInfo: { __code: 1000 } }).s.sessionProfile(ctx)).status, 'relogin');
  },
  async 单独登录_凭证只交给本体() {
    const reply = { QQLogin: { musicid: 20002, str_musicid: '20002', musickey: 'VIP_KEY', encryptUin: 'V' } };
    const x = load(reply, null), r = plain(await x.s.loginWebDone('https://y.qq.com/portal/wx_redirect.html?code=abc', null, { slot: 'vip' }));
    assert.deepEqual(r, { state: 'done', credential: { id: 20002, key: 'VIP_KEY', type: 2, euin: 'V' } }); assert.equal(x.store.cred, undefined, '不能存成登录账号');
    const y = load({ ...reply, 'fcg_get_profile_homepage.fcg': { data: {} } }, null); assert.deepEqual(plain(await y.s.loginWebDone('https://y.qq.com/portal/wx_redirect.html?code=abc')), { state: 'done' }); assert.equal(y.store.cred.id, 20002);
  },
  async 账号页() {
    let state = 'ready', rev = 1, n = 0;
    const auth = { status: async () => ({ state, rev }), profile: async () => { n++; return { name: '会员号', avatar: 'https://a/v.jpg' }; }, open: (o) => ({ open: o }), remove: (k) => ({ remove: k }) };
    const x = load({ GetLoginUserInfo: {} }, ME, { auth }), text = async () => JSON.stringify(await x.s.render());
    let t = await text(); assert.ok(t.includes('"甲"') && t.includes('沿用登录账号') && !t.includes('扫码登录') && n === 0); assert.ok(!t.includes('Q_TEST'));
    x.s.onAction('setVipFrom', { value: 'own' }); await text(); await new Promise((r) => setTimeout(r, 5)); assert.equal(x.nk.redraws, 1);
    t = await text(); assert.ok(t.includes('会员号') && t.includes('换一个账号') && t.includes('移除')); assert.equal(n, 1, '十分钟内不重复问');
    state = 'relogin'; t = await text(); assert.ok(t.includes('要重新扫码') && t.includes('会员号')); state = 'empty'; rev = 2; t = await text(); assert.ok(t.includes('未登录') && !t.includes('会员号'));
    assert.deepEqual(plain(x.s.onAction('vipSignIn')), { open: { slot: 'vip' } }); assert.deepEqual(plain(x.s.onAction('vipRemove')), { remove: 'vip' }); assert.equal(x.s.onAction('openPage').open, 'plugin:qqmusic');
    assert.ok(!t.includes('试听'), '试听片段没有开关');
    const dead = load({ GetLoginUserInfo: { __code: 1000 } }, ME, { auth }); await dead.s.render(); await new Promise((r) => setTimeout(r, 5)); assert.ok(JSON.stringify(await dead.s.render()).includes('登录已失效，要重新登录'));
    assert.deepEqual(plain(load({}, ME, { old: true }).s.settings).map((s) => s.key), ['info']);
  },
  // ---------- 推荐 ----------
  async 每日30首() {
    const x = load({ uniform_get_Dissinfo: { songlist: [T('m1', 11), { track: T('m2', 12) }] } });
    assert.deepEqual(plain(await x.s.daily()).map((t) => t.id), ['m1', 'm2']); assert.equal(x.log[0].param.dirid, 202);
  },
  async 历史日推() {
    const x = load({ get_aiHistoryinfo: (p) => (p.spec.year ? { songlist: [{ track: T('m1', 11) }] } : { items: [{ year: 2026, month: 12, day: 5 }, { year: 2026, month: 12, day: 24 }, { year: 2026, month: 12, day: 5 }] }) });
    assert.deepEqual(plain(await x.s.historyDates()), ['2026-12-24', '2026-12-05']);
    assert.equal((await x.s.historySongs('2026-12-05'))[0].id, 'm1');
    assert.deepEqual(plain(x.log[1].param.spec), { year: 2026, month: 12, day: 5, bSet: true, optime: 0 });
  },
  async 电台模式() {
    const x = load({ GetRadioSceneConfigs: { TopConfigList: [{ Id: '1', Name: '熟悉', Ext: { pool_id: '1001' } }, { Id: '2', Name: '没有池子' }], ConfigList: [{ Id: '3', Name: '运动', Ext: { pool_id: '2001' } }, { Id: '4', Name: '熟悉', Ext: { pool_id: '9' } }] },
      'app:get_radio_track': (p) => ({ tracks: p.ext.scene_id === '1001' ? [T('m1', 11)] : [] }), 'pc:get_radio_track': { tracks: [T('m2', 12)] } });
    assert.deepEqual(plain(await x.s.fmModes()), [{ id: 'default', name: '猜你喜欢' }, { id: '1001', name: '熟悉' }, { id: '2001', name: '运动' }]);
    assert.equal((await x.s.fm('1001'))[0].id, 'm1'); assert.equal((await x.s.fm('2001'))[0].id, 'm2', '模式没给歌时退回默认'); assert.equal((await x.s.fm())[0].id, 'm2');
  },
  async 不喜欢() {
    const x = load({ ...infos([T('m1', 11)]), AddDislike: { Retcode: 0 } }); await x.s.fmTrash('m1');
    assert.deepEqual(plain(x.named('AddDislike')[0].param), { Songs: [{ ID: '11' }] });
    await assert.rejects(load({ ...infos([T('m1', 11)]), AddDislike: { Retcode: 3 } }).s.fmTrash('m1'), /（3）/);
  },
  async 心动模式() {
    const liked = ['a', 'b', 'c', 'd', 'e'].map((m, i) => T(m, 20 + i));
    const x = load({ CgiGetDiss: { songlist: liked, total_song_num: 5 }, ...infos(liked), GetAutoPlayList: { vecSong: [{ track: T('r1', 31) }, { track: T('b', 21) }, { track: T('r2', 32) }] } });
    const l = await x.s.heartbeat('a', 'liked');
    assert.deepEqual(plain(l).filter((t) => t.rec).map((t) => t.id), ['r1', 'r2'], '已经喜欢的不算推荐');
    assert.deepEqual(plain(l).filter((t) => !t.rec).map((t) => t.id).sort(), ['b', 'c', 'd', 'e']); assert.equal(l[2].id, 'r1');
    await x.s.heartbeat('b', 'liked'); assert.equal(x.named('CgiGetDiss').length, 1, '歌单短时间内不重复读');
    await assert.rejects(load({ CgiGetDiss: { songlist: liked }, ...infos(liked), GetAutoPlayList: {} }).s.heartbeat('a', 'liked'), /没有给出/);
  },
  async 电台() {
    const x = load({ GetRecRadioList: { Radios: [{ ID: 99, Title: '猜你喜欢' }, { ID: 101, Title: '随便听听', BgPicUrl: 'http://a/b.jpg' }] }, get_radio_track: { tracks: [T('m1', 11)] } });
    assert.deepEqual(plain(await x.s.hotRadios(0)).map((r) => [r.id, r.name]), [['rd101', '随便听听']]); assert.deepEqual(plain(await x.s.hotRadios(30)), []);
    assert.equal((await x.s.radioPrograms('rd101')).length, 1); assert.equal(x.named('get_radio_track')[0].param.id, 101);
    const old = load({ GetRecRadioList: { __code: 9 }, GetRadiolist: { radio_list: [{ title: '热门', list: [{ id: 5, title: '老电台', pic_url: '' }] }] }, get_radio_track: { __code: 9 }, GetRadiosonglist: { track_list: [T('m2', 12)] } });
    assert.equal((await old.s.hotRadios(0))[0].id, 'rd5'); assert.equal((await old.s.radioPrograms('rd5'))[0].id, 'm2');
  },
  // ---------- 用户 ----------
  async 关注先列人再列歌手() {
    const x = load({ GetFollowUserList: (p) => (p.From === 0 ? { List: [{ EncUin: 'U1', Name: '乙', AvatarUrl: 'http://a/1.jpg', Desc: '签名' }], HasMore: true, LastPos: 'p1' } : { List: [{ EncUin: 'U2', Name: '丙' }], HasMore: false }),
      GetFollowSingerList: { List: [{ MID: 's9', Name: '歌手九' }], HasMore: false } });
    const a = plain(await x.s.userFollows('10001', 0, 30, null)), b = plain(await x.s.userFollows('10001', 1, 30, a.cursor)), c = plain(await x.s.userFollows('10001', 2, 30, b.cursor));
    assert.deepEqual([a.items[0].uid, a.items[0].signature, a.more, b.items[0].uid, b.more, c.items[0].kind, c.items[0].id, c.more], ['U1', '签名', true, 'U2', true, 'artist', 'ars9', false]);
    assert.deepEqual(x.log.map((l) => [l.param.HostUin, l.param.From, l.param.FromPos]), [['meEUIN', 0, ''], ['meEUIN', 1, 'p1'], ['meEUIN', 0, '']]);
  },
  async 一个人都没关注时直接给歌手() {
    const r = plain(await load({ GetFollowUserList: { List: null }, GetFollowSingerList: { List: [{ MID: 's9', Name: '歌手九' }] } }).s.userFollows('10001', 0, 30));
    assert.deepEqual([r.items.length, r.more], [1, false]);
    assert.deepEqual(plain(await load({ GetFollowUserList: {}, GetFollowSingerList: {} }).s.userFollows('10001', 0, 30)).items, []);
  },
  async 粉丝() {
    const x = load({ GetFansList: { List: [{ EncUin: 'meEUIN', Name: '甲' }], HasMore: false } });
    assert.equal((await x.s.userFans('U7', 0, 30)).items[0].uid, '10001', '列表里的自己换回登录的号'); assert.equal(x.log[0].param.HostUin, 'U7'); assert.ok(!('MID' in x.log[0].param));
    await assert.rejects(load({ GetFansList: { LockFlag: 1, List: [] } }).s.userFans('U7', 0, 30), /没有公开/);
  },
  async 会员() {
    const at = (info, base) => load({ SRFVipQuery_V2: { infoMap: { 10001: info } }, vip_login_base: base || {} }).s.vipInfo().then(plain);
    assert.deepEqual(await at({ iVipFlag: 1, HugeVip: 1, iCurLevel: 6 }, { identity: { HugeVipEnd: 4102444800 } }), { name: '超级会员', level: 6, expireAt: 4102444800000 });
    assert.deepEqual(await at({ iVipFlag: 1, HugeVip: 0, iSuperVip: 1 }, { userinfo: { expire: '2099-01-01 00:00:00' } }), { name: '绿钻', level: 0, expireAt: Date.parse('2099-01-01T00:00:00+08:00') });
    assert.deepEqual(await at({ iVipFlag: 1 }), { name: '绿钻', level: 0 }); assert.equal(await at({ iVipFlag: 0, HugeVip: 0 }), null);
  },
  async 别人的歌单() {
    const page = { 'fcg_get_profile_homepage.fcg': { data: { mydiss: { list: [{ dissid: 55, title: '公开的', subtitle: '12首' }] } } } };
    assert.deepEqual(plain(await load({ GetPlaylistByUin: { __code: 9 }, ...page }).s.userPlaylists('U7')).map((p) => [p.id, p.count]), [['55', 12]]);
    assert.deepEqual(plain(await load(mine).s.userPlaylists('U7')).map((p) => [p.id, p.liked]), [['900', true], ['901', false]], '别人的「我喜欢」要用它自己的歌单号');
  },
  async 听歌排行() {
    const x = load({ GetRank: { rank: [{ track: T('m1', 11), listenCnt: 4 }, { track: T('m2', 12), listenCnt: 9 }] } });
    assert.deepEqual(plain(await x.s.playRecord('10001', true)).map((r) => [r.track.id, r.count]), [['m2', 9], ['m1', 4]]); assert.equal(x.log[0].param.type, 2);
    const y = load({ ...infos([T('m1', 11), T('m3', 13)]), GetPlayRecentlyInfo: { data: { songList: [Object.assign(T('m1', 11), { lastTime: 1798290000, listenCnt: 2 })] } } });
    y.store.playStats = { m1: { count: 5, lastAt: 1 }, m3: { count: 1, lastAt: 1 } };
    assert.deepEqual(plain(await y.s.playRecord('10001', false)).map((r) => [r.track.id, r.count]), [['m1', 5], ['m3', 1]]);
    assert.deepEqual(plain(await y.s.playRecord('U7', false)), [], '别人的看不到');
  },
  async 最近播放() {
    const x = load({ GetPlayRecentlyInfo: { data: { songList: [Object.assign(T('m1', 11), { lastTime: 1798280000 }), { track: T('m2', 12), lastTime: 1798290000 }] } } });
    assert.deepEqual(plain(await x.s.recentPlays(300)).map((t) => [t.id, t.playedAt]), [['m2', 1798290000000], ['m1', 1798280000000]]); assert.deepEqual(plain(x.log[0].param), { type: 2, updateTime: 0 });
    assert.deepEqual(plain(await load({ GetPlayRecentlyInfo: { code: -300 } }).s.recentPlays(300)), []);
  },
  async 私信_只看() {
    const you = { encrypt_uin: 'U1', nick: '乙', avatar: 'http://thirdqq.qlogo.cn/a.jpg' }, me = { encrypt_uin: 'meEUIN' };
    const x = load({ GetSessionList: (p) => (p.last_id ? { sessions: [{ session_id: 'S2', user: { encrypt_uin: 'U2', nick: '丙' }, new_msg: { meta_data: { pic: 'http://a.qpic.cn/x' }, time: 1798280000 }, new_msg_cnt: 0 }], has_more: 0 }
      : { sessions: [{ session_id: 'S1', user: you, new_msg: { meta_data: { content: '在吗' }, time: 1798290000 }, new_msg_cnt: 2, sort_time: 77 }], has_more: 1 }),
      GetMessage: (p) => (p.last_id ? { messages: [{ id: 'm0', from_user: you, time: 1798280000, meta_data: { title: '活动', content: '说明', url: 'https://y.qq.com/x' } }], has_more: 0 }
        : { messages: [{ id: 'm2', from_user: me, time: 1798290000, meta_data: { content: '在' } }, { id: 'm1', from_user: you, time: 1798285000, msg_type: 9, meta_data: { biz_id: '秘密' } }], has_more: 1 }) });
    const a = plain(await x.s.messageThreads(0, 30)); assert.deepEqual(a, { items: [{ user: { uid: 'U1', name: '乙', avatar: 'https://thirdqq.qlogo.cn/a.jpg' }, text: '在吗', time: 1798290000000, unread: 2 }], more: true });
    const b = plain(await x.s.messageThreads(1, 30)); assert.deepEqual([b.items[0].text, b.more, x.log[1].param.last_id, x.log[1].param.last_time], ['[图片]', false, 'S1', 77]);
    const m = plain(await x.s.messages('U1', 0, 30)); assert.deepEqual(m.items.map((i) => [i.id, i.mine, i.text]), [['m2', true, '在'], ['m1', false, '[这条要到 QQ 音乐 App 里看]']]);
    assert.ok(m.items[1].debug.includes('msg_type=9') && !m.items[1].debug.includes('秘密'), '排查信息里没有内容'); assert.equal(x.named('GetMessage')[0].param.session_id, 'S1');
    const old = plain(await x.s.messages('U1', 1798285000000, 30)); assert.equal(x.named('GetMessage')[1].param.last_id, 'm1'); assert.deepEqual([old.items[0].link.title, old.more], ['活动', false]);
    assert.deepEqual(plain(await x.s.messages('U1', 5, 30)), { items: [], more: false }); assert.equal(x.s.sendMessage, undefined);
    // 看过的只记在这里：QQ 音乐只有「全部标为已读」，不能替用户清掉没打开的
    const n = x.log.length; await x.s.markRead('U1', 1798290000000); await x.s.markRead('U1', 5); assert.equal(x.log.length, n, '不发任何请求');
    assert.equal(plain(await x.s.messageThreads(0, 30)).items[0].unread, 0); x.store.dmRead = { U1: 1798289999999 }; assert.equal(plain(await x.s.messageThreads(0, 30)).items[0].unread, 2, '有新消息又标出来');
    await x.s.logout(); assert.ok(!x.store.dmRead);
  },
  async 云盘() {
    const x = load({ GetMatchAudio: (p) => (p.page_no === 1 ? { info_list: [{ song_info: T('m1', 11) }, { song_info: { mid: '' }, filename: 'eA==' }], has_more: 1 } : { info_list: [{ song_info: T('m2', 12) }], has_more: 0 }) });
    assert.deepEqual(plain(await x.s.cloud()).map((t) => t.id), ['m1', 'm2']);
  },
  // ---------- 歌单、收藏 ----------
  async 建歌单() {
    const x = load({ AddPlaylist: { retCode: 0, result: { tid: 902, dirId: 6 } }, DelPlaylist: ok, GetPlaylistByUin: { v_playlist: [{ tid: 902, dirId: 6, dirName: '新' }] }, uniform_get_Dissinfo: dir({ dirid: 6, dir_show: 1 }) });
    assert.equal(await x.s.createPlaylist('新', false), '902');
    await assert.rejects(x.s.createPlaylist('新', true), /现在是公开的/);
    await x.s.deletePlaylist('902'); assert.deepEqual(plain(x.named('DelPlaylist')[0].param), { dirId: 6 });
    await assert.rejects(load({ AddPlaylist: { retCode: 7 } }).s.createPlaylist('新'), /（7）/);
  },
  async 删歌单认不出就不删() {
    const x = load(mine); await assert.rejects(x.s.deletePlaylist('12345'), /不是自己建的/); await assert.rejects(x.s.deletePlaylist('900'), /不能删/); await assert.rejects(x.s.deletePlaylist('liked'), /不能删/);
    assert.equal(x.named('DelPlaylist').length, 0);
  },
  async 改歌单资料_没改的原样交回去() {
    const x = load({ ...mine, uniform_get_Dissinfo: dir(), EditPlaylist: ok });
    assert.deepEqual(plain(await x.s.playlistInfo('901')), { name: '旧名', cover: 'https://y.gtimg.cn/old.jpg', desc: '旧简介' });
    await x.s.updatePlaylist('901', { name: '新名', desc: '' });
    assert.deepEqual(plain(x.named('EditPlaylist')[0].param), { dirId: 5, mask: 95, dirNewName: '新名', dirNewDesc: '', dirNewPicUrl: 'http://y.gtimg.cn/old.jpg', dirNewPicUrl2: '', dirNewtaglist: '7,8', dirShow: 2 });
    await assert.rejects(x.s.updatePlaylist('901', { name: '一'.repeat(21) }), /20 个字/);
    const bad = load({ ...mine, uniform_get_Dissinfo: {}, EditPlaylist: ok }); await assert.rejects(bad.s.updatePlaylist('901', { name: 'n' }), /没有读到/); assert.equal(bad.named('EditPlaylist').length, 0, '没读到原来的资料就不能存');
  },
  async 换封面() {
    const jpg = Buffer.from('假的图片内容').toString('base64');
    const auth = { AuthInfo: { SecretID: 'AK', SecretKey: 'SK', Token: 'TK', StartTime: 100, ExpiredTime: 200 }, Files: [{ ObjectKey: 'dir/a b.jpg', Buckets: [{ Bucket: { Name: 'bk-1', Region: 'ap-x' } }] }] };
    const x = load({ ...mine, uniform_get_Dissinfo: dir(), EditPlaylist: ok, InitUpload: auth, 'a%20b.jpg': {}, FinishUpload: { Objects: [{ Url: { CDNURL: 'http://y.gtimg.cn/new.jpg' } }] } });
    await x.s.playlistCover('901', jpg);
    const init = x.named('InitUpload')[0]; assert.deepEqual(plain(init.param.Files), [{ FileSha1: sha1(jpg, 'base64'), FileName: 'cover.jpg', FileSize: Buffer.from(jpg, 'base64').length }]);
    const sign = new URL(init.req.url).searchParams.get('sign'), h = sha1(init.req.body).toUpperCase();
    assert.ok(/^zzc[0-9a-z]+$/.test(sign) && sign.startsWith('zzc' + [23, 14, 6, 36, 16, 7, 19].map((i) => h[i]).join('').toLowerCase()) && sign.endsWith([16, 1, 32, 12, 19, 27, 8, 5].map((i) => h[i]).join('').toLowerCase()));
    const put = x.named('a%20b.jpg')[0].req; assert.equal(put.url, 'https://bk-1.cos.ap-x.myqcloud.com/dir/a%20b.jpg'); assert.equal(put.method, 'PUT'); assert.equal(put.bodyBase64, jpg);
    assert.ok(!put.headers.Cookie && !JSON.stringify(put.headers).includes('Q_TEST'), '登录信息不能发给存储节点');
    const want = hmac('sha1', hmac('sha1', 'SK', '100;200'), `sha1\n100;200\n${sha1('put\n/dir/a b.jpg\n\nhost=bk-1.cos.ap-x.myqcloud.com\n')}\n`); assert.ok(put.headers.Authorization.endsWith('q-signature=' + want));
    assert.equal(x.named('EditPlaylist')[0].param.dirNewPicUrl, 'https://y.gtimg.cn/new.jpg');
    const bad = load({ ...mine, uniform_get_Dissinfo: dir(), EditPlaylist: ok, InitUpload: { ...auth, Files: [{ ObjectKey: 'k', Buckets: [{ Bucket: { Name: 'evil.com/x', Region: 'a' } }] }] } });
    await assert.rejects(bad.s.playlistCover('901', jpg), /上传地址/); assert.equal(bad.named('EditPlaylist').length, 0);
  },
  async 调整顺序_整张歌单都要交() {
    const list = [T('a', 1), T('b', 2, { type: 3 }), T('c', 3)];
    const x = load({ ...mine, CgiGetDiss: { songlist: list, total_song_num: 3 }, SeqSonglist: ok }); await x.s.reorderPlaylist('901', ['c', 'a', '不在里面']);
    assert.deepEqual(plain(x.named('SeqSonglist')[0].param), { dirId: 5, tid: 901, v_songPair: [{ songId: 3, songType: 0 }, { songId: 1, songType: 0 }, { songId: 2, songType: 3 }] });
    let n = 0; const less = load({ ...mine, CgiGetDiss: () => ({ songlist: n++ ? [] : list, total_song_num: 4 }), SeqSonglist: ok });
    await assert.rejects(less.s.reorderPlaylist('901', ['c', 'a', 'b']), /读不出来/); assert.equal(less.named('SeqSonglist').length, 0);
  },
  async 收藏歌单和专辑() {
    const x = load({ ...infos([]), FavPlaylist: { result: 0 }, CancelFavPlaylist: { result: 0, v_failedPlaylistId: [77] }, IsPlaylistFan: { m_fan: { 77: true } }, GetAlbumDetail: { basicInfo: { albumID: 66 } }, FavAlbum: { result: 0 } });
    await x.s.subscribePlaylist('77', true); assert.deepEqual(plain(x.log[0].param), { uin: '10001', v_playlistId: [77] }); await assert.rejects(x.s.subscribePlaylist('77', false), /收藏失败/);
    assert.equal(await x.s.playlistSubscribed('77'), true); assert.equal(await x.s.playlistSubscribed('78'), false); assert.equal(await x.s.playlistSubscribed('top4'), false);
    await x.s.subAlbum('ala1', true); assert.deepEqual(plain(x.named('FavAlbum')[0].param.v_albumId), [66]);
  },
  async 收藏的专辑和关注的歌手() {
    const x = load({ 'fcg_get_profile_order_asset.fcg': { code: 0, data: { totalalbum: 1, albumlist: [{ albummid: 'a1', albumid: 66, albumname: '专辑', singer: [{ name: '歌手' }], songnum: 9 }] } }, GetFollowSingerList: { List: [{ MID: 's1', Name: '歌手', AvatarUrl: 'http://a/b.jpg' }] } });
    assert.deepEqual(plain(await x.s.subAlbums()).map((a) => [a.id, a.name, a.artist, a.count]), [['ala1', '专辑', '歌手', 9]]);
    assert.deepEqual(plain(await x.s.subArtists()).map((a) => [a.id, a.cover, a.followed]), [['ars1', 'https://a/b.jpg', true]]);
    await assert.rejects(load({ 'fcg_get_profile_order_asset.fcg': { code: 1000 } }).s.subAlbums(), /登录已过期/);
  },
  async 关注歌手() {
    const x = load({ 'fcg_order_singer_add.fcg': { code: 0 }, 'fcg_order_singer_del.fcg': { code: 3 } }); await x.s.followArtist('ars1', true);
    assert.equal(x.log[0].param.singermid, 's1'); await assert.rejects(x.s.followArtist('ars1', false), /（3）/);
  },
  // ---------- 评论 ----------
  async 评论() {
    const page = { CommentList: { Total: 41, Comments: [{ CmId: 'song_1', Nick: '乙', EncryptUin: 'U1', Content: '好', PraiseNum: 3, PubTime: 1798290000, ReplyCnt: 2, SeqNo: 'q1' }, { CmId: 'song_2', Nick: '甲', EncryptUin: 'meEUIN', Content: '嗯', SeqNo: 'q2' }] } };
    const x = load({ ...infos([T('m1', 11)]), GetHotCommentList: page, AddComment: { SubCode: 0, AddedCmId: 'song_3' }, 'fcg_global_comment_praise_h5.fcg': { code: 0 } });
    const r = plain(await x.s.comments('m1', true, 0)); assert.deepEqual([r.total, r.items[0].replies, r.items[1].uid], [41, 2, '10001']);
    await x.s.comments('m1', true, 20); assert.equal(x.named('GetHotCommentList')[1].param.LastCommentSeqNo, 'q2');
    await x.s.commentPost('m1', '赞', r.items[0].id); assert.deepEqual(plain(x.named('AddComment')[0].param), { Content: '赞', BizType: 1, BizId: '11', RepliedCmId: 'song_1' });
    await x.s.commentLike('m1', r.items[0].id, true); assert.deepEqual([x.log.at(-1).param.cmd, x.log.at(-1).param.commentid], ['1', 'song_1']);
    await assert.rejects(x.s.commentPost('m1', '赞', 999), /没有找到要回复的评论/);
    await assert.rejects(load({ ...infos([T('m1', 11)]), AddComment: { VerifyUrl: 'https://x' } }).s.commentPost('m1', '赞'), /先验证/);
  },
};

let bad = 0;
for (const [name, run] of Object.entries(tests)) { try { await run(); } catch (e) { bad++; console.error('✗ ' + name.replace(/_/g, ' ') + '\n  ' + (e.stack || e)); } }
if (bad) { console.error(`QQ 音乐接口测试：${bad} 项没过`); process.exit(1); }
console.log(`QQ 音乐接口测试：${Object.keys(tests).length} 项都过了`);
