// @id netease
// @name 网易云音乐
// @name:en NetEase Cloud Music
// @name:ja NetEase Cloud Music
// @type source
// @version 2.9.0
// @minHost 0.7.1
// @permissions network, storage
// @playbackSession vip
// @replaces netease_beta
// @author NEKOPLAY
// @desc 网易云音源：搜索、逐字歌词、日推（含风格日推）、私人 FM（可选电台模式）与心动模式
// @desc:en NetEase source: search, word-by-word lyrics, daily picks (with style picks), personal FM (with radio modes) and heartbeat mode
// @desc:ja NetEase の音源：検索、逐語歌詞、デイリーおすすめ（スタイル別あり）、パーソナル FM（ラジオモード選択可）、ハートビートモード
// @details 单曲 / 专辑 / 歌手 / 歌单 / 用户 / 歌词搜索
// @details 逐字歌词与翻译，每日推荐、私人 FM、歌单广场、排行榜
// @details 评论与楼中楼、MV、电台、云盘
// @details 两条接口：默认模拟手机客户端，连不上、被拦或给的音质偏低时自动换网页接口
// @details 登录账号和会员账号分开设：登录账号管歌单、喜欢、私信，会员账号管取歌，各自能指定只走哪条接口（设置 → 播放 → 账号和接口）
// @details 会员歌能放整首就放整首，放不了整首时放试听片段；试听不会缓存，也不能下载
// @details 会员账号默认沿用登录账号；也可以单独扫码登录一个会员号，登录账号放不了、或者给的音质偏低的歌用它来在线播放，凭证存在系统密钥库
// @details 尝鲜：账号最近播放、上传到云盘、副歌标记、动态封面、私信（看过的会告诉网易云，官方号收在一个文件夹里；在 设置 → 尝鲜功能 里打开，要新版 NEKOPLAY）
// @details 扫码登录后同步歌单、喜欢与个人主页，看用户的关注和粉丝，改自己的头像、昵称、性别、生日、地区和简介
// @details 给「一起听」插件转发房间接口；登录信息只留在这个插件里，不会传给别的插件
// @screenshots screenshots/netease-1.jpg
// @api 4
// @search track,album,artist,playlist,user,lyric
//
// 默认模拟手机客户端（eapi），不行时换网页接口（weapi），见「走哪条接口」。为了兼容老数据，网易云的 id 在本体里不加插件前缀。
// 原来的网易云音乐 Beta（netease_beta）已经并进这里。

const VERSION = '2.8.1';
const NONCE = '0CoJUm6Qyw8W8jud', IV = '0102030405060708';
// 固定会话密钥：encSecKey 只要和 AES 密钥配套即可，省掉每次的 RSA 运算
const SEC_KEY = 'nK7qPz3Wm9XvL2tR';
const ENC_SEC_KEY = '1b217eb9ffc597dcfbaae9a3c0fd2d56f1fa7fdd06f386c789714b426cd102041d4c883ea4ea82439e1aa9d453326b835904a61fbfab07b1266ec5dbda413220e8fe269c0035d839f02187d83dd4803437bf0af13ead1eba669df755a143fbfdd1cb9c1ba709885fd4d388ae586dac2108c6cbeae6b25098afaa44cd6e82eed2';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';
const EAPI_KEY = 'e82ckenh8dichen8', EAPI_SEP = '-36cd479b6b5-';
// 模拟的手机客户端：支持 9.6.48（新版）与 9.0.50（旧版）切换
const APP_V1 = { os: 'android', appver: '9.0.50', versioncode: '9000050', osver: '14', mobilename: 'Pixel 8', channel: 'official' };
const APP_UA_V1 = 'NeteaseMusic/9.0.50.240328181205(9000050);Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP1A.240305.019.A1)';
const APP_V2 = { os: 'android', appver: '9.6.48', versioncode: '9006048', osver: '14', mobilename: 'Pixel 8', channel: 'official' };
const APP_UA_V2 = 'NeteaseMusic/9.6.48.261201120000(9006048);Dalvik/2.1.0 (Linux; U; Android 14; Pixel 8 Build/AP1A.240305.019.A1)';
const APP = APP_V2, APP_UA = APP_UA_V2;
const API_VERS = [
  { value: 'auto', label: '自动（优先新版 9.6.48）' },
  { value: 'v2', label: '新版（9.6.48）' },
  { value: 'v1', label: '旧版（兼容）' },
];
const apiVerMode = () => { const v = nk.store.get('apiVer'); return v === 'v2' || v === 'v1' ? v : 'auto'; };
const setApiVerMode = (m) => nk.store.set('apiVer', m === 'v2' || m === 'v1' ? m : 'auto');
const curApp = () => (apiVerMode() === 'v1' ? APP_V1 : APP_V2);
const curAppUa = () => (apiVerMode() === 'v1' ? APP_UA_V1 : APP_UA_V2);
const LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'], TIERS = ['标准', '较高', '极高', '无损', 'Hi-Res'];
const AUTH_KEYS = ['MUSIC_U', '__csrf', 'MUSIC_A_T', 'MUSIC_R_T', 'NMTID'];

// ---------- 发请求 ----------
const cookie = () => nk.store.get('cookie') || '';
const loggedIn = () => cookie().includes('MUSIC_U');
const cookieOf = (ck, k) => (new RegExp('(?:^|;\\s*)' + k + '=([^;\\s]+)').exec(ck) || [])[1] || '';
/** 从一段 Cookie / Set-Cookie 文本里只留登录要用的几项；没有 MUSIC_U 返回空串 */
function authCookie(text) {
  const m = {}; let x; const re = /(MUSIC_U|__csrf|MUSIC_A_T|MUSIC_R_T|NMTID)=([^;,\s]+)/g;
  while ((x = re.exec(String(text || '')))) m[x[1]] = x[2];
  return m.MUSIC_U ? AUTH_KEYS.filter((k) => m[k]).map((k) => k + '=' + m[k]).join('; ') : '';
}
const b64hex = (s) => {
  const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '', n = 0, bits = 0;
  for (const ch of s) { const v = T.indexOf(ch); if (v < 0) break; n = (n << 6) | v; bits += 6; if (bits >= 8) { bits -= 8; out += ((n >> bits) & 255).toString(16).padStart(2, '0'); n &= (1 << bits) - 1; } }
  return out.toUpperCase();
};
/** 设备号：平时用本机存的随机数；独立播放会话读不到本机存储，按它的凭证算，免得每放一首歌都像换了一台手机 */
function deviceId(ck, own) {
  if (own) return nk.md5('nekoplay' + (ck || Math.random()));
  let d = nk.store.get('deviceId');
  if (!d) { d = nk.md5('nekoplay' + Date.now() + Math.random()); nk.store.set('deviceId', d); }
  return d;
}
/** 客户端接口（eapi）：手机 App 用的那一套，登录信息放在请求数据的 header 里 */
function eapiReq(rel, data, ck, own, host) {
  const path = '/api/' + rel, now = Date.now();
  const header = Object.assign({}, curApp(), {
    deviceId: deviceId(ck, own), buildver: String(now).slice(0, 10), resolution: '1920x1080', __csrf: cookieOf(ck, '__csrf'),
    requestId: now + '_' + String(Math.floor(Math.random() * 1000)).padStart(4, '0'),
  });
  for (const k of ['MUSIC_U', 'NMTID']) { const v = cookieOf(ck, k); if (v) header[k] = v; }
  const text = JSON.stringify(Object.assign({}, data, { header: JSON.stringify(header), e_r: false }));
  const plain = [path, text, nk.md5('nobody' + path + 'use' + text + 'md5forencrypt')].join(EAPI_SEP);
  return {
    url: (host ? 'https://' + host : 'https://interface.music.163.com') + '/eapi/' + rel, form: { params: b64hex(nk.aes({ data: plain, key: EAPI_KEY, mode: 'ecb' })) },
    headers: { 'User-Agent': curAppUa(), Cookie: Object.keys(header).map((k) => encodeURIComponent(k) + '=' + encodeURIComponent(header[k])).join('; ') },
  };
}
/** 网页接口（weapi）：music.163.com 网页用的那一套 */
function weapiReq(rel, data, ck) {
  const csrf = cookieOf(ck, '__csrf'), text = JSON.stringify(Object.assign({}, data, { csrf_token: csrf }));
  return {
    url: `https://music.163.com/weapi/${rel}?csrf_token=${csrf}`, form: { params: nk.aes({ data: nk.aes({ data: text, key: NONCE, iv: IV }), key: SEC_KEY, iv: IV }), encSecKey: ENC_SEC_KEY },
    headers: { Referer: 'https://music.163.com/', Origin: 'https://music.163.com', 'User-Agent': UA, Cookie: 'os=pc; appver=2.7.1.198277; ' + ck },
  };
}
/**
 * 走指定的一条发一次，不判断返回码：{ j, setCookie, now, ch }，now 是响应头里的服务器时间（毫秒，拿不到是 0）。
 * o.cookie：独立播放会话自己的 Cookie；o.app = { rel, data, host }：客户端接口上写法不一样的地方
 */
async function send(ch, rel, data, o) {
  o = o || {};
  const own = o.cookie !== undefined, ck = own ? o.cookie : cookie(), app = o.app || {};
  const req = ch === 'eapi' ? eapiReq(app.rel || rel, Object.assign({}, data, app.data), ck, own, app.host) : weapiReq(rel, data || {}, ck);
  if (o.timeout) req.timeout = o.timeout;
  const r = await nk.http(req);
  const fail = (why, msg) => Object.assign(new Error(msg), { why });
  if (r.status !== 200) throw fail(r.status >= 500 ? 'net' : 'page', '网易云服务返回 ' + r.status);
  let j; try { j = r.json(); } catch (e) { j = null; }
  if (!j || typeof j !== 'object') throw fail('page', '网易云返回的不是 JSON（可能被风控）');
  const h = r.headers || {}, t = Date.parse((h.date || [])[0] || '');
  return { j, setCookie: h['set-cookie'] || [], now: t > 0 ? t : 0, ch };
}

// ---------- 走哪条接口 ----------
// 自动：先走客户端接口，不行悄悄换到网页接口。两条后面是同一批数据，路径和参数一样，不一样的写在各处的 app 里。
//   读数据：没连上、返回的不是数据、被风控、返回码不对、少了要用的字段，都换另一条再试一次。
//   改数据（write）：只发一次。换一条重发可能做两遍，所以这次报错，记下来，下次点的时候走另一条。
// 换过之后要歇一阵再回去试，越试不通歇得越久；被风控拦下的，歇够之前不再发。
const NAMES = { eapi: '客户端接口', weapi: '网页接口' };
const WHY = { net: '没连上', page: '返回的不是数据', risk: '被风控拦截', reply: '返回不对', low: '给的音质偏低' };
/** 歇多久（分钟）：第一次、最多（避免短暂波动或代理切换导致长久拉黑） */
const REST = { net: [1, 10], page: [1, 10], risk: [2, 15], reply: [5, 60], low: [10, 60] };
const codeOf = (j) => Number(j.code === undefined ? 200 : j.code);
const isRisk = (c) => c === -460 || c === -462;
const riskError = (c) => Object.assign(new Error('被网易云风控拦截' + (c ? '（' + c + '）' : '') + '，稍后再试'), { why: 'risk' });
/** 路径里的编号换成 *，歇着的记录和排查信息里都不留具体是哪首歌、哪个人 */
const pathKey = (rel) => rel.replace(/(^|[/_])\d{2,}(?=\/|$)/g, '$1*');
const STREAM = 'song/enhance/player/url/v1';
const LANES = [{ value: 'auto', label: '自动' }, { value: 'eapi', label: NAMES.eapi }, { value: 'weapi', label: NAMES.weapi }];
const laneMode = (m) => (m === 'eapi' || m === 'weapi' ? m : 'auto');
/**
 * 一套走线：选了哪条、歇着哪些、换过几次，各套分开记，一套断了不影响另一套。
 * keys 是存到本机的三个键（选的哪条、歇着的、换过的记录）；不给就只记在内存里。main 是主要的那个路径，显示「现在走哪条」时也看它
 */
function laneSet(name, keys, main) {
  const load = (i) => (keys ? nk.store.get(keys[i]) : null), save = (i, v) => { if (keys) nk.store.set(keys[i], v); };
  /** 歇着的：{ 'eapi': 整条, 'eapi 路径': 只这个路径 } → { until, n, why } */
  let rest = null, given = 'auto';
  const all = () => rest || (rest = load(1) || {});
  const blocked = (w) => w !== 'reply' && w !== 'low';
  const g = {
    name,
    mode: () => (keys ? laneMode(load(0)) : given),
    setMode(m) { if (keys) save(0, laneMode(m)); else given = laneMode(m); },
    resting(id) { const x = all()[id]; return x && x.until > Date.now() ? x : null; },
    /** 现在歇着的编号，或者整条歇着的几条（交给单独登录的会员账号，免得它再去碰刚断了的） */
    rests: () => Object.keys(all()).filter(g.resting),
    hint: () => ({ mode: g.mode(), rest: Object.fromEntries(['eapi', 'weapi'].filter(g.resting).map((ch) => [ch, rest[ch]])) }),
    adopt(h) { g.setMode(h && h.mode); rest = Object.assign({}, h && h.rest); },
    why: (id) => WHY[rest[id].why], until: (id) => rest[id].until,
    save() {
      const ids = Object.keys(rest).sort((a, b) => rest[b].until - rest[a].until);
      for (const id of ids) if (ids.indexOf(id) >= 60 || rest[id].until < Date.now() - 864e5) delete rest[id];
      save(1, rest);
    },
    take(id, why) {
      if (g.resting(id)) return;   // 几个请求一起失败只算一次
      const old = rest[id], n = old && old.why === why ? Math.min(old.n + 1, 12) : 1, [first, max] = REST[why];
      rest[id] = { until: Date.now() + Math.min(first * 2 ** (n - 1), max) * 60000, n, why };
      g.save();
    },
    /** 这条好了，把记着的清掉。音质偏低的不在这里清：接口答应了不等于给够了，由取歌那边看过档位再说（quality） */
    worked(ch, key, quality) {
      let hit = false;
      for (const id of [ch, ch + ' ' + key]) if (!g.resting(id) && rest[id] && (quality || rest[id].why !== 'low')) { delete rest[id]; hit = true; }
      if (hit) g.save();
    },
    /** 自动时现在为什么没走客户端接口：歇着的那一项，没有就是 null */
    off: () => (g.mode() !== 'auto' ? null : g.resting('eapi') || (main ? g.resting('eapi ' + main) : null)),
    now: () => (g.mode() !== 'auto' ? g.mode() : g.off() ? 'weapi' : 'eapi'),
    /** 换接口的记录：进本体的调试日志，也留最近 30 条给「复制排查信息」 */
    log: () => load(2) || [],
    noteSwitch(key, from, to, why) {
      nk.log('接口切换', name, key, NAMES[from] + ' → ' + NAMES[to], WHY[why]);
      save(2, [{ at: Date.now(), key, from, to, why }].concat(g.log()).slice(0, 30));
    },
    /** 这次能走的，按先后排；整条或这个路径歇着的往后放，这个路径被风控拦过的不走 */
    order(key, o) {
      const one = o.only || (g.mode() !== 'auto' ? g.mode() : '');
      const list = one ? [one] : o.web ? ['weapi', 'eapi'] : ['eapi', 'weapi'];
      const cost = (ch) => (one ? 0 : (g.resting(ch) ? 2 : 0) + (g.resting(ch + ' ' + key) ? 1 : 0));
      return list.filter((ch) => { const x = g.resting(ch + ' ' + key); return !(x && x.why === 'risk'); }).sort((a, b) => cost(a) - cost(b));
    },
    restFor(ch, key, why) {
      if (why === 'net') return g.take(ch, 'net');
      g.take(ch + ' ' + key, why);
      // 好几个路径都被拦，多半是整条被盯上了：先换到另一条
      if (blocked(why) && Object.keys(rest).filter((id) => id.startsWith(ch + ' ') && blocked(rest[id].why) && g.resting(id)).length >= 3) g.take(ch, why);
    },
  };
  return g;
}
/** 登录账号：歌单、喜欢、私信这些 */
const loginLanes = laneSet('登录账号', ['transport', 'route', 'routeLog']);
/** 会员账号：只管取歌的播放和下载地址 */
const playLanes = laneSet('会员账号', ['playTransport', 'playRoute', 'playRouteLog'], STREAM);
/** 单独登录的会员账号：在读不到本机存储的独立环境里跑，选了哪条由 stream 交过来，只记在内存里 */
const vipLanes = laneSet('会员账号', null, STREAM);
const lanesFor = (o) => (o.cookie !== undefined ? vipLanes : o.play ? playLanes : loginLanes);
/**
 * 发一个请求，返回 send 的结果（返回码由调用的地方看）。
 * o.write 改数据，只发一次；o.web 没有公开的手机端写法，自动时先走网页接口；o.only 只有这一条有；
 * o.play 取歌，走会员账号那一套；o.ok(j) 怎样才算拿到了；o.fine 这几个返回码也是正常答复；o.both 要两条都答过才算数
 */
