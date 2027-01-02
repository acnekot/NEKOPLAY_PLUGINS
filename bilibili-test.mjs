#!/usr/bin/env node
// B 站、酷狗、稍后再听、歌词翻译的单元测试（假服务，不联网）
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const plain = (v) => JSON.parse(JSON.stringify(v));

function loadPlugin(file, { replies = {}, store = {}, player = {}, clock } = {}) {
  const log = [];
  const kv = { ...store };
  let registered = null;
  let redraws = 0;
  const nk = {
    register(s) { registered = s; },
    registerFeature(f) { registered = f; },
    log() {},
    md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
    base64: { encode: (s) => Buffer.from(s).toString('base64'), decode: (s) => Buffer.from(s, 'base64').toString() },
    store: { get: (k) => (k in kv ? plain(kv[k]) : null), set: (k, v) => { if (v === null) delete kv[k]; else kv[k] = plain(v); } },
    ui: { refresh: () => { redraws++; } },
    host: { has: () => true, level: () => 1, lang: 'zh-CN' },
    player: Object.assign({ state: () => ({ playing: true }), playTracks() {} }, player),
    async http(o) {
      const u = new URL(o.url);
      log.push({ method: o.method || 'GET', path: u.pathname, query: Object.fromEntries(u.searchParams), form: o.form || null, body: o.json || (o.body ? (o.body.startsWith('{') ? JSON.parse(o.body) : o.body) : null), headers: o.headers || {} });
      const hit = replies[u.pathname] ?? replies[o.url];
      if (hit === undefined) throw new Error('测试未配置接口：' + u.pathname);
      const d = typeof hit === 'function' ? hit(u, o, log.at(-1)) : hit;
      if (d instanceof Error) throw d;
      const status = (d && d.__status) || 200;
      return { status, headers: {}, cookies: () => ({}), body: JSON.stringify(d), json: () => plain(d) };
    },
  };
  const ctx = { nk, console, setTimeout, clearTimeout };
  if (clock) {
    ctx.Date = class extends Date {
      constructor(...a) { super(...(a.length ? a : [clock()])); }
      static now() { return clock(); }
    };
  }
  vm.runInNewContext(fs.readFileSync(new URL('./' + file, import.meta.url), 'utf8'), ctx);
  return { s: registered, log, kv, get redraws() { return redraws; } };
}

const NAV_OK = {
  code: 0,
  data: {
    isLogin: true, mid: 10086, uname: '测试UP', face: 'http://i0.hdslb.com/a.jpg',
    vipStatus: 1, vipType: 2, vipDueDate: 1900000000000,
    vip_label: { text: '年度大会员' },
    wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png' },
  },
};

