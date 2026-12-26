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
};
for (plugin of ['netease.js', 'netease_beta.js']) for (const [name, fn] of Object.entries(tests)) { await fn(); console.log('ok', plugin, name); }