async function call(rel, data, o) {
  o = o || {};
  const g = lanesFor(o), key = pathKey(rel), order = g.order(key, o), auto = !o.only && g.mode() === 'auto';
  if (!order.length) {
    const x = g.resting((o.only || (auto ? 'weapi' : g.mode())) + ' ' + key);
    throw Object.assign(riskError(), { message: '被网易云风控拦截，' + Math.max(1, Math.ceil(((x ? x.until : 0) - Date.now()) / 60000)) + ' 分钟后再试' });
  }
  const good = (j) => { const c = codeOf(j); return (c === 200 || (o.fine || []).includes(c)) && (!o.ok || o.ok(j)); };
  const tries = o.write ? order.slice(0, 1) : order;
  let first = null;
  for (let i = 0; i < tries.length; i++) {
    const ch = tries[i], t = { ch, r: null, e: null, why: '' };
    try {
      t.r = await send(ch, rel, data, i + 1 < tries.length ? Object.assign({ timeout: 8 }, o) : o);
      if (isRisk(codeOf(t.r.j))) { t.why = 'risk'; t.e = riskError(codeOf(t.r.j)); t.r = null; } else if (!good(t.r.j)) t.why = 'reply';
    } catch (e) { if (e.code === 'permission') throw e; t.e = e; t.why = e.why || 'net'; }
    if (!t.why) {
      if (first) { if (first.why !== 'risk') g.restFor(first.ch, key, first.why); g.noteSwitch(key, first.ch, ch, first.why); }
      g.worked(ch, key);
      return t.r;
    }
    if (t.why === 'risk') g.restFor(ch, key, 'risk');
    if (i + 1 < tries.length) { first = t; continue; }
    // 到这里是都没成。只发一次的：记下来，下次走另一条；没登录换哪条都一样，不记
    if (!first) {
      if (auto && t.why !== 'risk' && !(t.r && codeOf(t.r.j) === 301)) g.restFor(ch, key, t.why);
      if (t.r) return t.r;
      throw t.e;
    }
    // 前一条压根没答、这一条答了，说明是前一条的问题
    if (t.r && !first.r) { if (first.why !== 'risk') g.restFor(first.ch, key, first.why); g.noteSwitch(key, first.ch, ch, first.why); }
    if (t.r && !(first.r && codeOf(first.r.j) === 200 && codeOf(t.r.j) !== 200)) return t.r;
    if (first.r && !o.both) return first.r;
    if (first.why === 'risk' || t.why === 'risk') throw first.why === 'risk' ? first.e : t.e;
    throw new Error('网络错误：客户端接口和网页接口都没连上（' + String((t.e || first.e).message || '').replace(/^网络(错误|超时)：/, '') + '）');
  }
}
/** 发请求并检查返回码，不对就抛看得懂的错误。o 写成字符串（'songs'、'data.dailySongs'）表示返回里要有这个字段才算拿到 */
async function api(rel, data, o) {
  if (typeof o === 'string') { const path = o.split('.'); o = { ok: (j) => path.reduce((v, k) => (v == null ? v : v[k]), j) != null }; }
  const { j } = await call(rel, data, o), c = codeOf(j);
  if (c === 301) throw new Error('请先登录网易云');
  if (c !== 200) throw new Error((j.message || j.msg || '接口错误') + '（' + c + '）');
  return j;
}
/** 新旧接口版本调度：auto 优先新版（9.6.48）并在失败时自动回退旧版；v2 / v1 可手动固定 */
async function apiVer(v2Rel, v1Rel, data, o) {
  const mode = apiVerMode();
  if (mode === 'v1') return api(v1Rel, data, o);
  if (mode === 'v2') return api(v2Rel, data, o);
  try {
    return await api(v2Rel, data, o);
  } catch (e) {
    if (e && e.code === 'permission') throw e;
    nk.log('接口版本回退', pathKey(v2Rel) + ' → ' + pathKey(v1Rel), String((e && e.message) || e));
    return api(v1Rel, data, o);
  }
}
/** 改数据：WRITE 有公开的手机端写法；WRITE_WEB 只找到网页写法，自动时先走网页，免得点一次喜欢因为手机端不认而失败 */
const WRITE = { write: true }, WRITE_WEB = { write: true, web: true }, APP_ONLY = { only: 'eapi' }, APP_WRITE = { only: 'eapi', write: true };
async function plainGet(path) {
  const r = await nk.http({ url: 'https://music.163.com' + path, headers: { Referer: 'https://music.163.com/', 'User-Agent': UA } });
  try { return r.json(); } catch (e) { return {}; }
}
/** 账号信息；登录失效返回 null。两条都说没登录才算，免得一条不认就把人登出 */
async function me() {
  const j = (await call('w/nuser/account/get', {}, { ok: (x) => !!x.profile, both: true })).j, c = codeOf(j);
  if (c !== 200 && c !== 301) throw new Error((j.message || j.msg || '获取账号失败') + '（' + c + '）');
  return c === 200 && j.profile ? j : null;
}
async function mustMe() { const j = await me(); if (!j) throw new Error('登录已失效，请重新登录'); return j; }

// 传一张 jpg 到网易云图床（歌单封面、头像都用它）：先要上传凭证，再传图，返回图片 id
async function nosUpload(jpegBase64, prefix) {
  const t = (await api('nos/token/alloc', { bucket: 'yyimgs', ext: 'jpg', filename: prefix + Date.now(), local: false, nos_product: 0, return_body: '{"code":200,"size":"$(ObjectSize)"}', type: 'other' }, 'result')).result || {};
  if (!t.objectKey || !t.token) throw new Error('没拿到上传凭证');
  const up = await nk.http({
    url: `https://nosup-hz1.127.net/yyimgs/${t.objectKey}?offset=0&complete=true&version=1.0`, method: 'POST',
    headers: { 'x-nos-token': t.token, 'Content-Type': 'image/jpeg' }, bodyBase64: jpegBase64,
  });
  if (up.status !== 200) throw new Error('图片上传失败（' + up.status + '）');
  return t.docId;
}

// ---------- 数据转换 ----------
const pic = (u) => u ? u.replace(/^http:/, 'https:').split('?')[0] : null;
const year = (ms) => ms > 0 ? String(new Date(ms).getFullYear()) : '';
/** 每首歌最高有哪一档（歌曲资料里带着）：拿到的已经是这首的最高档，就不用再问另一条接口 */
const tops = new Map();
function noteTop(s) {
  const i = [s.l, s.m, s.h, s.sq, s.hr].reduce((v, x, n) => (x && x.br > 0 ? n : v), -1);
  if (i < 0 || !('sq' in s)) return;
  tops.delete(String(s.id)); tops.set(String(s.id), i);
  if (tops.size > 3000) tops.delete(tops.keys().next().value);
}
function song(s) {
  const ar = s.ar || s.artists || [], al = s.al || s.album || {};
  const named = ar.filter(a => a.name);
  noteTop(s);
  return {
    id: String(s.id), title: s.name, artist: named.map(a => a.name).join(' / ') || '未知艺人', album: al.name || '',
    duration: s.dt || s.duration || 0, cover: pic(al.picUrl), artists: named.map(a => ({ id: String(a.id), name: a.name })),
    albumId: al.id ? String(al.id) : '', vip: s.fee === 1 || s.fee === 4,
  };
}
const styleGroup = (o) => ({ id: o.categoryId != null ? String(o.categoryId) : '', name: o.categoryName || '', tags: (o.tagVOList || []).filter(t => t && t.tagId != null).map(t => ({ id: String(t.tagId), name: t.tagName || String(t.tagId) })) });
const albumOf = (o) => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl), count: o.size || 0, year: year(o.publishTime), artist: (o.artist && o.artist.name) || ((o.artists || [])[0] || {}).name || '' });
const plOf = (o) => ({ id: String(o.id), name: o.name, count: o.trackCount || 0, cover: pic(o.coverImgUrl || o.picUrl), creator: (o.creator && o.creator.nickname) || '', creatorAvatar: pic(o.creator && o.creator.avatarUrl) });
const userBrief = (o) => ({ uid: String(o.userId), name: o.nickname || '', avatar: pic(o.avatarUrl), signature: o.signature || '', followed: !!o.followed });
const artistOf = (o, followed) => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl || o.img1v1Url), songs: o.musicSize || 0, albums: o.albumSize || 0, followed: !!followed });
const mvOf = (o) => ({ id: String(o.id), name: o.name, cover: pic(o.imgurl16v9 || o.cover || o.picUrl || o.imgurl), artist: o.artistName || '', duration: o.duration || 0, plays: o.playCount || 0 });
function commentOf(c) {
  const u = c.user || {}, r = (c.beReplied || [])[0];
  return {
    id: c.commentId, user: u.nickname || '', uid: String(u.userId || ''), avatar: pic(u.avatarUrl), content: c.content || '', liked: c.likedCount || 0, time: c.time || 0,
    reply: r ? `@${(r.user && r.user.nickname) || ''}：${r.content}` : null, replies: (c.showFloorComment && c.showFloorComment.replyCount) || c.replyCount || 0, likedByMe: !!c.liked,
  };
}
/** 按 id 取歌曲详情：每 200 首一个请求 */
async function details(ids) {
  // 每批 200 首，最多 4 批同时请求（大歌单快一些，也不至于一下子打太多）
  const by = {}, parts = [];
  for (let i = 0; i < ids.length; i += 200) parts.push(ids.slice(i, i + 200));
  for (let i = 0; i < parts.length; i += 4) {
    const rs = await Promise.all(parts.slice(i, i + 4).map(part => api('v3/song/detail', { c: JSON.stringify(part.map(id => ({ id: Number(id) }))) }, 'songs')));
    rs.forEach(r => (r.songs || []).forEach(s => { const t = song(s); by[t.id] = t; }));
  }
  return ids.map(id => by[id]).filter(Boolean);
}
/** 搜索：先用带封面的 cloudsearch；它答得不对时用老的 search/get（没有封面，下面会补一次详情） */
async function searchRes(q, type, page) {
  const d = { s: q, type, limit: 30, offset: ((page || 1) - 1) * 30 };
  const r = await call('cloudsearch/pc', Object.assign({ total: true }, d), { ok: (j) => !!j.result });
  if (codeOf(r.j) === 200 && r.j.result) return r.j.result;
  return (await api('search/get', d, 'result')).result;
}
const fullSongs = (list) => { const l = (list || []).map(song); return l.some(t => !t.cover) ? details(l.map(t => t.id)) : l; };
// 资料里的地区：省、市用 6 位行政区划代码（直辖市第二级是区）；表来自 china-division（MIT）
const REGION_TABLE = '11北京市:0101东城区,0102西城区,0105朝阳区,0106丰台区,0107石景山区,0108海淀区,0109门头沟区,0111房山区,0112通州区,0113顺义区,0114昌平区,0115大兴区,0116怀柔区,0117平谷区,0118密云区,0119延庆区;12天津市:0101和平区,0102河东区,0103河西区,0104南开区,0105河北区,0106红桥区,0110东丽区,0111西青区,0112津南区,0113北辰区,0114武清区,0115宝坻区,0116滨海新区,0117宁河区,0118静海区,0119蓟州区;13河北省:0100石家庄市,0200唐山市,0300秦皇岛市,0400邯郸市,0500邢台市,0600保定市,0700张家口市,0800承德市,0900沧州市,1000廊坊市,1100衡水市;14山西省:0100太原市,0200大同市,0300阳泉市,0400长治市,0500晋城市,0600朔州市,0700晋中市,0800运城市,0900忻州市,1000临汾市,1100吕梁市;15内蒙古自治区:0100呼和浩特市,0200包头市,0300乌海市,0400赤峰市,0500通辽市,0600鄂尔多斯市,0700呼伦贝尔市,0800巴彦淖尔市,0900乌兰察布市,2200兴安盟,2500锡林郭勒盟,2900阿拉善盟;21辽宁省:0100沈阳市,0200大连市,0300鞍山市,0400抚顺市,0500本溪市,0600丹东市,0700锦州市,0800营口市,0900阜新市,1000辽阳市,1100盘锦市,1200铁岭市,1300朝阳市,1400葫芦岛市;22吉林省:0100长春市,0200吉林市,0300四平市,0400辽源市,0500通化市,0600白山市,0700松原市,0800白城市,2400延边朝鲜族自治州;23黑龙江省:0100哈尔滨市,0200齐齐哈尔市,0300鸡西市,0400鹤岗市,0500双鸭山市,0600大庆市,0700伊春市,0800佳木斯市,0900七台河市,1000牡丹江市,1100黑河市,1200绥化市,2700大兴安岭地区;31上海市:0101黄浦区,0104徐汇区,0105长宁区,0106静安区,0107普陀区,0109虹口区,0110杨浦区,0112闵行区,0113宝山区,0114嘉定区,0115浦东新区,0116金山区,0117松江区,0118青浦区,0120奉贤区,0151崇明区;32江苏省:0100南京市,0200无锡市,0300徐州市,0400常州市,0500苏州市,0600南通市,0700连云港市,0800淮安市,0900盐城市,1000扬州市,1100镇江市,1200泰州市,1300宿迁市;33浙江省:0100杭州市,0200宁波市,0300温州市,0400嘉兴市,0500湖州市,0600绍兴市,0700金华市,0800衢州市,0900舟山市,1000台州市,1100丽水市;34安徽省:0100合肥市,0200芜湖市,0300蚌埠市,0400淮南市,0500马鞍山市,0600淮北市,0700铜陵市,0800安庆市,1000黄山市,1100滁州市,1200阜阳市,1300宿州市,1500六安市,1600亳州市,1700池州市,1800宣城市;35福建省:0100福州市,0200厦门市,0300莆田市,0400三明市,0500泉州市,0600漳州市,0700南平市,0800龙岩市,0900宁德市;36江西省:0100南昌市,0200景德镇市,0300萍乡市,0400九江市,0500新余市,0600鹰潭市,0700赣州市,0800吉安市,0900宜春市,1000抚州市,1100上饶市;37山东省:0100济南市,0200青岛市,0300淄博市,0400枣庄市,0500东营市,0600烟台市,0700潍坊市,0800济宁市,0900泰安市,1000威海市,1100日照市,1300临沂市,1400德州市,1500聊城市,1600滨州市,1700菏泽市;41河南省:0100郑州市,0200开封市,0300洛阳市,0400平顶山市,0500安阳市,0600鹤壁市,0700新乡市,0800焦作市,0900濮阳市,1000许昌市,1100漯河市,1200三门峡市,1300南阳市,1400商丘市,1500信阳市,1600周口市,1700驻马店市,9001济源市;42湖北省:0100武汉市,0200黄石市,0300十堰市,0500宜昌市,0600襄阳市,0700鄂州市,0800荆门市,0900孝感市,1000荆州市,1100黄冈市,1200咸宁市,1300随州市,2800恩施土家族苗族自治州,9004仙桃市,9005潜江市,9006天门市,9021神农架林区;43湖南省:0100长沙市,0200株洲市,0300湘潭市,0400衡阳市,0500邵阳市,0600岳阳市,0700常德市,0800张家界市,0900益阳市,1000郴州市,1100永州市,1200怀化市,1300娄底市,3100湘西土家族苗族自治州;44广东省:0100广州市,0200韶关市,0300深圳市,0400珠海市,0500汕头市,0600佛山市,0700江门市,0800湛江市,0900茂名市,1200肇庆市,1300惠州市,1400梅州市,1500汕尾市,1600河源市,1700阳江市,1800清远市,1900东莞市,2000中山市,5100潮州市,5200揭阳市,5300云浮市;45广西壮族自治区:0100南宁市,0200柳州市,0300桂林市,0400梧州市,0500北海市,0600防城港市,0700钦州市,0800贵港市,0900玉林市,1000百色市,1100贺州市,1200河池市,1300来宾市,1400崇左市;46海南省:0100海口市,0200三亚市,0300三沙市,0400儋州市,9001五指山市,9002琼海市,9005文昌市,9006万宁市,9007东方市,9021定安县,9022屯昌县,9023澄迈县,9024临高县,9025白沙黎族自治县,9026昌江黎族自治县,9027乐东黎族自治县,9028陵水黎族自治县,9029保亭黎族苗族自治县,9030琼中黎族苗族自治县;50重庆市:0101万州区,0102涪陵区,0103渝中区,0104大渡口区,0105江北区,0106沙坪坝区,0107九龙坡区,0108南岸区,0109北碚区,0110綦江区,0111大足区,0112渝北区,0113巴南区,0114黔江区,0115长寿区,0116江津区,0117合川区,0118永川区,0119南川区,0120璧山区,0151铜梁区,0152潼南区,0153荣昌区,0154开州区,0155梁平区,0156武隆区,0229城口县,0230丰都县,0231垫江县,0233忠县,0235云阳县,0236奉节县,0237巫山县,0238巫溪县,0240石柱土家族自治县,0241秀山土家族苗族自治县,0242酉阳土家族苗族自治县,0243彭水苗族土家族自治县;51四川省:0100成都市,0300自贡市,0400攀枝花市,0500泸州市,0600德阳市,0700绵阳市,0800广元市,0900遂宁市,1000内江市,1100乐山市,1300南充市,1400眉山市,1500宜宾市,1600广安市,1700达州市,1800雅安市,1900巴中市,2000资阳市,3200阿坝藏族羌族自治州,3300甘孜藏族自治州,3400凉山彝族自治州;52贵州省:0100贵阳市,0200六盘水市,0300遵义市,0400安顺市,0500毕节市,0600铜仁市,2300黔西南布依族苗族自治州,2600黔东南苗族侗族自治州,2700黔南布依族苗族自治州;53云南省:0100昆明市,0300曲靖市,0400玉溪市,0500保山市,0600昭通市,0700丽江市,0800普洱市,0900临沧市,2300楚雄彝族自治州,2500红河哈尼族彝族自治州,2600文山壮族苗族自治州,2800西双版纳傣族自治州,2900大理白族自治州,3100德宏傣族景颇族自治州,3300怒江傈僳族自治州,3400迪庆藏族自治州;54西藏自治区:0100拉萨市,0200日喀则市,0300昌都市,0400林芝市,0500山南市,0600那曲市,2500阿里地区;61陕西省:0100西安市,0200铜川市,0300宝鸡市,0400咸阳市,0500渭南市,0600延安市,0700汉中市,0800榆林市,0900安康市,1000商洛市;62甘肃省:0100兰州市,0200嘉峪关市,0300金昌市,0400白银市,0500天水市,0600武威市,0700张掖市,0800平凉市,0900酒泉市,1000庆阳市,1100定西市,1200陇南市,2900临夏回族自治州,3000甘南藏族自治州;63青海省:0100西宁市,0200海东市,2200海北藏族自治州,2300黄南藏族自治州,2500海南藏族自治州,2600果洛藏族自治州,2700玉树藏族自治州,2800海西蒙古族藏族自治州;64宁夏回族自治区:0100银川市,0200石嘴山市,0300吴忠市,0400固原市,0500中卫市;65新疆维吾尔自治区:0100乌鲁木齐市,0200克拉玛依市,0400吐鲁番市,0500哈密市,2300昌吉回族自治州,2700博尔塔拉蒙古自治州,2800巴音郭楞蒙古自治州,2900阿克苏地区,3000克孜勒苏柯尔克孜自治州,3100喀什地区,3200和田地区,4000伊犁哈萨克自治州,4200塔城地区,4300阿勒泰地区,9001石河子市,9002阿拉尔市,9003图木舒克市,9004五家渠市,9005北屯市,9006铁门关市,9007双河市,9008可克达拉市,9009昆玉市,9010胡杨河市,9011新星市,9012白杨市';
let regionCache = null;
function regionList() {
  if (regionCache) return regionCache;
  regionCache = REGION_TABLE.split(';').map((p) => {
    const [head, list] = p.split(':'), pc = head.slice(0, 2);
    return { code: pc + '0000', name: head.slice(2), cities: list.split(',').map((c) => ({ code: pc + c.slice(0, 4), name: c.slice(4) })) };
  });
  return regionCache;
}
// 代码换成「省 市」；直辖市只写一次；表里没有的返回空串
function regionName(province, city) {
  const p = regionList().find((x) => x.code === String(province));
  if (!p) return '';
  const c = p.cities.find((x) => x.code === String(city));
  const muni = /^(11|12|31|50)/.test(p.code);
  if (!c) return p.name;
  return muni ? p.name.replace(/市$/, '') + ' ' + c.name : p.name.replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '') + ' ' + c.name;
}

