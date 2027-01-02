#!/usr/bin/env node
// 全生态插件单测：B站关系与独立会员会话、酷狗歌单/评论写操作、SoundCloud 搜索与播放、DLNA 设备解析与投放
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';

const plain = (v) => JSON.parse(JSON.stringify(v));

function loadPlugin(file, { replies = {}, store = {}, lan = {}, remote = {} } = {}) {
  const log = [];
  const kv = { ...store };
  let registered = null;
  const nk = {
    register(s) { registered = s; },
    registerFeature(f) { registered = f; },
    log() {},
    md5: (s) => crypto.createHash('md5').update(String(s)).digest('hex'),
    base64: { encode: (s) => Buffer.from(s).toString('base64'), decode: (s) => Buffer.from(s, 'base64').toString() },
    store: { get: (k) => (k in kv ? plain(kv[k]) : null), set: (k, v) => { if (v === null) delete kv[k]; else kv[k] = plain(v); } },
    ui: { refresh() {}, toast() {} },
    host: { has: () => true, level: () => 3, lang: 'zh-CN' },
    player: { state: () => ({ playing: false, queue: [], index: 0 }), playTracks() {} },
    lan: Object.assign({ discover: async () => [], serve: async () => ({ url: 'http://192.168.1.2:8080/a.mp3', mime: 'audio/mpeg', size: 100 }), stop() {}, stats: () => ({ served: 1 }) }, lan),
    remote: Object.assign({ publish() {}, update() {}, close() {} }, remote),
    async http(o) {
      const u = new URL(o.url);
      const entry = { method: o.method || 'GET', url: o.url, path: u.pathname, query: Object.fromEntries(u.searchParams), form: o.form || null, body: o.body || null, headers: o.headers || {} };
      log.push(entry);
      const hit = replies[o.url] ?? replies[u.pathname] ?? replies[u.host + u.pathname];
      if (hit === undefined) throw new Error('测试未配置接口：' + o.url);
      const d = typeof hit === 'function' ? hit(u, o, entry) : hit;
      if (typeof d === 'string') return { status: 200, headers: {}, cookies: () => ({}), body: d, json: () => JSON.parse(d) };
      const status = (d && d.__status) || 200;
      const body = d && d.__body !== undefined ? d.__body : JSON.stringify(d);
      const ck = (d && d.__cookies) || {};
      return { status, headers: {}, cookies: () => ck, body, json: () => plain(d) };
    },
  };
  const ctx = { nk, console, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(new URL('./' + file, import.meta.url), 'utf8'), ctx);
  return { s: registered, log, kv };
}