const tests = {
  async 'B站：nav 接口 30s 内去重，退出或换 Cookie 后失效'() {
    let now = 1_700_000_000_000;
    const x = loadPlugin('bilibili.js', {
      clock: () => now,
      store: { buvid: { b3: 'B3', b4: 'B4' }, cred: { SESSDATA: 'S1', bili_jct: 'C1', DedeUserID: '10086' } },
      replies: {
        '/x/web-interface/nav': NAV_OK,
        '/x/web-interface/wbi/search/type': { code: 0, data: { result: [] } },
      },
    });
    const acc = await x.s.account();
    const vip = await x.s.vipInfo();
    await x.s.search('test', 'track', 1);
    assert.equal(acc.uid, '10086');
    assert.equal(vip.name, '年度大会员');
    assert.equal(x.log.filter((l) => l.path === '/x/web-interface/nav').length, 1, 'account + vipInfo + getWbiKeys 应共用 30s nav 缓存');
    await x.s.logout();
    await x.s.setCookie('SESSDATA=S2; bili_jct=C2');
    assert.equal(x.log.filter((l) => l.path === '/x/web-interface/nav').length, 2, 'setCookie 应强制刷新 nav');
  },

  async 'B站：别人主页收藏夹 mine/liked 为 false，且支持 >400 首分页'() {
    const x = loadPlugin('bilibili.js', {
      store: { buvid: { b3: 'B3', b4: 'B4' }, uid: '10086', cred: { SESSDATA: 'S1', bili_jct: 'C1' } },
      replies: {
        '/x/v3/fav/folder/created/list-all': { code: 0, data: { list: [{ id: 888, title: '别人歌单', media_count: 12 }] } },
        '/x/v3/fav/resource/list': (u) => {
          const pn = Number(u.searchParams.get('pn'));
          const medias = Array.from({ length: 40 }, (_, i) => ({
            id: pn * 100 + i, bvid: `BV1p${pn}i${i}`, title: `曲${pn}-${i}`, duration: 180, cover: 'http://i0.hdslb.com/c.jpg',
            upper: { mid: 99, name: '作者' },
          }));
          return { code: 0, data: { info: { title: '大收藏夹' }, medias, has_more: pn < 12 } };
        },
      },
    });
    const other = await x.s.userPlaylists('99999');
    assert.deepEqual(plain(other), [{ id: 'fav:888', name: '别人歌单', count: 12, liked: false, mine: false }]);
    const tracks = await x.s.playlist('fav:888');
    assert.equal(tracks.length, 480, '收藏夹应能翻页超过 400 首（12 页 * 40）');
  },

  async 'B站：details / track / 收藏夹元信息与订阅 / 凭证导入导出 / mvUrl'() {
    const x = loadPlugin('bilibili.js', {
      store: { buvid: { b3: 'B3', b4: 'B4' }, uid: '10086', cred: { SESSDATA: 'S1', bili_jct: 'CSRF1', DedeUserID: '10086' } },
      replies: {
        '/x/web-interface/nav': NAV_OK,
        '/x/web-interface/view': {
          code: 0,
          data: {
            aid: 555, bvid: 'BV1xx', title: '总标题', tname: '音乐', duration: 200, pic: 'http://i0.hdslb.com/v.jpg',
            owner: { mid: 77, name: 'UP甲' },
            pages: [{ cid: 111, part: '第一P', duration: 120 }, { cid: 222, part: '第二P', duration: 180 }],
          },
        },
        '/x/v3/fav/folder/info': { code: 0, data: { title: '旧标题', intro: '旧简介', cover: 'http://i0.hdslb.com/f.jpg', attr: 0, fav_state: 1 } },
        '/x/v3/fav/folder/edit': { code: 0, data: {} },
        '/x/v3/fav/folder/fav': { code: 0, data: {} },
        '/x/v3/fav/folder/unfav': { code: 0, data: {} },
        '/x/player/pagelist': { code: 0, data: [{ cid: 111 }] },
        '/x/player/wbi/playurl': (u) => {
          const qn = Number(u.searchParams.get('qn'));
          return qn === 64 ? { code: 0, data: {} } : { code: 0, data: { durl: [{ url: 'https://cn.bilivideo.com/v32.mp4' }] } };
        },
      },
    });
    const list = await x.s.details(['BV1xx', 'BV1xx:222']);
    assert.equal(list.length, 2);
    assert.equal(list[0].id, 'BV1xx:111');
    assert.equal(list[1].title, 'P2 第二P');
    assert.equal((await x.s.track('BV1xx:222')).duration, 180000);
    assert.deepEqual(plain(await x.s.playlistInfo('fav:10')), { name: '旧标题', cover: 'https://i0.hdslb.com/f.jpg', desc: '旧简介' });
    await x.s.updatePlaylist('fav:10', { name: '新标题' });
    const editReq = x.log.find((l) => l.path === '/x/v3/fav/folder/edit');
    assert.equal(editReq.form.title, '新标题');
    assert.equal(editReq.form.intro, '旧简介');
    assert.equal(editReq.form.csrf, 'CSRF1');
    assert.equal(await x.s.playlistSubscribed('fav:10'), true);
    await x.s.subscribePlaylist('fav:10', true);
    await x.s.subscribePlaylist('fav:10', false);
    assert.equal(await x.s.mvUrl('BV1xx'), 'https://cn.bilivideo.com/v32.mp4');

    const exp = plain(x.s.exportCredentials());
    assert.equal(exp.format, 'bili-v1');
    const y = loadPlugin('bilibili.js', { store: { buvid: { b3: 'B3', b4: 'B4' } }, replies: { '/x/web-interface/nav': NAV_OK } });
    assert.deepEqual(plain(y.s.importCredentials(exp)), { ok: true });
    assert.deepEqual(plain(await y.s.verifyCredentials()), { ok: true });
    assert.equal(y.s.importCredentials({ format: 'bili-v1', cred: {} }).ok, false);
  },

  async '酷狗：details / deletePlaylist / playlistInfo / 凭证导入导出'() {
    const x = loadPlugin('kugou.js', {
      store: { dfid: 'DF1', cred: { appid: 3116, userid: 12345, token: 'TK1', nick: '甲' } },
      replies: {
        '/kmr/v2/audio': {
          status: 1, error_code: 0,
          data: [{
            base: { album_audio_id: 99, album_id: 88, audio_name: '晴天', author_name: '周杰伦', privilege: 0 },
            audio_info: { hash_128: 'ABCD1234', duration_128: 269000 },
            album_info: { album_name: '叶惠美', cover: 'http://imge.kugou.com/{size}/a.jpg' },
            authors: [{ author_id: 7, author_name: '周杰伦' }],
          }],
        },
        '/v7/get_all_list': { status: 1, error_code: 0, data: { info: [{ global_collection_id: 'gid_1', listid: 42, name: '我的歌单', count: 5, list_create_userid: 12345 }] } },
        '/v3/get_list_info': { status: 1, error_code: 0, data: [{ name: '我的歌单', pic: 'http://imge.kugou.com/{size}/p.jpg', intro: '简介' }] },
        '/cloudlist.service/v4/delete_list': { status: 1, error_code: 0 },
        '/v3/get_my_info': { status: 1, data: { nickname: '甲' } },
      },
    });
    const ts = await x.s.details(['abcd1234:99:88']);
    assert.equal(ts.length, 1);
    assert.equal(ts[0].title, '晴天');
    assert.equal((await x.s.track('abcd1234:99:88')).album, '叶惠美');
    assert.deepEqual(plain(await x.s.playlistInfo('gid_1')), { name: '我的歌单', cover: 'https://imge.kugou.com/480/p.jpg', desc: '简介' });
    await x.s.deletePlaylist('gid_1');
    assert.equal(x.log.some((l) => l.path === '/cloudlist.service/v4/delete_list' && l.body.listid === 42), true);
    const exp = plain(x.s.exportCredentials());
    assert.equal(exp.format, 'kg-v1');
    assert.deepEqual(plain(await x.s.verifyCredentials()), { ok: true });
    const y = loadPlugin('kugou.js', { store: { dfid: 'DF1' }, replies: { '/v3/get_my_info': { status: 0, error_code: 20018 } } });
    assert.deepEqual(plain(y.s.importCredentials(exp)), { ok: true });
    assert.deepEqual(plain(await y.s.verifyCredentials()), { ok: false, reason: 'expired' });
  },

  async '稍后再听：保留扩展字段、快切不误删、听满阈值移出、整理模式分页'() {
    let now = 1_700_000_000_000;
    const x = loadPlugin('later.js', { clock: () => now, store: { opt: { autoRemove: true } } });
    await x.s.onAction('add', {
      track: { id: 'dav:1', title: '曲一', artist: '歌手', album: '专', duration: 180000, cover: 'c', artists: [{ id: 'a1', name: '歌手' }], albumId: 'al1', src: 'dav://1', vip: true, source: 'dav' },
    });
    assert.equal(x.kv.list[0].src, 'dav://1');
    assert.equal(x.kv.list[0].albumId, 'al1');
    assert.equal(x.kv.list[0].artists[0].id, 'a1');
    // 播放 5 秒就快速切歌：不应移除
    x.s.onTrackChange({ id: 'dav:1', duration: 180000 });
    now += 5000;
    x.s.onTrackChange({ id: 'other:2', duration: 180000 });
    assert.equal(x.kv.list.length, 1, '快切 5 秒不应误删');
    // 回到该曲并听满 35 秒：应移出
    x.s.onTrackChange({ id: 'dav:1', duration: 180000 });
    now += 35000;
    x.s.onTrackChange({ id: 'other:3', duration: 180000 });
    assert.equal(x.kv.list.length, 0, '听满 30 秒后切歌应自动移出');
    // 整理模式超过 50 首应分页
    x.kv.list = Array.from({ length: 80 }, (_, i) => ({ id: 't' + i, title: '曲' + i, artist: 'A', duration: 1000 }));
    await x.s.onAction('edit');
    let tree = x.s.render();
    assert.equal(tree.children[2].children.length, 50);
    assert.match(JSON.stringify(tree), /显示更多（剩余 30 首）/);
    await x.s.onAction('more');
    tree = x.s.render();
    assert.equal(tree.children[2].children.length, 80);
  },

  async '歌词翻译：Claude 使用标准 Messages API 请求头与有效模型'() {
    const x = loadPlugin('lyric_translate.js', {
      store: { cfg: { engine: 'claude', claude: { apiKey: 'sk-ant-test' } } },
      replies: {
        '/v1/messages': { content: [{ type: 'text', text: '{"t":["你好世界"]}' }] },
      },
    });
    const out = await x.s.transformLyric({ title: 'Hello' }, { lrc: '[00:01.00]Hello world' });
    assert.equal(out.tr, '[00:01.000]你好世界');
    const req = x.log[0];
    assert.equal(req.headers['anthropic-version'], '2023-06-01');
    assert.equal(req.headers['anthropic-beta'], undefined);
    assert.equal(req.body.fallbacks, undefined);
    assert.equal(req.body.output_config, undefined);
    assert.ok(/^claude-sonnet-4-5/.test(req.body.model), '默认模型应为真实存在的 Claude 模型');
  },
};

for (const [name, fn] of Object.entries(tests)) {
  await fn();
  console.log('ok', name);
}
console.log('ALL OK (' + Object.keys(tests).length + ')');