let uidCache = null;
async function uid() {
  if (!uidCache) uidCache = String((await mustMe()).profile.userId);
  return uidCache;
}
function saveCookie(text) {
  const ck = authCookie(text);
  if (!ck) throw new Error('没有拿到 MUSIC_U，请改用粘贴 Cookie');
  nk.store.set('cookie', ck); uidCache = null; low = {}; dmOfficials = null; dropCard('login');
}
/** 实际是哪一档。照返回里写的来；没写、或者写着无损给的却是 MP3 这类，按格式和码率算 */
function levelOf(d, asked) {
  const type = (d.type || '').toLowerCase(), br = Number(d.br) || 0, i = LEVELS.indexOf(d.level), lossy = !!type && type !== 'flac';
  if (d.level && i < 0) return LEVELS.length - 1;   // 比 Hi-Res 还高的几种
  const guess = lossy ? (br >= 256000 ? 2 : br >= 160000 ? 1 : br > 0 ? 0 : Math.min(asked, 2)) : type ? Math.max(3, asked) : asked;
  return i < 0 || (lossy && i > 2) ? guess : i;
}
/**
 * 拿到的比要的低时，要不要再问另一条接口。多数时候两条一样低（没会员、这首没有更高的），连着 3 首都没问出更好的就停 6 小时；
 * 免费歌和会员歌、不同的档位、知不知道这首最高有哪档，都分开算。只在内存里记，换账号就清掉
 */
let low = {};
const LOW_TRIES = 3, LOW_REST = 6 * 3600000;
function mayAskOther(k) { const x = low[k]; return !x || x.n < LOW_TRIES || x.until < Date.now(); }
function askedOther(k, better) {
  if (better) { delete low[k]; return; }
  const x = low[k], n = x && x.n < LOW_TRIES ? x.n + 1 : x ? LOW_TRIES : 1;
  low[k] = { n, until: Date.now() + LOW_REST };
}
/** 最近几次取到哪一档，给「复制排查信息」用，不记是哪首歌 */
function noteGot(x) { nk.store.set('streamLog', [Object.assign({ at: Date.now() }, x)].concat(nk.store.get('streamLog') || []).slice(0, 10)); }

/**
 * 取播放地址：从要的音质往下找。{ item } 完整的，low 是不是比要的（或这首最高的）低；{ trial } 只有试听；vip 是不是会员限制；error 给人看的原因。
 * 接口常常答应了、给的却是低一档，所以要看实际给的是哪一档。自动时，给不出完整的、或者比该有的低，就再问一次另一条接口，用更好的那份
 */
async function fetchStream(id, quality, own) {
  const g = own ? vipLanes : playLanes, top = Math.min(Math.max(Number(quality) || 0, 0), LEVELS.length - 1), out = { item: null, low: false, trial: null, vip: false, error: '没有可用的播放地址（无版权或需要 VIP）' };
  const ask = async (i, o) => {
    const { j, ch } = await call(STREAM, { ids: `[${id}]`, level: LEVELS[i], encodeType: 'flac' }, Object.assign({ play: true, ok: (x) => Array.isArray(x.data) }, own, o));
    if (codeOf(j) === 301) out.vip = true;   // 这个账号没登录，换会员账号也许能放
    if (codeOf(j) !== 200) throw new Error(codeOf(j) === 301 ? '请先登录网易云' : (j.message || j.msg || '接口错误') + '（' + codeOf(j) + '）');
    const d = (j.data || [])[0] || {}, at = levelOf(d, i), got = { ch, at, fee: Number(d.fee) || 0, full: null };
    if (d.fee === 1) out.vip = true;
    if (!d.url) return got;
    const item = { url: d.url.replace(/^http:/, 'https:'), ext: (d.type || '').toLowerCase(), kbps: Math.round((d.br || 0) / 1000), level: LEVELS[at] };
    if (!d.freeTrialInfo) got.full = item;
    else if (!out.item) { out.vip = true; out.trial = out.trial || item; out.error = '这首歌只有试听片段，需要 VIP'; }
    return got;
  };
  let app = false, got = null;
  for (let i = top; i >= 0 && !out.item; i--) {
    try { got = await ask(i); out.item = got.full; app = got.ch === 'eapi' || app; } catch (e) {
      out.error = e.message || out.error;
      if (e.why || e.code || /^网络错误/.test(out.error)) return out;   // 换音质也没用，别再试
    }
  }
  const auto = g.mode() === 'auto', first = got && got.ch, want = Math.min(top, tops.has(String(id)) ? tops.get(String(id)) : top);
  if (!out.item && app && auto) {
    try { got = await ask(top, { only: 'weapi' }); out.item = got.full; if (out.item) { g.restFor('eapi', STREAM, 'reply'); g.noteSwitch(STREAM, 'eapi', 'weapi', 'reply'); } } catch (e) { /* 保留前面的原因 */ }
  } else if (out.item && got.at < want && auto) {
    const other = first === 'eapi' ? 'weapi' : 'eapi', k = [got.fee, top, got.at, tops.has(String(id)) ? 1 : 0].join(' ');
    // 另一条正歇着就别碰；等的时间也给短一点，已经有能放的了
    if (!g.resting(other) && !g.resting(other + ' ' + STREAM) && mayAskOther(k)) {
      const had = got; let x = null;
      try { x = await ask(top, { only: other, timeout: 4 }); } catch (e) { /* 用手上这份 */ }
      const better = !!(x && x.full && x.at > had.at);
      askedOther(k, better);
      if (better) { got = x; out.item = x.full; g.restFor(first, STREAM, 'low'); g.noteSwitch(STREAM, first, other, 'low'); }
    }
  }
  out.low = !!out.item && got.at < want;
  if (out.item && got.at >= want) g.worked(got.ch, STREAM, true);
  if (out.item && !own) noteGot({ want: top, has: tops.has(String(id)) ? tops.get(String(id)) : -1, at: got.at, kbps: out.item.kbps, fee: got.fee, ch: got.ch });
  return out;
}
const weblog = (action, json) => api('feedback/weblog', { logs: JSON.stringify([{ action, json }]) }, { write: true, web: true, app: { host: 'clientlog.music.163.com' } });