const tests = {
  async 'B站：关注与粉丝列表 + 独立大会员会话取 Hi-Res FLAC + 独立扫码不覆盖主号'() {
    const x = loadPlugin('bilibili.js', {
      store: { buvid: { b3: 'B3', b4: 'B4' }, uid: '10086', cred: { SESSDATA: 'MAIN_SESS', bili_jct: 'C1', DedeUserID: '10086' } },
      replies: {
        '/x/web-interface/nav': (u, o) => {
          const isVip = String((o.headers || {}).Cookie || '').includes('VIP_SESS');
          return {
            code: 0,
            data: {
              isLogin: true, mid: isVip ? 20001 : 10086, uname: isVip ? '大会员号' : '主账号', face: 'https://i0.hdslb.com/a.jpg',
              wbi_img: { img_url: 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', sub_url: 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png' },
            },
          };
        },
        '/x/relation/followings': { code: 0, data: { total: 2, list: [{ mid: 301, uname: '关注甲', face: 'http://p/1.jpg', sign: 'hi' }] } },
        '/x/relation/followers': { code: 0, data: { total: 1, list: [{ mid: 401, uname: '粉丝乙', face: 'http://p/2.jpg', sign: 'yo' }] } },
        '/x/player/pagelist': { code: 0, data: [{ cid: 999 }] },
        '/x/player/wbi/playurl': (u, o) => {
          const isVip = String((o.headers || {}).Cookie || '').includes('VIP_SESS');
          return {
            code: 0,
            data: {
              dash: isVip
                ? { flac: { audio: { baseUrl: 'https://cdn.bili/hires.flac', bandwidth: 1200000 } }, audio: [{ id: 30280, baseUrl: 'https://cdn.bili/192.m4a', bandwidth: 192000 }] }
                : { audio: [{ id: 30280, baseUrl: 'https://cdn.bili/192.m4a', bandwidth: 192000 }] },
            },
          };
        },
        '/x/passport-login/web/qrcode/poll': { code: 0, data: { code: 0, url: 'https://www.bilibili.com/?SESSDATA=VIP_NEW&bili_jct=J2&DedeUserID=20001' } },
      },
    });
    const fl = await x.s.userFollows('10086', 0, 30);
    assert.equal(fl.items[0].name, '关注甲');
    const fa = await x.s.userFans('10086', 0, 30);
    assert.equal(fa.items[0].name, '粉丝乙');

    const primary = await x.s.stream('BV1test', 3);
    assert.equal(primary.restriction, 'quality');
    const vip = await x.s.resolvePlayback('BV1test', 3, primary, { credential: { cookie: 'SESSDATA=VIP_SESS' } });
    assert.equal(vip.status, 'ok');
    assert.equal(vip.ext, 'flac');
    const prof = await x.s.sessionProfile({ credential: { cookie: 'SESSDATA=VIP_SESS' } });
    assert.equal(prof.name, '大会员号');

    const chk = await x.s.loginCheck('qrkey', { slot: 'vip' });
    assert.equal(chk.state, 'done');
    assert.match(chk.credential.cookie, /SESSDATA=VIP_NEW/);
    assert.equal(x.kv.cred.SESSDATA, 'MAIN_SESS', '独立会话扫码不得覆盖主账号凭证');
  },

  async '酷狗：改歌单信息、收藏/取消收藏歌单与评论点赞/发表'() {
    const x = loadPlugin('kugou.js', {
      store: { cred: { userid: 888, token: 'tok', nick: '酷狗友' }, dfid: 'dfid_test' },
      replies: {
        '/v7/get_all_list': { status: 1, data: { info: [{ global_collection_id: 'gid1', listid: 12, name: '我的单', list_create_userid: 888 }, { global_collection_id: 'gid2', listid: 19, name: '收藏单', list_create_userid: 999 }] } },
        '/cloudlist.service/v4/update_list': { status: 1, data: {} },
        '/v3/get_list_info': { status: 1, data: [{ name: '别人歌单', intro: '简介' }] },
        '/cloudlist.service/v5/add_list': { status: 1, data: { listid: 21 } },
        '/cloudlist.service/v4/delete_list': { status: 1, data: {} },
        '/mcomment/v1/add_like': { status: 1 },
        '/mcomment/v1/add_comment': { status: 1 },
        '/mcomment/v1/add_reply': { status: 1 },
      },
    });
    await x.s.updatePlaylist('gid1', { name: '改名后', desc: '新简介' });
    assert.ok(x.log.some((l) => l.path === '/cloudlist.service/v4/update_list'));
    assert.equal(await x.s.playlistSubscribed('gid2'), true);
    assert.equal(await x.s.playlistSubscribed('gid1'), false);
    await x.s.subscribePlaylist('gid3', true);
    assert.ok(x.log.some((l) => l.path === '/cloudlist.service/v5/add_list'));
    await x.s.subscribePlaylist('gid3', false);
    assert.ok(x.log.some((l) => l.path === '/cloudlist.service/v4/delete_list'));
    await x.s.commentLike('abc:500:1', 99, true);
    await x.s.commentPost('abc:500:1', '好听');
    await x.s.commentPost('abc:500:1', '赞同', 99);
    assert.ok(x.log.some((l) => l.path === '/mcomment/v1/add_like'));
    assert.ok(x.log.some((l) => l.path === '/mcomment/v1/add_comment'));
    assert.ok(x.log.some((l) => l.path === '/mcomment/v1/add_reply'));
  },

  async 'SoundCloud：提取 client_id、搜索单曲与解析直链流'() {
    const x = loadPlugin('soundcloud.js', {
      replies: {
        'https://soundcloud.com': '<script src="https://a-v2.sndcdn.com/assets/0-abc.js"></script>',
        'https://a-v2.sndcdn.com/assets/0-abc.js': 'var x={client_id:"ScTestClientId1234567890abcd"};',
        '/search/tracks': {
          collection: [{
            id: 777, title: 'Midnight', duration: 200000, artwork_url: 'https://i1.sndcdn.com/art-large.jpg',
            user: { id: 12, username: 'DJ Neko' },
          }],
        },
        '/tracks/777': {
          id: 777, title: 'Midnight', duration: 200000,
          media: { transcodings: [{ format: { protocol: 'progressive', mime_type: 'audio/mpeg' }, url: 'https://api-v2.soundcloud.com/media/777/stream' }] },
        },
        '/media/777/stream': { url: 'https://cf-media.sndcdn.com/777.mp3' },
      },
    });
    const list = await x.s.search('Midnight', 'track', 1);
    assert.equal(list.length, 1);
    assert.equal(list[0].title, 'Midnight');
    const st = await x.s.stream('777', 2);
    assert.equal(st.url, 'https://cf-media.sndcdn.com/777.mp3');
  },

  async 'DLNA 投放：解析 MediaRenderer 设备描述 XML 并执行扫描'() {
    const xml = `<?xml version="1.0"?>
      <root><device>
        <friendlyName>客厅音箱</friendlyName>
        <modelName>NekoBox</modelName>
        <serviceList>
          <service>
            <serviceType>urn:schemas-upnp-org:service:AVTransport:1</serviceType>
            <controlURL>/upnp/control/avt</controlURL>
          </service>
        </serviceList>
      </device></root>`;
    const x = loadPlugin('dlna_cast.js', {
      lan: { discover: async () => [{ location: 'http://192.168.1.9:8200/desc.xml' }] },
      replies: { 'http://192.168.1.9:8200/desc.xml': xml },
    });
    const view = await x.s.onAction('scan');
    assert.ok(view !== undefined);
    const ui = await x.s.render();
    assert.match(JSON.stringify(ui), /客厅音箱/);
  },

  async 'QQ 音乐：关注/取关用户与个人资料详情'() {
    const calls = [];
    const x = loadPlugin('qqmusic.js', {
      store: { cred: { id: '123456', key: 'qmkey', type: 2, euin: 'eu_self', nick: '旧昵称', avatar: 'https://q/a.jpg' } },
      replies: {
        '/cgi-bin/musicu.fcg': (u, o) => {
          const body = o.json || JSON.parse(o.body || '{}');
          const req = body.req_0 || body.req || Object.values(body).find((v) => v && v.module);
          calls.push(req);
          return { code: 0, req_0: { code: 0, data: {} } };
        },
        '/rsc/fcgi-bin/fcg_get_profile_homepage.fcg': {
          code: 0,
          data: {
            creator: { nick: 'QQ音乐友', headpic: 'http://q/new.jpg', signature: '听歌中', backpic: { picurl: 'http://q/bg.jpg' } },
          },
        },
      },
    });
    await x.s.followUser('eu_target', true);
    await x.s.followUser('eu_target', false);
    assert.ok(calls.some((c) => c && c.module === 'music.sociality.RelationWriteSvr' && c.method === 'Follow'));
    assert.ok(calls.some((c) => c && c.module === 'music.sociality.RelationWriteSvr' && c.method === 'UnFollow'));
    const prof = await x.s.profileInfo();
    assert.equal(prof.name, 'QQ音乐友');
    assert.equal(prof.signature, '听歌中');
    assert.equal(prof.avatar, 'https://q/new.jpg');
  },
};

let fail = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    await fn();
    console.log('✓', name);
  } catch (e) {
    fail++;
    console.error('✗', name, '\n ', e && e.stack || e);
  }
}
if (fail) process.exit(1);
console.log(`\n${Object.keys(tests).length} / ${Object.keys(tests).length} ecosystem tests passed`);