// ---------- 一起听 ----------
// 只替「一起听」插件转发下面这张表里的接口：对方给参数，这里负责登录和加密，只把接口返回的房间数据交回去，Cookie 不出这个插件。
// 路径和参数照开源项目 NeteaseCloudMusicApi 4.34.1（MIT）的 module/listentogether_*.js；除 status 外它都走客户端接口，这里照着固定走哪条，不跟着设置换，也不重发
const TOGETHER_PEER = 'listen_together';
const TOGETHER = {
  status: () => ['status/get', {}, true],
  create: () => ['room/create', { refer: 'songplay_more' }],
  check: (d) => ['room/check', { roomId: d.roomId }],
  end: (d) => ['end/v2', { roomId: d.roomId }],
  heartbeat: (d) => ['heartbeat', { roomId: d.roomId, songId: d.songId, playStatus: d.playStatus, progress: d.progress }],
  accept: (d) => ['play/invitation/accept', { refer: 'inbox_invite', roomId: d.roomId, inviterId: d.inviterId }],
  pull: (d) => ['sync/playlist/get', { roomId: d.roomId }],
  command: (d) => ['play/command/report', { roomId: d.roomId, commandInfo: JSON.stringify({
    commandType: d.commandType, progress: d.progress || 0, playStatus: d.playStatus, formerSongId: d.formerSongId || '-1', targetSongId: d.targetSongId, clientSeq: d.clientSeq }) }],
  list: (d) => ['sync/list/command/report', { roomId: d.roomId, playlistParam: JSON.stringify({
    commandType: 'REPLACE', version: [{ userId: d.userId, version: d.version }], anchorSongId: '', anchorPosition: -1, randomList: d.ids, displayList: d.ids }) }],
  reconnect: (d) => ['restore/reconnect/info', { roomId: d.roomId }],
  roomSongs: (d) => ['room/songs/list', { roomId: d.roomId }],
  mutualFollows: (d) => ['mutual/follows/get/v2', { limit: d.limit || 50, offset: d.offset || 0 }],
};
/** 转发一个接口：{ ok, code, message, data, now }，now 是响应头里的服务器时间（毫秒，用来推算对方放到哪；拿不到是 0） */
async function together(op, d) {
  if (!loggedIn()) return { ok: false, code: 301, message: '请先登录网易云音乐', data: null, now: 0 };
  const [path, body, web] = TOGETHER[op](d || {});
  const { j, now } = await send(web ? 'weapi' : 'eapi', 'listen/together/' + path, body);
  const code = codeOf(j), risk = isRisk(code);
  return { ok: code === 200, code, message: risk ? '被网易云风控拦截，过一阵再试' : String(j.message || j.msg || ''), data: j.data === undefined ? null : j.data, now: now || 0 };
}
/** 分享出来的短链接只看它跳到哪，不打开页面；只认网易自己的域名 */
async function resolveShare(url) {
  let u = String(url || '').replace(/^http:/i, 'https:');
  for (let i = 0; i < 4; i++) {
    if (!/^https:\/\/(?:[\w-]+\.)*(?:163cn\.tv|music\.163\.com)(?:[/?#]|$)/i.test(u) || /[?&#]roomId=/i.test(u)) break;
    const r = await nk.http({ url: u, redirect: false, headers: { 'User-Agent': UA } });
    const loc = r.header('location'); if (!loc) break;
    u = /^https?:/i.test(loc) ? loc.replace(/^http:/i, 'https:') : u.replace(/^(https:\/\/[^/?#]+).*$/i, '$1') + loc;
  }
  return u;
}

// ---------- 私信 ----------
// 路径和参数照开源项目 NeteaseCloudMusicApi 4.34.1（MIT）的 module/msg_*.js、send_text.js；
// 返回的字段没有用真账号核对过，所以几种写法都认，认不出的只写一句「到网易云 App 里看」，不报错。
// 内容不写日志；只有宿主因为用户点了发送才会调 sendMessage，一次一个人，失败不换接口、不重发
const dmObj = (x) => { if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { return null; } } return x && typeof x === 'object' ? x : null; };
const dmNamed = (o, key) => { const x = dmObj(o && o[key]); return x && x.id && x.name ? x : null; };
/** 一起听的邀请：消息里（文字、卡片的链接）同时有房间号和邀请人号，或者写着一起听又带短链接。短链接不去打开，用户点了进房才解析 */
function dmInvite(m) {
  let s = JSON.stringify(m).replace(/\\+/g, '');
  // 多人一起听是另一套房间，进不去
  if (/multi_?(listen|share)|多人一起听/i.test(s)) return '';
  for (let i = 0; i < 3; i++) {
    const r = /room_?id["']?[=:]\s*["']?([\w-]{4,})/i.exec(s), u = /inviter_?(?:id|uid)["']?[=:]\s*["']?(\d{3,})/i.exec(s);
    if (r && u) return 'https://st.music.163.com/listen-together/share/?songId=&roomId=' + r[1] + '&inviterId=' + u[1];
    if (!/%[0-9a-f]{2}/i.test(s)) break;
    s = s.replace(/%([0-7][0-9a-f])/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return /一起听/.test(s) ? (/https?:\/\/163cn\.tv\/\w+/i.exec(s) || [''])[0] : '';
}
// 官方表情「[大笑]」这类：名字 → 图。对照表来自开源项目 dsh-netease-music 1.3.0（MIT，Copyright dylanzbot）的 src/client/utils/emoji.ts，图从网易云自己的图床加载，不随插件分发。
// 前一张是经典表情（编号），后一张是「多多」「西西」系列（图片 id）；表里没有的保留文字
const EMO_ID = "18:186 大笑:86 可爱:85 憨笑:359 色:95 亲亲:363 惊恐:96 流泪:356 亲:362 呆:352 哀伤:342 呲牙:343 吐舌:348 撇嘴:353 怒:361 奸笑:341 汗:97 痛苦:346 惶恐:354 生病:350 口罩:351 大哭:357 晕:355 发怒:115 开心:360 鬼脸:94 皱眉:87 流感:358 爱心:33 心碎:34 钟情:303 星星:309 生气:314 便便:89 强:13 弱:372 拜:14 牵手:379 跳舞:380 禁止:374 这边:262 爱意:106 示爱:376 嘴唇:367 狗:81 猫:78 猪:100 兔子:459 小鸡:450 公鸡:461 幽灵:116 圣诞:411 外星:101 钻石:52 礼物:107 男孩:0 女孩:1 蛋糕:337 圈:312 叉:313";
const EMO_PIC = "多多大笑:109951163626285326 多多耍酷:109951163626286808 多多比耶:109951163626291112 多多大哭:109951163626288209 多多瞌睡:109951163626285332 多多难过:109951163626282475 多多笑哭:109951163626295026 多多可怜:109951163626289680 多多无语:109951163626291589 多多捂脸:109951163626287335 多多亲吻:109951163626285824 多多调皮:109951163626288207 西西心动:109951163626284860 西西发怒:109951163626291586 西西惊讶:109951163626290613 西西奸笑:109951163626285329 西西晕了:109951163626294527 西西机智:109951163626295022 西西惊吓:109951163626292571 西西流汗:109951163626281959 西西呕吐:109951163626287760 西西再见:109951163626290116 西西疑问:109951163626285827";
const dmTable = (s) => { const o = {}; s.split(' ').forEach((x) => { const i = x.lastIndexOf(':'); o[x.slice(0, i)] = x.slice(i + 1); }); return o; };
const EMO_IDS = dmTable(EMO_ID), EMO_PICS = dmTable(EMO_PIC);
/** 图片 id → 网易云图床地址（公开的算法：id 和固定串异或后取 MD5） */
function dmPicUrl(id, ext) {
  const key = '3go8&$8*3*3h0k(2)2', s = String(id);
  let x = ''; for (let i = 0; i < s.length; i++) x += String.fromCharCode(s.charCodeAt(i) ^ key.charCodeAt(i % key.length));
  const hex = nk.md5(x), T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = ''; for (let i = 0; i < 32; i += 6) { const h = hex.slice(i, i + 6), n = parseInt((h + '000000').slice(0, 6), 16); for (let k = 0; k < 4; k++) out += k * 3 < h.length * 2 ? T[(n >> (18 - 6 * k)) & 63] : '='; }
  return 'https://p1.music.126.net/' + out + '/' + s + '.' + (ext || 'jpg');
}
/** 文字里认得出的表情：{ '[大笑]': 图片地址 } */
function dmEmojis(text) {
  const o = {}; let any = false;
  (String(text).match(/\[[^\[\]\s]{1,12}\]/g) || []).forEach((t) => {
    const n = t.slice(1, -1), u = Object.prototype.hasOwnProperty.call(EMO_PICS, n) ? dmPicUrl(EMO_PICS[n]) : Object.prototype.hasOwnProperty.call(EMO_IDS, n) ? 'https://s1.music.126.net/style/web2/emoji/emoji_' + EMO_IDS[n] + '@2x.png' : '';
    if (u) { o[t] = u; any = true; }
  });
  return any ? o : null;
}
const DM_HOST = /^https:\/\/([\w-]+\.)*(126\.net|127\.net|163\.com|netease\.com|netease\.im)([/:?#]|$)/i;
/** 只要网易自己域名的地址，http 换成 https；别的一律当没有 */
const dmUrl = (u) => { const s = String(u || '').trim().replace(/^http:/i, 'https:'); return DM_HOST.test(s) ? s : ''; };
const dmStr = (o, ...keys) => { for (const k of keys) if (o && (typeof o[k] === 'string' && o[k].trim() || typeof o[k] === 'number')) return String(o[k]).trim(); return ''; };
const dmNum = (o, ...keys) => { for (const k of keys) { const n = Number(o && o[k]); if (n > 0) return n; } return 0; };
/** 消息最外层里名字对得上 [re] 的那一项：对象、数组里的第一个、一段 JSON，或者直接就是个地址 */
function dmPart(m, re) {
  for (const k of Object.keys(m)) {
    if (!re.test(k) || !m[k]) continue;
    let v = m[k]; if (Array.isArray(v)) v = v[0];
    const o = dmObj(v); if (o) return Array.isArray(o) ? dmObj(o[0]) : o;
    if (typeof v === 'string' && /^https?:/i.test(v)) return { url: v };
  }
  return null;
}
/** 图片：{ url, w, h, gif }；没有地址但有图片 id 时自己拼。没拿到地址返回 null */
function dmImage(o) {
  if (!o) return null;
  const type = dmStr(o, 'format', 'type', 'ext', 'suffix').toLowerCase();
  let url = ''; for (const k of ['origUrl', 'originUrl', 'orgUrl', 'picUrl', 'imageUrl', 'imgUrl', 'url', 'src', 'thumbUrl', 'thumbnailUrl', 'smallUrl', 'coverUrl', 'webp']) if (!url) url = dmUrl(o[k]);
  const id = dmStr(o, 'picId', 'picIdStr', 'imgId', 'imageId', 'nosId', 'docId', 'id');
  const gif = type.includes('gif') || /\.gif([?#]|$)/i.test(url);
  if (!url && /^\d{8,}$/.test(id)) url = dmPicUrl(id, gif ? 'gif' : 'jpg');
  return url ? { url, w: dmNum(o, 'width', 'w', 'picWidth', 'imgWidth'), h: dmNum(o, 'height', 'h', 'picHeight', 'imgHeight'), gif } : null;
}
/** 视频：{ id, name, cover, ms, w, h }；id 交给 messageVideo 换播放地址，消息里直接带地址时就是地址 */
function dmVideo(m) {
  const log = dmPart(m, /mlog/i), o = log || dmPart(m, /^(video|videoinfo|shortvideo|vod)/i); if (!o) return null;
  const d = dmObj(o.resource) || dmObj(o.mlogBaseData) || dmObj(o.video) || o, id = dmStr(d, 'vid', 'videoId', 'mlogId', 'id') || dmStr(o, 'vid', 'videoId', 'mlogId', 'id');
  let url = ''; for (const k of ['playUrl', 'videoUrl', 'url']) if (!url && /\.(mp4|m3u8|mov)([?#]|$)/i.test(String(d[k] || ''))) url = dmUrl(d[k]);
  if (!id && !url) return null;
  return { id: url || (log ? 'mlog:' : 'video:') + id, name: dmStr(d, 'title', 'name', 'text', 'content'), cover: dmUrl(dmStr(d, 'coverUrl', 'cover', 'imgurl', 'picUrl', 'firstFrameUrl')), ms: dmNum(d, 'durationms', 'duration', 'playTime'), w: dmNum(d, 'width', 'w'), h: dmNum(d, 'height', 'h') };
}
/** 链接指向应用里就有的东西（orpheus:// 或网页地址，可能一层套一层地编码着）：{ kind, id } */
function dmTarget(u) {
  let s = String(u || '');
  for (let i = 0; i < 4; i++) {
    const r = /(?:orpheus:\/\/(?:nm\/)?|music\.163\.com\/(?:#\/|m\/|#\/m\/)?)(playlist|song|album|artist|mv|djradio|radio)(?:\/detail)?(?:\/|\?(?:[^#]*&)?id=)(\d+)/i.exec(s);
    if (r) return { kind: r[1].toLowerCase(), id: r[2] };
    if (!/%[0-9a-f]{2}/i.test(s)) break;
    s = s.replace(/%([0-7][0-9a-f])/gi, (x, h) => String.fromCharCode(parseInt(h, 16)));
  }
  return null;
}
/** 上面一段字、下面一张小卡片的那种消息（共享歌单通知、活动）：{ link } 或能在应用里打开的 { playlist } 等 */
function dmNotice(m) {
  const o = dmPart(m, /^(promotionurl|generalmsg|link|linkinfo|card|activity|notice(info|msg)?)$/i) || dmRes(m); if (!o) return null;
  const title = dmStr(o, 'title', 'name', 'linkTitle', 'text'), cover = dmUrl(dmStr(o, 'coverUrl', 'cover', 'picUrl', 'imgUrl', 'imageUrl', 'icon'));
  const sub = [dmStr(o, 'subTitle', 'subtitle', 'desc', 'text')].filter((x) => x !== title)[0] || '';
  const at = ['nativeUrl', 'url', 'webUrl', 'linkUrl', 'targetUrl', 'jumpUrl', 'actionUrl'].map((k) => String(o[k] || ''));
  if (!title && !cover) return null;
  const to = at.map(dmTarget).find(Boolean), id = to && to.id, c = { id, name: title, cover };
  if (to && to.kind === 'playlist') return { playlist: { id, name: title, cover, count: 0, creator: sub.replace(/^by\s+/i, '') } };
  if (to && to.kind === 'album') return { album: { id, name: title, cover, count: 0, artist: sub } };
  if (to && to.kind === 'artist') return { artist: c };
  if (to && to.kind === 'mv') return { mv: Object.assign(c, { artist: sub }) };
  if (to && /radio/.test(to.kind)) return { radio: Object.assign(c, { desc: sub }) };
  return { link: { title: title || '打开链接', sub, cover, url: at.map(dmUrl).find((x) => /^https:\/\/([\w-]+\.)*(163|netease)\.com/i.test(x)) || '' } };
}
/** 只有类型和字段名、值的种类，没有内容、名字和地址：显示得不对时用户可以复制出来 */
function dmShape(m) {
  const kind = (v, d) => (v == null ? 'null' : Array.isArray(v) ? '[' + (v.length ? kind(v[0], d + 1) : '') + ']' : typeof v === 'object' ? (d > 2 ? '{…}' : '{' + Object.keys(v).slice(0, 40).filter((k) => /^\w{1,40}$/.test(k)).map((k) => k + ':' + kind(v[k], d + 1)).join(',') + '}')
    : typeof v === 'string' ? (/^https?:/i.test(v) ? 'url' : /^orpheus:/i.test(v) ? 'orpheus' : /^\s*[{[]/.test(v) && dmObj(v) ? 'json' + kind(dmObj(v), d + 1) : v ? 'string' : '""') : typeof v);
  return ('type=' + (/^\d+$/.test(String(m.type)) ? m.type : typeof m.type) + ' ' + kind(m, 0)).slice(0, 1500);
}
/** 官方的另一种卡片：大标题、小标题各是一个对象，点开的地址在 nativeUrl，resType 1030 是一起听。可能是消息本身，也可能包在里面一层 */
function dmRes(m) {
  const o = [m].concat(Object.keys(m).map((k) => dmObj(m[k]))).find((x) => x && dmObj(x.mainTitle) && (x.nativeUrl || x.resType));
  return o ? { title: dmStr(dmObj(o.mainTitle), 'title'), subTitle: dmStr(dmObj(o.subTitle), 'title'), cover: o.cover, nativeUrl: o.nativeUrl, together: Number(o.resType) === 1030, say: dmStr(dmObj(o.text), 'textBody') } : null;
}
/** 一条私信的内容（接口给的是一段 JSON 文本）→ { text, emojis?, debug?, 加上 song / playlist / album / artist / radio / mv / video / image / sticker / link / open 里的一样 } */
function dmBody(raw) {
  const m = dmObj(raw) || { type: 6, msg: raw == null ? '' : String(raw) };
  const res = dmRes(m), gen = dmObj(m.generalMsg) || res || {}, out = { text: res ? res.say : dmStr(m, 'msg', 'text', 'content') || dmStr(gen, 'inboxBriefContent', 'noticeMsg') };
  const s = dmNamed(m, 'song'), p = dmNamed(m, 'playlist'), a = dmNamed(m, 'album'), ar = dmNamed(m, 'artist'), mv = dmNamed(m, 'mv') || dmNamed(m, 'mvInfo');
  const pro = dmObj(m.program) || dmObj(m.djProgram) || dmObj(m.dj), dj = dmNamed(m, 'djRadio') || dmNamed(m, 'radio') || dmNamed(m, 'djradio') || dmNamed(m, 'dj'), to = dmInvite(m);
  // 官方的邀请卡片：type 23，上面一句话，下面头像加「加入一起听」。认不出房间号的也画成卡片，只是没有进房
  const card = Number(m.type) === 23 && /一起听/.test(dmStr(gen, 'title', 'noticeMsg')) || m.bizChannel === 'listen_together_private' || !!(res && res.together);
  if (to || card) out.open = { plugin: TOGETHER_PEER, action: 'join', name: '一起听', title: dmStr(gen, 'title') || '一起听邀请', button: '进房', value: to, cover: dmUrl(gen.cover) };
  else if (s) out.song = song(s);
  else if (p) out.playlist = plOf(p);
  else if (a) out.album = albumOf(a);
  else if (ar) { const x = artistOf(ar); out.artist = { id: x.id, name: x.name, cover: x.cover }; }
  else if (pro && pro.mainSong && pro.mainSong.id) { const x = song(pro.mainSong); out.song = Object.assign(x, { title: pro.name || x.title, cover: pic(pro.coverUrl) || x.cover, artist: (dmObj(pro.dj) || {}).nickname || x.artist }); }
  else if (dj) out.radio = { id: String(dj.id), name: dj.name, cover: pic(dj.picUrl), desc: dmStr(dj, 'rcmdtext', 'desc', 'category') };
  else if (mv) { const x = mvOf(mv); out.mv = { id: x.id, name: x.name, cover: x.cover, artist: x.artist }; }
  else {
    const v = dmVideo(m), st = !v && dmImage(dmPart(m, /sticker|emoji|emoticon|emotion|expression/i)), im = !v && !st && dmImage(dmPart(m, /^(pic|img|image|photo)/i));
    // 收藏的大表情也放在 picInfo 里，多一个表情包的号
    const pack = im && dmNum(dmPart(m, /^pic/i), 'emojiGroupId');
    if (v) out.video = v; else if (st) out.sticker = st; else if (im) out[pack ? 'sticker' : 'image'] = im; else Object.assign(out, dmNotice(m) || {});
    // 官方自己会在 msg 里再写一遍「[图片]」
    if ((im || st) && /^\[.{1,12}\]$/.test(out.text)) out.text = '';
  }
  const known = Object.keys(out).length > 1;
  // 给旧版 App 看的提示，不是对方写的
  if (/当前版本.{0,6}(无法|不支持)/.test(out.text)) out.text = '';
  const said = dmObj(m.comment);
  if (!known && !out.text && said) out.text = '[评论] ' + dmStr(said, 'content');
  // 光有文字的普通消息（type 6）不用带
  if (!to && !(Number(m.type) === 6 && !known && out.text)) out.debug = dmShape(m);
  if (!known && !out.text) out.text = dmPart(m, /^(pic|img|image|photo)/i) ? '[图片]' : '[这条要到网易云 App 里看]';
  const e = dmEmojis(out.text); if (e) out.emojis = e;
  return out;
}
/** 会话列表里的一行字 */
function dmBrief(raw) {
  const b = dmBody(raw);
  if (b.open) return '[' + b.open.title + ']';
  const n = (tag, x, k) => (x ? '[' + tag + ']' + (x[k || 'name'] ? ' ' + x[k || 'name'] : '') : '');
  const card = n('单曲', b.song, 'title') || n('歌单', b.playlist) || n('专辑', b.album) || n('歌手', b.artist) || n('电台', b.radio) || n('MV', b.mv) || n('视频', b.video) || n('图片', b.image) || n('表情', b.sticker) || (b.text ? '' : b.link ? b.link.title : '');
  return [card, b.text].filter(Boolean).join(' ').slice(0, 120);
}
const dmUser = (u) => { const b = userBrief(u); return { uid: b.uid, name: b.name, avatar: b.avatar }; };
const dmList = (j, ...keys) => { const d = dmObj(j.data) || {}; for (const k of keys) { if (Array.isArray(j[k])) return j[k]; if (Array.isArray(d[k])) return d[k]; } return Array.isArray(j.data) ? j.data : []; };
const dmHas = (...keys) => ({ ok: (j) => { const d = dmObj(j.data) || {}; return Array.isArray(j.data) || keys.some((k) => Array.isArray(j[k]) || Array.isArray(d[k])); } });
const dmMore = (j) => !!(j.more !== undefined ? j.more : (dmObj(j.data) || {}).more);
/** 会话列表里「官方号消息」那一行的用户号，它是个文件夹，没有这个人 */
const DM_OFFICIAL = '8888';
/** 上次问到的官方号会话 { items, more }，翻后面几页时用来认哪些要收进去；dmBoxed：这次的列表里有「官方号消息」这一行 */
let dmOfficials = null, dmBoxed = false;
/** 官方号的会话，新的在前；一页 20 条，最多问 5 页。rows 是会话列表里已经有的，这边没写的字和条数从那边补 */
async function officialThreads(rows) {
  const items = [], seen = {}, have = {};
  (rows || []).forEach((r) => { have[r.user.uid] = r; });
  let time = -1, more = true;
  for (let n = 0; n < 5 && more; n++) {
    const j = await api('communication/aggregation/dialogue/list', { dialogueAggregationQueryMeta: JSON.stringify({ aggregationType: 1, relatedId: Number(DM_OFFICIAL), time, limit: 20 }) }, APP_ONLY);
    const d = dmObj(j.data) || {}, l = typeof d.records === 'string' ? JSON.parse(d.records) : d.records;
    if (!Array.isArray(l)) throw new Error('没有读到官方号消息');
    l.forEach((x) => {
      const u = dmObj(((dmObj(x.userInfoVO) || {}).userInfoDetailList || [])[0]), m = dmObj(x.lastMsg) || {}, cnt = (dmObj(x.msgCountVO) || {}).unreadCount;
      if (!u || !u.userId) return;
      const user = dmUser(u), had = seen[user.uid], old = have[user.uid] || {}, unread = Number(cnt != null ? cnt : had ? 0 : old.unread) || 0;
      // 同一个号可以分几种通知，合成一行
      if (had) { had.unread += unread; return; }
      items.push(seen[user.uid] = { user, text: dmStr(m, 'briefText').slice(0, 120) || old.text || '', time: Number(m.time) || old.time || 0, unread });
    });
    const last = l.length ? Number((dmObj(l[l.length - 1].lastMsg) || {}).time) || 0 : 0;
    more = d.more === true && last > 0 && last !== time; time = last;
  }
  return { items, more: false };
}
function dmLogin() { if (!loggedIn()) throw new Error('请先登录网易云'); }
/** 给一个人发一条，只走客户端接口、只发一次：出错就抛，不换通道、不重发 */
async function dmOnce(id, rel, data) {
  dmLogin();
  const to = String(id);
  if (!/^\d+$/.test(to)) throw new Error('没有认出收信人');
  if (to === await uid()) throw new Error('网易云不能给自己发私信');
  const { j } = await call(rel, data(to), APP_WRITE).catch((e) => { throw e.why === 'risk' ? new Error(e.message + '。这条没有发出去') : e; });
  const code = codeOf(j);
  if (code === 301) throw new Error('请先登录网易云');
  if (code !== 200) throw new Error((j.message || j.msg || '网易云没有发出去') + '（' + code + '）');
  const no = [].concat(j.sendblacklist || [], j.blacklist || []).map((x) => String((x && x.userId) || x));
  if (no.includes(to)) throw new Error('对方的设置不接收你的私信');
  return j;
}
const dmSend = async (id, data) => { await dmOnce(id, 'msg/private/send', (to) => Object.assign({}, data, { userIds: '[' + to + ']' })); return true; };

// ---------- 设置页用到的 ----------
const hasVipSlot = nk.host.has('auth.slot') && nk.host.has('source.sessions');
const clock = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
function laneText(g) {
  const x = g.off();
  return '现在走' + NAMES[g.now()] + (x ? '，客户端接口刚才' + WHY[x.why] + '，' + clock(x.until) + ' 后再试' : '');
}
/**
 * 会员账号用谁：login 沿用登录账号（默认），own 单独扫码登录的那个。
 * 还没选过的看一眼密钥库：以前扫过码的接着用单独登录，没扫过的沿用
 */
async function vipFrom() {
  const v = nk.store.get('vipFrom'); if (v === 'login' || v === 'own') return hasVipSlot ? v : 'login';
  if (!hasVipSlot) return 'login';
  let st; try { st = (await nk.auth.status('vip')).state; } catch (e) { return 'own'; }   // 这次读不出来：照以前的走，不记
  const from = st === 'ready' || st === 'relogin' ? 'own' : 'login';
  nk.store.set('vipFrom', from);
  return from;
}
// 两个账号的头像和名字：存着上次看到的，打开设置页先显示，再悄悄问一次，变了才重画。只给人看，不进排查信息
const CARDS = { login: 'loginCard', vip: 'vipCard' }, asked = { login: 0, vip: 0 }, ASK_REST = 10 * 60000;
let vipRev;
const cardOf = (p) => ({ name: String(p.nickname || ''), avatar: pic(p.avatarUrl) || '' });
const cardIn = (who) => { const x = nk.store.get(CARDS[who]); return x && x.name ? x : null; };
function dropCard(who) { nk.store.set(CARDS[who], null); asked[who] = 0; }
/** 存下来，返回有没有变。null 表示登录失效：名字留着，好认出是哪个号要重新登录 */
function saveCard(who, x) {
  const old = nk.store.get(CARDS[who]), next = x || Object.assign({}, old, { dead: true });
  if (JSON.stringify(old) === JSON.stringify(next)) return false;
  nk.store.set(CARDS[who], next); return true;
}
async function askCard(who) {
  if (Date.now() - asked[who] < ASK_REST) return;
  asked[who] = Date.now();
  try {
    if (who === 'login') {
      const ck = cookie(), j = await me();
      if (ck === cookie() && saveCard('login', j && cardOf(j.profile))) nk.ui.refresh();
    } else {
      const rev = vipRev, x = await nk.auth.profile('vip');   // 登录失效时本体会改会话状态，页面跟着重画
      if (x && rev === vipRev && saveCard('vip', { name: x.name, avatar: x.avatar })) nk.ui.refresh();
    }
  } catch (e) { asked[who] = Date.now() - ASK_REST + 60000; }   // 没问到：照旧显示存着的，过一分钟再说
}
const VIP_FROM = [{ value: 'login', label: '沿用登录账号' }, { value: 'own', label: '单独登录' }];
/** 排查信息：两个账号各走哪条、歇着哪些、最近换过几次。没有账号、歌曲和人的编号 */
async function debugInfo() {
  const part = (g, more) => ['【' + g.name + '】' + more + LANES.find((x) => x.value === g.mode()).label + ' · ' + laneText(g)]
    .concat(g.rests().map((id) => '歇着 ' + id + ' ' + g.why(id) + ' 到 ' + clock(g.until(id))))
    .concat(g.log().map((x) => clock(x.at) + ' ' + x.key + ' ' + NAMES[x.from] + ' → ' + NAMES[x.to] + ' ' + WHY[x.why]));
  const from = await vipFrom();
  return ['网易云 ' + VERSION + ' · 接口版本 ' + API_VERS.find((x) => x.value === apiVerMode()).label].concat(part(loginLanes, ''), part(playLanes, VIP_FROM.find((x) => x.value === from).label + ' · '))
    .concat(from === 'own' ? ['单独登录的账号取歌时换没换接口，这里看不到'] : [])
    .concat((nk.store.get('streamLog') || []).map((x) => clock(x.at) + ' 取歌 要' + TIERS[x.want] + ' 给' + TIERS[x.at] + ' ' + x.kbps + 'kbps' + (x.has >= 0 ? ' 这首最高' + TIERS[x.has] : '') + ' fee=' + x.fee + ' ' + NAMES[x.ch])).join('\n');
}
/** Beta 插件交过来的登录和设置（用户在 Beta 的设置页点「搬过去」才会来）：这边已经登录了就不动 */
async function takeOver(d) {
  if (nk.store.get('transport') == null && laneMode(d.transport) !== 'auto') { loginLanes.setMode(d.transport); if (playLanes.mode() === 'auto') playLanes.setMode(d.transport); }
  const had = loggedIn();
  if (!had) { if (!d.cookie) return { ok: true, login: 'none' }; saveCookie(d.cookie); }
  let name = ''; try { const a = await me(); if (a) name = a.profile.nickname || ''; } catch (e) { /* 名字只是给人看的 */ }
  return { ok: true, login: had ? 'kept' : 'moved', name };
}

nk.register({
  // 「一起听」插件发来的请求（宿主 bus）：别的插件一律不理
  async onPluginMessage({ from, topic, data }) {
    if (from === 'netease_beta' && topic === 'beta.move') return takeOver(data || {});
    if (from !== TOGETHER_PEER) return null;
    const d = data || {};
    if (Object.prototype.hasOwnProperty.call(TOGETHER, topic)) return together(topic, d);
    switch (topic) {
      case 'me': { if (!loggedIn()) return null; const a = await this.account(); return a && { uid: a.uid, name: a.name }; }
      case 'songs': return details((d.ids || []).map(String).filter((x) => /^\d+$/.test(x)).slice(0, 1000));
      case 'link': return resolveShare(d.url);
      default: return null;
    }
  },
  // 宿主媒体规则：封面 / 音频 / MV CDN 需要的请求头与封面缩略图尺寸参数（宿主 0.6.9+ 读取）
  media: [
    { hosts: ['126.net', '163.com'], headers: { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
      image: { contains: '/obj/', query: 'imageView=1&thumbnail={s}x{s}&type=webp', sizes: [160, 256, 512, 768], keepHttp: true } },
    { hosts: ['music.126.net'], image: { query: 'param={s}y{s}', sizes: [160, 256, 512, 768], keepHttp: true } },
    // 私信里的图片、视频可能放在这几个网易自己的存储域名上
    { hosts: ['127.net', 'netease.com', 'netease.im'], headers: { Referer: 'https://music.163.com/' } },
  ],
  // ---------- 搜索 ----------
  async search(q, type, page) {
    switch (type) {
      case 'album': return ((await searchRes(q, 10, page)).albums || []).map(albumOf);
      case 'playlist': return ((await searchRes(q, 1000, page)).playlists || []).map(plOf);
      case 'artist': return ((await searchRes(q, 100, page)).artists || []).map(o => artistOf(o));
      case 'user': return ((await searchRes(q, 1002, page)).userprofiles || []).map(userBrief);
      case 'lyric': return await this.searchLyric(q, page);
      default: return fullSongs((await searchRes(q, 1, page)).songs);
    }
  },
  async suggest(q) { return [...new Set((((await apiVer('search/suggest/keyword/get', 'search/suggest/keyword', { s: q }, 'result')).result || {}).allMatch || []).map(a => a.keyword).filter(Boolean))]; },
  async hotSearch() { return ((await api('hotsearchlist/get', {}, 'data')).data || []).map(a => a.searchWord).filter(Boolean); },
  /** 9.6.48 搜索框默认推荐词 */
  async defaultSearchKeyword() {
    const j = await apiVer('search/default/keyword/get/v2', 'search/defaultkeyword/get', {}, 'data');
    const d = j.data || {};
    return { show: d.showKeyword || d.realkeyword || '', keyword: d.realkeyword || d.showKeyword || '' };
  },
  /** 9.6.48 独立音质 / 版权权限预检（批量） */
  async songPrivileges(ids) {
    const list = (ids || []).map((x) => ({ id: Number(x) })).filter((x) => x.id > 0);
    if (!list.length) return [];
    const j = await api('song/enhance/privilege', { c: JSON.stringify(list) }, 'data');
    return (j.data || []).map((p) => ({
      id: String(p.id), fee: p.fee || 0, st: p.st || 0, maxbr: p.maxbr || 0,
      playMaxLevel: p.playMaxLevel || '', downloadMaxLevel: p.downloadMaxLevel || '',
      playable: (p.st || 0) >= 0 && p.fee !== 4,
    }));
  },
  /** 9.6.48 独立歌词搜索 */
  async searchLyric(q, page) {
    const d = { s: q, limit: 30, offset: ((page || 1) - 1) * 30 };
    try {
      const j = await api('search/resource/lyric', d, 'data');
      const items = ((j.data && j.data.resources) || (j.result && j.result.songs) || []);
      return items.length ? fullSongs(items) : fullSongs((await searchRes(q, 1006, page)).songs);
    } catch (e) {
      return fullSongs((await searchRes(q, 1006, page)).songs);
    }
  },
  /** 9.6.48 独立播客 / 声音列表搜索 */
  async searchVoices(q, page) {
    const d = { keyword: q, limit: 30, offset: ((page || 1) - 1) * 30 };
    const j = await api('search/voicelist/get', d, 'data');
    const list = ((j.data && j.data.resources) || (j.data && j.data.list) || []);
    return list.map((x) => {
      const b = x.baseInfo || x;
      return { id: String(b.id || ''), name: b.name || '', cover: pic(b.coverUrl || b.picUrl), desc: b.description || b.rcmdText || '', count: b.programCount || 0 };
    }).filter((x) => x.id);
  },
  /** 9.6.48 共享歌单：协作者、邀请、退出 */
  async sharedPlaylistContributors(id) {
    const j = await api('playlist/shared/contributors/get', { playlistId: id }, 'data');
    return ((j.data && j.data.contributors) || j.data || []).map(userBrief);
  },
  async sharedPlaylistInvite(id, userIds) {
    return api('playlist/shared/invite', { playlistId: id, userIds: JSON.stringify((userIds || []).map(Number)) }, WRITE);
  },
  async sharedPlaylistQuit(id) {
    return api('playlist/shared/quit', { playlistId: id }, WRITE);
  },
  /** 9.6.48 播客播放倍速同步 */
  async podcastSpeed() {
    const j = await api('podcast/playback/speed/get', {}, 'data');
    return Number((j.data && (j.data.speed || j.data.rate)) || 1);
  },
  async setPodcastSpeed(speed) {
    const s = Math.max(0.5, Math.min(3, Number(speed) || 1));
    await api('podcast/playback/speed/set', { speed: s }, WRITE);
    return s;
  },
  /** 9.6.48 精品歌单分类与列表 */
  async highqualityTags() {
    const j = await api('playlist/highquality/tags', {}, 'tags');
    return (j.tags || []).map((t) => t.name).filter(Boolean);
  },
  async highqualityPlaylists(cat, limit, before) {
    const j = await api('playlist/highquality/list', { cat: cat || '全部', limit: limit || 30, lasttime: before || 0, total: true }, 'playlists');
    return { items: (j.playlists || []).map(plOf), more: !!j.more, lasttime: Number(j.lasttime || 0) };
  },
  /** 9.6.48 MV 全量筛选 / 最新 / 网易出品 */
  async mvAll(area, type, order, offset, limit) {
    const j = await api('mv/all', { area: area || '全部', type: type || '全部', order: order || '上升最快', offset: offset || 0, limit: limit || 30, total: true }, 'data');
    return { items: (j.data || []).map(mvOf), more: !!j.hasMore };
  },
  async mvFirst(area, limit) {
    const j = await api('mv/first/allarea', { area: area || '', limit: limit || 30 }, 'data');
    return (j.data || []).map(mvOf);
  },
  async mvExclusive(offset, limit) {
    const j = await api('mv/exclusive/rcmd', { offset: offset || 0, limit: limit || 30 }, 'data');
    return { items: (j.data || []).map(mvOf), more: !!j.more };
  },
  /** 9.6.48 近期热评与音乐人空降评论 */
  async recentHotComments(id, limit) {
    const j = await api('comment/recenthotcomment/get', { resourceId: String(id), resourceType: 4, limit: limit || 20 }, 'data');
    return ((j.data && j.data.comments) || j.hotComments || []).map(commentOf);
  },
  async musicianComments(id, limit) {
    const j = await api('resource/comments/musiciansaid/get', { resourceId: String(id), resourceType: 4, limit: limit || 20 }, 'data');
    return ((j.data && j.data.comments) || []).map(commentOf);
  },
  /** 9.6.48 专辑 / 歌单 / 播客播放记录 */
  async recentAlbums(limit) {
    const j = await api('play-record/album/list', { limit: Math.min(Math.max(Number(limit) || 50, 1), 200) }, 'data');
    return ((j.data && j.data.list) || []).map((x) => x.data || x).filter((a) => a && a.id).map(albumOf);
  },
  async recentPlaylists(limit) {
    const j = await api('play-record/playlist/list', { limit: Math.min(Math.max(Number(limit) || 50, 1), 200) }, 'data');
    return ((j.data && j.data.list) || []).map((x) => x.data || x).filter((p) => p && p.id).map(plOf);
  },
  async recentRadios(limit) {
    const j = await api('play-record/djradio/list', { limit: Math.min(Math.max(Number(limit) || 50, 1), 200) }, 'data');
    return ((j.data && j.data.list) || []).map((x) => x.data || x).filter((o) => o && o.id).map((o) => ({
      id: String(o.id), name: o.name || '', cover: pic(o.picUrl), desc: o.rcmdtext || o.desc || '', count: o.programCount || 0,
    }));
  },
  /** 9.6.48 播客详情 / 节目详情 / 收藏声音 */
  async radioDetail(id) {
    const j = await api('djradio/v4/get', { id: Number(id) }, 'data');
    const o = j.data || j.djRadio || {};
    return { id: String(o.id || id), name: o.name || '', cover: pic(o.picUrl), desc: o.desc || o.rcmdText || '', count: Number(o.programCount || 0), subed: !!o.subed };
  },
  async programDetail(id) {
    const j = await api('dj/program/detail', { id: Number(id) }, 'program');
    const o = j.program || j.data;
    if (!o || !o.mainSong) return null;
    const t = song(o.mainSong);
    return Object.assign(t, { title: o.name || t.title, cover: pic(o.coverUrl) || t.cover, artist: (o.dj && o.dj.nickname) || t.artist, duration: o.duration || t.duration });
  },
  async collectVoice(id, on) {
    return api('dj/voice/collect', { id: Number(id), t: on ? 1 : 2 }, WRITE);
  },
  /** 9.6.48 一起听扩展：共同喜欢 / 累计统计 / 互动表情 */
  async togetherCommonLiked(roomId) {
    const j = await api('listen/together/common/liked/song/report', { roomId: String(roomId || '') }, 'data');
    return j.data || {};
  },
  async togetherStats(roomId) {
    const j = await api('listen/together/relation/statistics/get/v2', { roomId: String(roomId || '') }, 'data');
    const d = j.data || {};
    return { duration: Number(d.listenDuration || d.duration || 0), count: Number(d.songCount || d.count || 0) };
  },
  async togetherEmoticons() {
    const j = await api('listen/together/emoticon/get', {}, 'data');
    return (j.data && (j.data.emoticons || j.data.list)) || [];
  },
  async details(ids) { return details(ids); },
  /** 只查一首：别的设备接着放时，用它确认这首还在 */
  async track(id) { return (await details([String(id)]))[0] || null; },

  // ---------- 播放 / 歌词 ----------
  async stream(id, quality) {
    const r = await fetchStream(id, quality);
    if (r.item ? !r.low : !r.vip) return r.item || { error: r.error };
    // vip 是交给 resolvePlayback 的：会员账号用谁、走哪条。restriction 会让本体去找单独登录的账号：vip 是放不了，quality 是完整但音质偏低（老本体不认，照常放这份）。
    // 沿用时不写；只有试听的照写，本体靠它知道这不是整首
    const from = await vipFrom(), vip = Object.assign({ from, has: tops.has(String(id)) ? tops.get(String(id)) : -1 }, playLanes.hint());
    if (r.item) return from === 'own' ? Object.assign({}, r.item, { restriction: 'quality', vip }) : r.item;
    // 放不了整首就放试听；单独登录了会员账号时，本体先拿那个号去取整首，取不到才放这段
    if (r.trial) return Object.assign(r.trial, { trial: true, restriction: 'vip', message: '当前只能放试听片段，需要 VIP', vip });
    return from === 'own' ? { error: r.error, restriction: 'vip', vip } : { error: r.error };
  },
  /** 登录账号因为会员限制放不了、或者给的音质偏低时，本体拿单独登录的会员账号来取一次在线播放地址；读不到、也不碰登录账号。选了沿用就不取 */
  async resolvePlayback(id, quality, primary, ctx) {
    const vip = (primary && primary.vip) || {};
    if (vip.from === 'login') return null;
    const ck = authCookie(ctx && ctx.credential && ctx.credential.cookie);
    if (!ck) return { status: 'relogin' };
    const own = { cookie: ck };
    vipLanes.adopt(vip);
    if (vip.has >= 0) tops.set(String(id), vip.has);
    // 登录账号已经给了完整的：不比那份好就不用
    const least = primary && primary.restriction === 'quality' ? LEVELS.indexOf(primary.level) : -1;
    try {
      const r = await fetchStream(id, quality, own);
      if (r.item && LEVELS.indexOf(r.item.level) > least) return Object.assign({ status: 'ok', badge: '会员账号' }, r.item);
      const j = (await call('w/nuser/account/get', {}, { ok: (x) => !!x.profile, both: true, cookie: ck })).j;
      return [200, 301].includes(codeOf(j)) && !j.profile ? { status: 'relogin' } : null;
    } catch (e) { return { status: 'temporaryError' }; }
  },
  /** 单独登录的会员账号是谁：本体在读不到本机存储的独立环境里调，只交回名字和头像 */
  async sessionProfile(ctx) {
    const ck = authCookie(ctx && ctx.credential && ctx.credential.cookie);
    if (!ck) return { status: 'relogin' };
    const j = (await call('w/nuser/account/get', {}, { ok: (x) => !!x.profile, both: true, cookie: ck })).j;
    return j.profile ? cardOf(j.profile) : [200, 301].includes(codeOf(j)) ? { status: 'relogin' } : null;
  },
  async lyric(id) {
    const j = await apiVer('song/lyric/v1', 'song/lyric', { id, lv: -1, tv: -1, rv: -1, kv: -1, yv: -1, ytv: -1, _nmclfl: 1 }, { ok: (x) => !!(x.lrc || x.yrc || x.nolyric || x.uncollected) });
    return { lrc: (j.lrc && j.lrc.lyric) || '', tr: (j.tlyric && j.tlyric.lyric) || null, yrc: (j.yrc && j.yrc.lyric) || null };
  },

  // ---------- 歌单 / 专辑 / 歌手 / 用户 ----------
  async playlist(id) {
    const ids = ((await apiVer('playlist/v4/detail', 'v6/playlist/detail', { id, n: 0, s: 0 }, 'playlist')).playlist || {}).trackIds || [];
    return details(ids.map(x => String(x.id)));
  },
  async playlistSubscribed(id) { return !!(((await apiVer('playlist/v4/detail', 'v6/playlist/detail', { id, n: 0, s: 0 }, 'playlist')).playlist || {}).subscribed); },
  async album(id) {
    const j = await api('v1/album/' + id, {}, 'album');
    if (!j.album) throw new Error('没有找到这张专辑');
    const al = albumOf(j.album);
    return { album: al, tracks: (j.songs || []).map(s => { const t = song(s); if (!t.cover) t.cover = al.cover; return t; }) };
  },
  async artist(id) {
    try {
      const j = await api('v1/artist/' + id, {}, 'artist');
      if (!j.artist) return null;
      const a = j.artist;
      return { name: a.name, cover: pic(a.picUrl), desc: a.briefDesc || '', songs: a.musicSize || 0, albums: a.albumSize || 0, followed: !!a.followed, tracks: (j.hotSongs || []).map(song) };
    } catch (e) {
      // 没有这位歌手（id 不存在 404、id 不是数字 400）：返回 null，本体显示「歌手不存在」
      if (/（(404|400)）$/.test(e.message || '')) return null;
      if (/^网络错误/.test(e.message || '')) throw e;
      // 老接口答得不对时，换成 头部信息 + 热门 50 首
      const d = (await api('artist/head/info/get', { id }, 'data')).data; if (!d || !d.artist) throw e;
      const a = d.artist, hot = (await api('artist/top/song', { id }, 'songs')).songs || [];
      return { name: a.name, cover: pic(a.cover || a.avatar), desc: a.briefDesc || '', songs: a.musicSize || 0, albums: a.albumSize || 0, followed: !!(d.user && d.user.followed), tracks: hot.map(song) };
    }
  },
  async artistAlbums(id, offset, limit) {
    const j = await api('artist/albums/' + id, { limit: limit || 60, offset: offset || 0, total: true }, 'hotAlbums');
    return { items: (j.hotAlbums || []).map(albumOf), more: !!j.more };
  },
  async user(id) {
    const j = await api('v1/user/detail/' + id, {}, 'profile'), p = j.profile; if (!p) throw new Error('没有找到这个用户');
    return { uid: String(id), name: p.nickname, avatar: pic(p.avatarUrl), bg: pic(p.backgroundUrl), signature: p.signature || '', level: j.level || 0, listened: j.listenSongs || 0, follows: p.follows || 0, fans: p.followeds || 0, followed: !!p.followed, createDays: j.createDays || 0 };
  },
  // 关注 / 粉丝：都按最新关注的在前，offset 翻页
  async userFollows(u, offset, limit) {
    const j = await api('user/getfollows/' + u, { offset: offset || 0, limit: limit || 30, order: true }, 'follow');
    return { items: (j.follow || []).map(userBrief), more: !!j.more };
  },
  async userFans(u, offset, limit) {
    const j = await api('user/getfolloweds', { userId: u, time: '0', offset: offset || 0, limit: limit || 30, getcounts: 'true' }, { ok: (x) => !!x.followeds, app: { rel: 'user/getfolloweds/' + u } });
    return { items: (j.followeds || []).map(userBrief), more: !!j.more };
  },
  async userPlaylists(u) {
    const a = (await api('user/playlist', { uid: u, limit: 200, offset: 0, includeVideo: true }, 'playlist')).playlist || [];
    return a.map((p, i) => Object.assign(plOf(p), { liked: i === 0 || p.specialType === 5, mine: String((p.creator || {}).userId) === String(u) }));
  },

  // ---------- 发现 ----------
  async daily() {
    if (loggedIn()) try { const d = ((await api('v3/discovery/recommend/songs', {}, 'data.dailySongs')).data || {}).dailySongs; if (d && d.length) return d.map(song); } catch (e) {}
    const a = (await api('v1/discovery/new/songs', { areaId: 0, total: true }, 'data')).data || [];
    return details(a.slice(0, 30).map(s => String(s.id)));
  },
  // 私人 FM：不带模式就是默认推荐；带模式走 radio/get 的 mode / subMode（场景模式写成 SCENE_RCMD:子模式）
  async fmModes() {
    return [
      { id: 'DEFAULT', name: '推荐' }, { id: 'FAMILIAR', name: '熟悉' }, { id: 'EXPLORE', name: '探索' },
      { id: 'SCENE_RCMD:EXERCISE', name: '运动' }, { id: 'SCENE_RCMD:FOCUS', name: '专注' }, { id: 'SCENE_RCMD:NIGHT_EMO', name: '夜晚' },
    ];
  },
  async fm(mode) {
    if (!mode || mode === 'DEFAULT') return ((await api('v1/radio/get', {}, 'data')).data || []).map(song);
    const [m, sub] = String(mode).split(':');
    const d = (await api('v1/radio/get', sub ? { mode: m, subMode: sub, limit: 3 } : { mode: m, limit: 3 }, 'data')).data || [];
    // 个别模式（账号听歌太少时）可能给空的：退回默认推荐，FM 不会断
    return d.length ? d.map(song) : ((await api('v1/radio/get', {}, 'data')).data || []).map(song);
  },
  async fmTrash(id) { await api('radio/trash/add', { songId: id, alg: 'RT', time: 25 }, WRITE_WEB); },
  async toplists() {
    let a; try { a = (await apiVer('toplist/detail/v2', 'toplist', {}, 'list')).list; } catch (e) {}
    if (!a) a = (await plainGet('/api/toplist')).list || [];
    return a.map(o => Object.assign(plOf(o), { desc: o.updateFrequency || '' }));
  },
  async recPlaylists() { return ((await api('personalized/playlist', { limit: 30, total: true, n: 1000 }, 'result')).result || []).map(plOf); },
  async categories() {
    const l = (await api('playlist/catalogue', {}, 'sub')).sub || [];
    return ['全部'].concat(l.filter(x => x.hot).concat(l.filter(x => !x.hot)).map(x => x.name));
  },
  async square(cat, offset) { const j = await api('playlist/list', { cat, order: 'hot', limit: 30, offset, total: true }, 'playlists'); return { items: (j.playlists || []).map(plOf), more: !!j.more }; },
  async newAlbums(area, offset) { return ((await api('album/new', { limit: 30, offset, total: true, area }, 'albums')).albums || []).map(albumOf); },
  async newSongs(area) {
    const l = ((await api('v1/discovery/new/songs', { areaId: area, total: true }, 'data')).data || []).map(song);
    return l.some(t => !t.cover) ? details(l.map(t => t.id)) : l;
  },
  async historyDates() { if (!loggedIn()) throw new Error('请先登录'); return ((await api('discovery/recommend/songs/history/recent', {}, 'data')).data || {}).dates || []; },
  // 风格日推：风格分几组（曲风、情绪、场景、语种…），一次只能选同一组里的几个标签；选择存在账号上
  async dailyStyles() {
    if (!loggedIn()) throw new Error('请先登录');
    return (((await api('homepage/daily/song/config/get', {}, 'data')).data || {}).categorys || []).map(styleGroup).filter(g => g.id && g.tags.length);
  },
  async dailyStyleSongs() {
    if (!loggedIn()) throw new Error('请先登录');
    const d = (await api('homepage/category/daily/song/list', {}, 'data')).data || {};
    const g = d.tags ? styleGroup(d.tags) : null;
    return { items: (d.dailySongs || []).map(song), picked: g && g.id ? { group: g.id, tags: g.tags.map(t => t.id) } : null };
  },
  async setDailyStyle(group, tags) {
    const j = await api('homepage/daily/song/tag/save', { tags: JSON.stringify({ tagIds: (tags || []).map(Number), categoryId: Number(group) }) }, WRITE_WEB);
    if (j.data && j.data.saveSuccess === false) throw new Error('网易云没有保存这个风格');
  },
  // 心动模式：以一首歌为起点，从歌单（通常是「我喜欢」）里挑歌，夹着相似推荐。
  // 推荐进来的曲目带 rec: true（本体在队列里标「荐」）：接口每项的 recommended 为 true 的就是；
  // 接口没给这个字段时，退回按歌单比对，不在歌单里的算推荐
  async heartbeat(id, playlistId) {
    if (!loggedIn()) throw new Error('请先登录');
    const d = ((await api('playmode/intelligence/list', { songId: id, type: 'fromPlayOne', playlistId, startMusicId: id, count: 1 }, 'data')).data || []).filter(o => o && o.songInfo);
    let isRec = (o) => o.recommended === true;
    if (d.length && !d.some(o => typeof o.recommended === 'boolean')) {
      const ids = new Set(((((await apiVer('playlist/v4/detail', 'v6/playlist/detail', { id: playlistId, n: 0, s: 0 }, 'playlist')).playlist || {}).trackIds) || []).map(x => String(x.id)));
      isRec = (o) => ids.size > 0 && String(o.songInfo.id) !== String(id) && !ids.has(String(o.songInfo.id));
    }
    return d.map(o => isRec(o) ? Object.assign(song(o.songInfo), { rec: true }) : song(o.songInfo));
  },
  async historySongs(date) { return (((await api('discovery/recommend/songs/history/detail', { date }, 'data')).data || {}).songs || []).map(song); },
  async simiSongs(id) { return details(((await api('v1/discovery/simiSong', { songid: id, limit: 50, offset: 0 }, 'songs')).songs || []).map(s => String(s.id))); },
  async simiArtists(id) { return ((await api('discovery/simiArtist', { artistid: id }, 'artists')).artists || []).map(o => artistOf(o)); },
  /** 音乐百科：歌曲「相关信息」页里的 SONG_PLAY_ABOUT_SONG_BASIC 区块（曲风、推荐标签、语种、BPM、获奖、影视节目…），不登录也能拿 */
  async songWiki(id) {
    const j = await api('song/play/about/block/page', { songId: String(id) }, 'data');
    const blk = ((j.data || {}).blocks || []).find(b => b && b.code === 'SONG_PLAY_ABOUT_SONG_BASIC');
    if (!blk) return { items: [] };
    const txt = (a) => (a || []).map(x => x && (x.text || x.title)).filter(Boolean);
    // 乐谱 / 乐评只有数量和入口，脱离网易云 App 没有意义，不列
    const items = (blk.creatives || []).filter(cr => cr && !['sheet', 'songComment'].includes(cr.creativeType)).map(cr => {
      const ui = cr.uiElement || {};
      const res = (cr.resources || []).map(r => (((r || {}).uiElement || {}).mainTitle || {}).title);
      const values = [...new Set([...txt(ui.textLinks), ...txt(ui.labels), ...txt(ui.descriptions), ...txt(ui.buttons), ...res].map(v => String(v || '').trim()).filter(Boolean))];
      return { title: (ui.mainTitle || {}).title || '', values };
    }).filter(x => x.title && x.values.length);
    return { items };
  },
  async simiPlaylists(id) { return ((await api('discovery/simiPlaylist', { songid: id, limit: 50, offset: 0 }, 'playlists')).playlists || []).map(plOf); },

  // ---------- 评论 ----------
  async comments(id, hot, offset, before) {
    // 新接口的楼中楼条数更全；它答得不对时用老接口
    const { j: n } = await call('v2/resource/comments', {
      threadId: 'R_SO_4_' + id, pageNo: Math.floor(offset / 20) + 1, pageSize: 20, cursor: hot ? 'normalHot#' + offset : String(before || 0), sortType: hot ? 2 : 3, showInner: true,
    }, { ok: (x) => !!x.data && Array.isArray(x.data.comments) });
    if (n.data && Array.isArray(n.data.comments)) return { items: n.data.comments.map(commentOf), total: n.data.totalCount || 0 };
    const j = await api((hot ? 'v1/resource/hotcomments/R_SO_4_' : 'v1/resource/comments/R_SO_4_') + id, { rid: id, limit: 20, offset, beforeTime: before || 0 }, hot ? 'hotComments' : 'comments');
    return { items: ((hot ? j.hotComments : j.comments) || []).map(commentOf), total: j.total || 0 };
  },
  async commentFloor(id, parent, cursor) {
    const d = (await apiVer('v2/resource/comment/floor/get', 'resource/comment/floor/get', { parentCommentId: parent, threadId: 'R_SO_4_' + id, time: cursor, limit: 20 }, 'data')).data || {};
    const items = (d.comments || []).map(commentOf);
    return { items, next: d.hasMore ? (d.time || (items.length ? items[items.length - 1].time : -1)) : -1 };
  },
  async commentLike(id, cid, on) { await api(`v1/comment/${on ? 'like' : 'unlike'}`, { threadId: 'R_SO_4_' + id, commentId: cid }, WRITE_WEB); },
  async commentPost(id, content, replyTo) {
    const d = { threadId: 'R_SO_4_' + id, content }; if (replyTo) d.commentId = replyTo;
    await api(`resource/comments/${replyTo ? 'reply' : 'add'}`, d, WRITE_WEB);
  },

  // ---------- 账号 ----------
  async account() {
    if (!loggedIn()) return null;
    // 登录失效返回 null（宿主据此显示未登录）；网络错误、风控照常抛错，宿主会沿用上次的账号并重试
    const a = await me(), p = a && a.profile; asked.login = Date.now(); if (!p) { uidCache = null; saveCard('login', null); return null; }
    uidCache = String(p.userId); saveCard('login', cardOf(p));
    return { uid: uidCache, name: p.nickname, avatar: pic(p.avatarUrl) };
  },
  // ---------- 编辑个人资料（宿主 profile.edit） ----------
  async profileInfo() {
    const p = (await mustMe()).profile;
    let d = {};
    try { d = await api('v1/user/detail/' + p.userId, {}, 'profile'); } catch (e) { d = {}; }
    const dp = d.profile || {};
    // 没填生日时网易云给负数或 1900 年前后，按没设置算
    const bd = Number(p.birthday);
    const ip = (d.ipLocation && d.ipLocation.location) || (dp.ipLocation && dp.ipLocation.location) || '';
    return {
      name: p.nickname || '', avatar: pic(p.avatarUrl), signature: p.signature || '', gender: p.gender || 0,
      uid: String(p.userId), birthday: bd > -2208988800000 ? bd : 0,
      province: Number(p.province) || 0, city: Number(p.city) || 0, region: regionName(p.province, p.city),
      createTime: Number(p.createTime || dp.createTime) || 0, level: Number(d.level) || 0, ipLocation: ip,
      fields: ['name', 'signature', 'gender', 'birthday', 'region'],
    };
  },
  // 地区选择器用的省市表
  async regions() { return regionList(); },
  // 网易云的资料接口要整份提交：先读一遍，只换掉这次传来的那几项
  async updateProfile(info) {
    info = info || {};
    const p = (await mustMe()).profile;
    const { j } = await call('user/profile/update', {
      avatarImgId: '0',
      birthday: info.birthday != null ? Number(info.birthday) : p.birthday,
      province: info.province != null ? Number(info.province) : p.province,
      city: info.city != null ? Number(info.city) : p.city,
      gender: info.gender != null ? Number(info.gender) : (p.gender || 0),
      nickname: info.name != null ? String(info.name) : p.nickname,
      signature: info.signature != null ? String(info.signature) : (p.signature || ''),
    }, { write: true, fine: [505] });
    if (j.code === 505) throw new Error('这个昵称已经有人用了');
    if (j.code !== 200) throw new Error((j.message || j.msg || '保存失败') + '（' + j.code + '）');
  },
  // 换头像：传图后把图片 id 设成头像
  async avatarUpload(jpegBase64) {
    await api('user/avatar/upload/v1', { imgid: await nosUpload(jpegBase64, 'avatar_') }, WRITE);
  },
  // 自己的会员：黑胶 SVIP / 黑胶 VIP / 音乐包里还没过期的那个，带黑胶等级和到期时间；不是会员返回 null
  async vipInfo() {
    if (!loggedIn()) return null;
    const u = await uid(), now = Date.now();
    let d = null;
    try { d = (await api('music-vip-membership/client/vip/info', { userId: u }, 'data')).data; } catch (e) { d = null; }
    if (d) {
      const live = (o) => o && Number(o.expireTime) > now ? Number(o.expireTime) : 0;
      const level = Number(d.redVipLevel) > 0 ? Number(d.redVipLevel) : 0;
      const sv = live(d.redplus), v = live(d.associator), pk = live(d.musicPackage);
      if (sv) return { name: '黑胶 SVIP', level, expireAt: sv };
      if (v) return { name: '黑胶 VIP', level, expireAt: v };
      if (pk) return { name: '音乐包', level: 0, expireAt: pk };
      return null;
    }
    // 会员接口没拿到：退回账号里的会员类型（没有等级和到期时间）
    const a = (await mustMe()).account || {};
    if (a.vipType === 11) return { name: '黑胶 VIP' };
    if (a.vipType === 10) return { name: '音乐包' };
    return null;
  },
  async myPlaylists() { if (!loggedIn()) return []; const u = await uid(); return this.userPlaylists(u); },
  async like(id, on) { await api('radio/like', { alg: 'itembased', trackId: id, like: on, time: '3' }, WRITE_WEB); },
  async createPlaylist(name, priv) { const j = await api('playlist/create', { name, privacy: priv ? '10' : '0', type: 'NORMAL' }, WRITE_WEB); return String((j.playlist && j.playlist.id) || j.id || ''); },
  async deletePlaylist(id) { await api('playlist/remove', { ids: `[${id}]` }, WRITE_WEB); },
  async editPlaylist(pid, op, ids) {
    const { j } = await call('playlist/manipulate/tracks', { op, pid, trackIds: JSON.stringify(ids), imme: 'true' }, { write: true, fine: [502] });
    if (j.code === 502) throw new Error('歌曲已经在歌单里了');
    if (j.code !== 200) throw new Error((j.message || '操作失败') + '（' + j.code + '）');
  },
  // ---------- 编辑自建歌单（宿主 playlist.edit） ----------
  async playlistInfo(id) {
    const p = (await api('v6/playlist/detail', { id, n: 0, s: 0 }, 'playlist')).playlist || {};
    return { name: p.name || '', cover: pic(p.coverImgUrl), desc: p.description || '' };
  },
  async updatePlaylist(id, info) {
    info = info || {};
    if (info.name != null) await api('playlist/update/name', { id, name: String(info.name) }, WRITE);
    if (info.desc != null) await api('playlist/desc/update', { id, desc: String(info.desc) }, WRITE);
  },
  // 换封面：先把 jpg 传到网易云的图床，再把图片 id 设成歌单封面。只有支持 nk.http bodyBase64 的宿主（playlist.edit）才会调它
  async playlistCover(id, jpegBase64) {
    await api('playlist/cover/update', { id, coverImgId: await nosUpload(jpegBase64, 'cover_') }, WRITE_WEB);
  },
  // 歌单曲目顺序：ids 是完整的新顺序
  async reorderPlaylist(pid, ids) {
    const { j } = await call('playlist/manipulate/tracks', { op: 'update', pid, trackIds: JSON.stringify(ids.map(Number)), imme: 'true' }, WRITE);
    if (j.code !== 200) throw new Error((j.message || '调整顺序失败') + '（' + j.code + '）');
  },
  async subscribePlaylist(id, on) { await api(`playlist/${on ? 'subscribe' : 'unsubscribe'}`, { id }, WRITE_WEB); },
  async followArtist(id, on) { await api(`artist/${on ? 'sub' : 'unsub'}`, { artistId: id, artistIds: `[${id}]` }, WRITE_WEB); },
  async followUser(id, on) { await api(`user/${on ? 'follow' : 'delfollow'}/${id}`, {}, WRITE_WEB); },
  async subAlbum(id, on) { await api(`album/${on ? 'sub' : 'unsub'}`, { id }, WRITE_WEB); },
  async subAlbums() { return ((await api('album/sublist', { limit: 200, offset: 0, total: true }, 'data')).data || []).map(albumOf); },
  async subArtists() { return ((await api('artist/sublist', { limit: 200, offset: 0, total: true }, 'data')).data || []).map(o => artistOf(o, true)); },
  async playRecord(u, week) {
    const j = await api('v1/play/record', { uid: u, type: week ? 1 : 0 }, week ? 'weekData' : 'allData');
    return ((week ? j.weekData : j.allData) || []).map(o => ({ track: song(o.song), count: o.playCount || o.score || 0 }));
  },
  async signin() {
    const { j } = await call('point/dailyTask', { type: 1 }, { write: true, fine: [-2], app: { data: { type: 0 } } });   // 手机签到是 0，网页签到是 1
    switch (j.code) { case 200: return { done: true, message: '签到成功，经验 +' + (j.point || 0) }; case -2: return { done: true, message: '今天已经签到过了' }; case 301: return { done: false, message: '请先登录' }; default: return { done: false, message: j.msg || '签到失败' }; }
  },
  async scrobbleStart(id) { await weblog('startplay', { id, type: 'song', mainsite: '1', mainsiteWeb: '1', content: 'id=' }); },
  async scrobble(id, seconds) { await weblog('play', { download: 0, end: 'playend', id, sourceId: '', time: seconds, type: 'song', wifi: 0, source: 'list', mainsite: '1', mainsiteWeb: '1', content: 'id=' }); },
  async cloud() {
    const out = [];
    for (let off = 0; off <= 3000;) {
      const j = await api('v1/cloud/get', { limit: 200, offset: off }, 'data'); const a = j.data || [];
      a.forEach(o => {
        const sim = o.simpleSong;
        if (sim && sim.name) { const t = song(sim); if (!t.cover && sim.al) t.cover = pic(sim.al.picUrl); out.push(t); }
        else out.push({ id: String(o.songId), title: o.songName || o.fileName, artist: o.artist || '未知艺人', album: o.album || '', duration: 0, cover: null });
      });
      if (!j.hasMore || !a.length) break; off += a.length;
    }
    return out;
  },

  // ---------- 私信（宿主 设置 → 尝鲜功能 里打开才会调） ----------
  /** 会话列表，新的在前 */
  async messageThreads(offset, limit) {
    dmLogin();
    const at = Number(offset) || 0, me = await uid(), j = await api('msg/private/users', { offset: at, limit: limit || 30, total: 'true' }, dmHas('msgs', 'users', 'list'));
    const raw = dmList(j, 'msgs', 'users', 'list'), rows = raw.map((x) => {
      const u = [x.fromUser, x.toUser, x.user].map(dmObj).find((o) => o && o.userId && String(o.userId) !== me);
      return u ? { user: dmUser(u), text: dmBrief(x.lastMsg !== undefined ? x.lastMsg : x.msg), time: Number(x.lastMsgTime || x.time) || 0, unread: Number(x.newMsgCount) || 0 } : null;
    }).filter(Boolean);
    const box = rows.find((r) => r.user.uid === DM_OFFICIAL);
    let items = rows.filter((r) => r !== box), folder = null;
    if (!at) { dmOfficials = null; dmBoxed = false; }
    if (box) dmBoxed = true;
    // 列表里既有「官方号消息」这一行，也有它里面的每个号。能开文件夹就收进去，不能（旧版宿主、没问到）就只留里面的号，两种都不重复
    if (nk.host.has('messages.folders') && dmBoxed) {
      if (!dmOfficials) dmOfficials = await officialThreads(rows).catch(() => null);
      const inside = dmOfficials && dmOfficials.items;
      if (inside && inside.length) {
        const known = new Set(inside.map((r) => r.user.uid));
        items = items.filter((r) => !known.has(r.user.uid));
        if (box) folder = Object.assign({}, box, { text: inside[0].text || box.text, time: inside[0].time || box.time, unread: inside.reduce((n, r) => n + r.unread, 0), folder: DM_OFFICIAL, items: inside });
      }
    }
    if (folder) items = items.concat(folder).sort((a, b) => b.time - a.time);
    return { items, more: dmMore(j), next: at + raw.length };
  },
  /** 「官方号消息」里面的会话 */
  async messageFolder(id) {
    dmLogin();
    if (String(id) !== DM_OFFICIAL) return { items: [], more: false };
    return dmOfficials = await officialThreads();
  },
  /** 告诉网易云和这个人的对话看过了，只清这一个；用户打开对话、看到内容之后宿主才调 */
  async markRead(id) {
    dmLogin();
    const to = String(id);
    // 空的用户号会把所有会话都清掉，不能发
    if (!/^[1-9]\d*$/.test(to) || to === DM_OFFICIAL) return false;
    const j = await api('communication/msg/unread/count/clean', { userId: to }, APP_WRITE);
    if (j.data === false || (dmObj(j.data) || {}).success === false) throw new Error('网易云没有记下已读');
    if (dmOfficials) dmOfficials.items.forEach((r) => { if (r.user.uid === to) r.unread = 0; });
    return true;
  },
  /** 和一个人的对话；before 是已经有的最早一条的时间，0 从最新的开始 */
  async messages(id, before, limit) {
    dmLogin();
    const me = await uid(), j = await api('msg/private/history', { userId: id, limit: limit || 30, time: before || 0, total: 'true' }, dmHas('msgs', 'list'));
    const items = dmList(j, 'msgs', 'list').map((x) => {
      const from = dmObj(x.fromUser) || {}, time = Number(x.time || x.lastMsgTime) || 0;
      return Object.assign({ id: String(x.id || x.msgId || ''), mine: String(from.userId || x.fromUserId || '') === me, time }, dmBody(x.msg !== undefined ? x.msg : x.lastMsg));
    });
    return { items, more: dmMore(j) };
  },
  /** 给一个人发一条文字 */
  async sendMessage(id, text) {
    const msg = String(text || '').trim();
    if (!msg) throw new Error('先写点什么');
    return dmSend(id, { type: 'text', msg });
  },
  /** 把一首歌或一张歌单分享给一个人，text 是附的一句话，可以空 */
  async shareMessage(id, kind, res, text) {
    if (!['song', 'playlist'].includes(kind) || !/^\d+$/.test(String(res))) throw new Error('这个不能用私信分享');
    return dmSend(id, { type: kind, id: String(res), msg: String(text || '').trim() });
  },
  /** 发图片的第一步：只上传（和换歌单封面同一个图床），还没有发给任何人；返回的东西交给 sendImage */
  async uploadImage(x) {
    dmLogin();
    const w = Math.round(Number((x || {}).w)), h = Math.round(Number((x || {}).h));
    if (!x || !x.base64 || !(w > 0) || !(h > 0)) throw new Error('这张图片读不了');
    const doc = String(await nosUpload(x.base64, 'msg_') || '');
    if (!/^\d+$/.test(doc)) throw new Error('网易云没有返回图片编号');
    return { doc, w, h };
  },
  /** 第二步：把传好的图发给一个人 */
  async sendImage(id, x) {
    if (!x || !/^\d+$/.test(String(x.doc)) || !(x.w > 0) || !(x.h > 0)) throw new Error('图片还没传好');
    return dmSend(id, { type: 'pic', picinfo: JSON.stringify({ picIdStr: String(x.doc), width: x.w, height: x.h, format: 'jpg', type: 0 }) });
  },
  /**
   * 发一张一起听的邀请卡片，和官方 App 里邀请好友是同一个接口，文字和头像由网易云自己填。
   * 参数是房间号、对方的用户号，知道房间类型（房间信息里的 ltType）时一起带上，和官方安卓客户端一样；发没发成看 data.result
   */
  async sendCard(id, card) {
    const room = String((card || {}).roomId || '');
    if (!card || card.type !== 'together' || !/^[\w-]{4,80}$/.test(room)) throw new Error('这张卡片发不了');
    const kind = /^\d{1,6}$/.test(String(card.ltType)) ? { ltType: String(card.ltType) } : {};
    const j = await dmOnce(id, 'listen/together/invite/message/send', (to) => Object.assign({ roomId: room, acceptorId: to }, kind));
    const r = dmObj(j.data) ? j.data.result : j.data;
    if (r === false) throw new Error((j.data && j.data.message) || j.message || '网易云没有发出这张卡片，可以改成发文字');
    if (r !== true) throw new Error('网易云没说发没发成，先看看和对方的对话');
    return true;
  },
  /** 视频消息的播放地址；没有返回 null */
  async messageVideo(id) {
    const s = String(id); if (/^https:/i.test(s)) return dmUrl(s) || null;
    const i = s.indexOf(':'); let vid = s.slice(i + 1);
    if (s.slice(0, i) === 'mlog') { const d = (await api('mlog/video/convert/id', { mlogId: vid })).data; vid = String((dmObj(d) || {}).vid || d || ''); }
    else if (/^\d+$/.test(vid)) return this.mvUrl(vid);
    const u = ((await api('cloudvideo/playurl', { ids: JSON.stringify([vid]), resolution: 1080 })).urls || [])[0];
    return (u && dmUrl(u.url)) || null;
  },
  /** 最近联系的人 */
  async messageContacts() {
    dmLogin();
    const me = await uid(), j = await api('msg/recentcontact/get', {}, dmHas('follow', 'follows', 'users', 'recentContacts', 'list'));
    return dmList(j, 'follow', 'follows', 'users', 'recentContacts', 'list').map((x) => dmObj(x && x.user) || x).filter((x) => x && x.userId && String(x.userId) !== me).map(dmUser);
  },

  // ---------- 尝鲜功能（宿主 设置 → 尝鲜功能 里打开才会调） ----------
  /** 账号最近播放：手机、电脑、网页上听过的都算，新的在前 */
  async recentPlays(limit) {
    const j = await api('play-record/song/list', { limit: Math.max(1, Math.min(Number(limit) || 100, 300)) }, 'data');
    return ((j.data || {}).list || []).map((x) => {
      const s = x.data || x.song || {};
      if (!s.id) return null;
      const m = x.multiTerminalInfo || {};
      return Object.assign(song(s), { playedAt: Number(x.playTime) || 0, device: m.osText || m.os || '' });
    }).filter(Boolean);
  },
  /** 副歌起止（毫秒），没有就是空数组 */
  async songChorus(id) {
    const j = await api('song/chorus', { ids: JSON.stringify([Number(id)]) }, APP_ONLY);
    return (j.chorus || j.data || []).filter((o) => String(o.id) === String(id) && o.startTime >= 0).map((o) => ({ start: o.startTime, end: o.endTime || 0 }));
  },
  /** 动态封面：没声音的短视频，没有就是 null */
  async dynamicCover(id) {
    const u = ((await api('songplay/dynamic-cover', { songId: Number(id) }, APP_ONLY)).data || {}).videoPlayUrl;
    return u ? { url: u.replace(/^http:/, 'https:') } : null;
  },
  /** 把一首本机的歌传到云盘；file 是宿主给的 {handle, name, ext, mime, size, md5, title, artist, album, bitrate}，文件内容由宿主按 handle 发出，不经过脚本 */
  async cloudUpload(file) {
    if (!loggedIn()) throw new Error('请先登录网易云');
    const bitrate = String(file.bitrate || 999000), bucket = 'jd-musicrep-privatecloud-audio-public';
    const base = file.name.replace(/\.[^.]+$/, '');
    const chk = await api('cloud/upload/check', { bitrate, ext: '', length: file.size, md5: file.md5, songId: '0', version: 1 }, APP_ONLY);
    const tok = (await api('nos/token/alloc', { bucket, ext: file.ext, filename: base.replace(/\s/g, '').replace(/\./g, '_') || 'unknown', local: false, nos_product: 3, type: 'audio', md5: file.md5 }, 'result')).result || {};
    if (!tok.resourceId) throw new Error('没有拿到上传凭证');
    if (chk.needUpload) {
      if (!tok.objectKey || !tok.token) throw new Error('没有拿到上传凭证');
      // 上传节点常是 http 的 IP 地址，照给的用，改成 https 证书对不上
      const l = await nk.http({ url: 'https://wanproxy.127.net/lbs?version=1.0&bucketname=' + bucket });
      let node = ''; try { node = (l.json().upload || [])[0] || ''; } catch (e) { /* 下面统一报 */ }
      if (!node) throw new Error('没有拿到上传服务器地址');
      const up = await nk.http({
        method: 'POST', url: node + '/' + bucket + '/' + tok.objectKey.replace(/\//g, '%2F') + '?offset=0&complete=true&version=1.0',
        headers: { 'x-nos-token': tok.token, 'Content-MD5': file.md5, 'Content-Type': file.mime || 'audio/mpeg' }, bodyFile: file.handle, timeout: 300,
      });
      if (up.status !== 200) throw new Error('文件上传失败（' + up.status + '）');
    }
    const info = await api('upload/cloud/info/v2', {
      md5: file.md5, songid: chk.songId, filename: file.name, song: file.title || base, album: file.album || '未知专辑', artist: file.artist || '未知艺术家', bitrate, resourceId: tok.resourceId,
    }, APP_WRITE);
    await api('cloud/pub/v2', { songid: info.songId }, APP_WRITE);
    // existed：网易云已经有这个文件，没有真的传
    return { id: String(info.songId || ''), existed: !chk.needUpload };
  },

  // ---------- MV / 电台 ----------
  async artistMvs(id) { return ((await api('artist/mvs', { artistId: id, limit: 30, offset: 0, total: true }, 'mvs')).mvs || []).map(mvOf); },
  async recMvs() { return ((await api('personalized/mv', {}, 'result')).result || []).map(mvOf); },
  async topMvs() { return ((await api('mv/toplist', { limit: 50, offset: 0, total: true, area: '' }, 'data')).data || []).map(mvOf); },
  async mvUrl(id) {
    for (const r of [1080, 720, 480]) { const u = ((await api('song/enhance/play/mv/url', { id, r }, 'data')).data || {}).url; if (u) return u.replace(/^http:/, 'https:'); }
    throw new Error('拿不到 MV 地址');
  },
  async hotRadios(offset) { return ((await api('djradio/hot/v1', { limit: 30, offset }, 'djRadios')).djRadios || []).map(o => ({ id: String(o.id), name: o.name, cover: pic(o.picUrl), desc: o.rcmdtext || o.category || '', count: o.programCount || 0 })); },
  async radioPrograms(rid) {
    return ((await apiVer('v1/dj/program/byradio', 'dj/program/byradio', { radioId: rid, limit: 100, offset: 0, asc: false }, 'programs')).programs || []).filter(o => o.mainSong).map(o => {
      const t = song(o.mainSong);
      return Object.assign(t, { title: o.name || t.title, cover: pic(o.coverUrl) || t.cover, artist: (o.dj && o.dj.nickname) || t.artist, duration: o.duration || o.mainSong.duration || t.duration });
    });
  },

  // ---------- 登录 ----------
  async loginModes() { return [{ id: 'qr', name: '网易云音乐 App 扫码' }]; },
  // 二维码从哪条接口拿的，就一直在哪条上查；key 前面记着是哪条
  async loginQr(mode, ctx) {
    const own = ctx && ctx.slot ? { cookie: '' } : {};
    const { j, ch } = await call('login/qrcode/unikey', { type: 1 }, Object.assign({ ok: (x) => !!x.unikey, app: { data: { type: 3 } } }, own));
    if (!j.unikey) throw new Error('获取二维码失败');
    return { text: 'https://music.163.com/login?codekey=' + j.unikey, key: ch + '|' + j.unikey, hint: own.cookie === undefined ? '用网易云音乐 App 扫码，并在手机上确认' : '用会员账号的网易云音乐 App 扫码，只用来在线播放，不影响登录账号' };
  },
  async loginCheck(key, ctx) {
    const slot = !!(ctx && ctx.slot), m = /^(eapi|weapi)\|(.+)$/.exec(String(key)) || [null, 'weapi', String(key)];
    const { j, setCookie } = await send(m[1], 'login/qrcode/client/login', { key: m[2], type: 1 }, Object.assign({ app: { data: { type: 3 } } }, slot ? { cookie: '' } : {}));
    switch (codeOf(j)) {
      case 800: return { state: 'expired' };
      case 801: return { state: 'wait' };
      case 802: return { state: 'scanned' };
      case 803: {
        const text = setCookie.join('; ') + ';' + (j.cookie || '');
        if (!slot) { saveCookie(text); return { state: 'done' }; }
        const ck = authCookie(text); if (!ck) throw new Error('没有拿到登录信息，请重新扫码');
        return { state: 'done', credential: { cookie: ck } };
      }
      default:
        // 要额外验证之类：这条先歇着，刷新出来的二维码会走另一条
        { const g = slot ? vipLanes : loginLanes; if (g.mode() === 'auto') g.restFor(m[1], 'login/qrcode/unikey', 'reply'); }
        throw new Error((j.message || j.msg || '网易云没有让这次登录通过') + '（' + codeOf(j) + '）');
    }
  },
  /** 粘贴 Cookie 登录（至少要有 MUSIC_U） */
  async setCookie(text) { saveCookie(text); return { state: 'done' }; },
  async logout() { nk.store.set('cookie', null); uidCache = null; low = {}; dmOfficials = null; dropCard('login'); },

  // ---------- 换设备时搬账号（宿主 accounts.migrate） ----------
  exportCredentials() { return loggedIn() ? { format: 'ncm-v1', cookie: cookie() } : null; },
  importCredentials(p) { try { saveCookie(p && p.cookie); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; } },
  async verifyCredentials() { try { return (await me()) ? { ok: true } : { ok: false, reason: 'expired' }; } catch (e) { return { ok: false, reason: 'network' }; } },

  // ---------- 设置 ----------
  // 有自己的设置页时，设置 → 播放 里只留一个入口，选项都在那一页；没有系统密钥库的设备打不开那一页，选项就直接放在这里
  settings: hasVipSlot ? [{ section: 'play', key: 'accounts', type: 'action', title: '账号和接口', button: '管理', action: 'openPage' }] : [
    { section: 'play', key: 'apiVer', type: 'select', title: '接口版本', default: 'auto', options: API_VERS },
    { section: 'play', key: 'transport', type: 'select', title: '登录账号接口', default: 'auto', options: LANES },
    { section: 'play', key: 'playTransport', type: 'select', title: '会员账号接口', default: 'auto', options: LANES },
    { section: 'play', key: 'lanes', type: 'action', title: '排查信息', button: '复制', action: 'copyInfo' },
  ],
  /** 插件自己的设置页（设置 → 播放 → 账号和接口，或者 插件详情 → 打开设置页）：两个账号各一块 */
  async render() {
    const card = (title, ...children) => ({ type: 'card', gap: 10, children: [{ type: 'text', text: title, weight: 700, size: 16 }, ...children] });
    const lane = (g, action) => [{ type: 'select', label: '接口', value: g.mode(), options: LANES, action }, { type: 'text', text: laneText(g), tone: 'sub', size: 13 }];
    /** 头像加名字；还不知道是谁时只写状态 */
    const person = (x, state, bad) => {
      const text = { type: 'text', text: state, tone: bad ? 'bad' : 'sub', size: 13 };
      if (!x) return [text];
      return [{ type: 'row', wrap: false, gap: 12, children: [{ type: 'cover', url: x.avatar, title: x.name, size: 44 },
        { type: 'column', grow: true, gap: 2, children: [{ type: 'text', text: x.name, weight: 700, size: 15, lines: 1 }].concat(bad ? [text] : []) }] }];
    };
    const on = loggedIn(), me1 = on ? nk.store.get(CARDS.login) : null, dead = !!(me1 && me1.dead);
    if (on) askCard('login');
    const from = await vipFrom(), who = [];
    if (hasVipSlot) who.push({ type: 'select', label: '账号', value: from, options: VIP_FROM, action: 'setVipFrom' });
    if (from === 'own') {
      let st = 'empty', rev; try { const x = await nk.auth.status('vip'); st = x.state; rev = x.rev; } catch (e) { /* 当没登录 */ }
      // 换过账号、移除了：存着的头像和名字是上一个号的
      if (st === 'empty' || (vipRev !== undefined && rev !== vipRev && st === 'ready')) dropCard('vip');
      vipRev = rev;
      if (st === 'ready' && nk.host.has('auth.profile')) askCard('vip');
      const buttons = [{ type: 'button', text: st === 'ready' ? '换一个账号' : '扫码登录', primary: st !== 'ready', action: 'vipSignIn' }];
      if (st === 'ready' || st === 'relogin') buttons.push({ type: 'button', text: '移除', action: 'vipRemove' });
      who.push(
        ...person(st === 'empty' ? null : cardIn('vip'), { ready: '已登录', relogin: '登录已失效，要重新扫码' }[st] || '未登录', st === 'relogin'),
        { type: 'row', gap: 8, children: buttons },
      );
    }
    return { type: 'column', gap: 12, children: [
      card('接口版本', { type: 'select', label: '版本', value: apiVerMode(), options: API_VERS, action: 'setApiVer' },
        { type: 'text', text: apiVerMode() === 'auto' ? '优先走新版 9.6.48 接口，答得不对或连不上时自动回退旧版' : apiVerMode() === 'v2' ? '固定走新版 9.6.48 接口' : '固定走旧版兼容接口（9.0.50）', tone: 'sub', size: 13 }),
      card('登录账号', ...person(on ? cardIn('login') : null, !on ? '未登录' : dead ? '登录已失效，要重新登录' : '已登录', dead), ...lane(loginLanes, 'setTransport')),
      card('会员账号', ...who, ...lane(playLanes, 'setPlayTransport')),
      { type: 'row', gap: 8, children: [{ type: 'button', text: '复制排查信息', action: 'copyInfo' }] },
    ] };
  },
  async onAction(action, payload) {
    const v = (payload || {}).value;
    switch (action) {
      case 'setApiVer': setApiVerMode(v); return { refresh: true };
      case 'setTransport': loginLanes.setMode(v); return { refresh: true };
      case 'setPlayTransport': playLanes.setMode(v); return { refresh: true };
      // 切回沿用时，单独登录过的先留着，换回来不用重新扫码
      case 'setVipFrom': nk.store.set('vipFrom', v === 'own' ? 'own' : 'login'); return { refresh: true };
      case 'openPage': return { open: 'plugin:netease' };
      case 'copyInfo': nk.ui.copy(await debugInfo()); return { toast: '已复制' };
      case 'vipSignIn': return nk.auth.open({ slot: 'vip', mode: 'qr' });
      case 'vipRemove': return nk.auth.remove('vip');
      default: return null;
    }
  },
});
// 2.3 之前两个账号共用一个接口设置：第一次打开时把选过的抄给会员账号，之后各管各的
try { if (nk.store.get('playTransport') == null) playLanes.setMode(loginLanes.mode()); } catch (e) { /* 当自动 */ }
