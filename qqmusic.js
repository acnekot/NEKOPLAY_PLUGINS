// @id qqmusic
// @name QQ 音乐
// @name:en QQ Music
// @name:ja QQ 音楽
// @type source
// @version 1.15.0
// @minHost 0.7.1
// @permissions network, storage
// @playbackSession vip
// @author NEKOPLAY
// @desc QQ 音乐音源：搜索、QRC 逐字歌词、日推与历史日推、私人 FM（可选电台模式）与心动模式
// @desc:en QQ Music source: search, QRC word-by-word lyrics, daily picks and their history, personal FM (with radio modes) and heartbeat mode
// @desc:ja QQ 音楽の音源：検索、QRC 逐語歌詞、デイリーおすすめとその履歴、パーソナル FM（ラジオモード選択可）、ハートビートモード
// @details 单曲 / 专辑 / 歌手 / 歌单 / 用户 / 歌词搜索，QRC 逐字歌词
// @details 私人 FM（登录后走「猜你喜欢」，可以选电台模式、标不喜欢）、每日30首和历史日推、心动模式、个性化推荐歌单
// @details 歌单广场、新碟新歌、排行榜、电台、MV 精选，相似推荐
// @details 评论 / 楼中楼 / 点赞 / 发表
// @details 登录后同步歌单、喜欢、收藏和云盘；改自己歌单的名称、简介、封面和曲目顺序
// @details 会员歌能放整首就放整首，放不了整首时放试听片段；试听不会缓存，也不能下载
// @details 会员账号默认沿用登录账号；也可以单独扫码登录另一个自己的号，登录账号放不了、或者给的音质偏低的歌用它来在线播放，凭证存在系统密钥库（设置 → 播放 → 账号）
// @details 个人主页和会员标识、关注与粉丝、听歌排行与播放上报
// @details 尝鲜：账号最近播放、看私信（只能看，回复要到 QQ 音乐 App），在 设置 → 尝鲜功能 里打开，要新版 NEKOPLAY
// @screenshots screenshots/qqmusic-1.jpg
// @api 4
// @search track,album,artist,playlist,user,lyric
//
// 接口说明见本体仓库 docs/plugin-api.md。协议笔记见本体仓库 docs/qq-protocol.md（只记事实，不含第三方代码）。
// 登录后才有的功能是照公开资料里的接口事实写的，没有用真账号核对过：返回对不上时按「没有」处理或报错，不编数据。

const VERSION = '1.15.0';
const GATE = 'https://u.y.qq.com/cgi-bin/musicu.fcg', GATE_SIGNED = 'https://u.y.qq.com/cgi-bin/musics.fcg';
const CDN = 'https://isure.stream.qqmusic.qq.com/';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// ---------- 工具 ----------
// 用 BigInt：普通数字乘 33 会超过 2^53 丢精度，算出的 ptqrtoken 不对，QQ 会直接回 403
function hash33(s, h0) {
  const M = (1n << 48n) - 1n;
  let h = BigInt(h0 || 0);
  for (let i = 0; i < s.length; i++) h = ((h << 5n) + h + BigInt(s.charCodeAt(i))) & M;
  return Number(h & 2147483647n);
}
/** 设备号：平时用本机存的随机数；隔离环境里读不到本机存储，按会员账号算一个固定的，免得每放一首歌都像换了一台设备 */
function guid(as) {
  if (as) return nk.md5('nekoplay:' + as.id);
  let g = nk.store.get('guid');
  if (!g) { g = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join(''); nk.store.set('guid', g); }
  return g;
}
function cred() { return nk.store.get('cred'); }
const https = (u) => (typeof u === 'string' ? u : ((u && (u.picurl || u.url)) || '')).replace(/^http:/, 'https:');
const albumPic = (mid, size) => mid ? `https://y.gtimg.cn/music/photo_new/T002R${size || 500}x${size || 500}M000${mid}.jpg` : null;
const singerPic = (mid) => mid ? `https://y.gtimg.cn/music/photo_new/T001R500x500M000${mid}.jpg` : null;
const b64 = (s) => { const t = (s || '').trim(); if (!t) return ''; if (t.startsWith('[')) return t; try { return nk.base64.decode(t); } catch (e) { return ''; } };
const uniq = (a) => { const s = {}; return a.filter(x => x && x.id && !s[x.id] && (s[x.id] = 1)); };

function cookieHeader(c) {
  if (!c) return '';
  const parts = [
    `uin=${c.id}`, `qqmusic_uin=${c.id}`, `qm_keyst=${c.key}`, `qqmusic_key=${c.key}`, `tmeLoginType=${c.type}`,
  ];
  if (c.type === 1) {
    parts.push(`wxuin=${c.id}`);
    if (c.openid) parts.push(`wxopenid=${c.openid}`);
  } else if (c.openid) {
    parts.push(`openid=${c.openid}`);
  }
  return parts.join('; ');
}

const EXPIRED = [1000, 104400, 104401];
/** QQ 明确回了错误码（区别于网络问题）：code 留给上面判断要不要换身份再问 */
function refused(code) {
  const e = new Error(EXPIRED.includes(code) ? 'QQ 音乐登录已过期，请重新登录' : code === 2001 ? '触发 QQ 音乐风控，稍后再试或先登录' : 'QQ 音乐接口错误（' + code + '）');
  e.qq = code; return e;
}
const pcHeaders = (c) => Object.assign({ 'User-Agent': UA, Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' }, c ? { Cookie: cookieHeader(c) } : {});
function pcComm(c, as) {
  const comm = { ct: 19, cv: 2201, platform: '', chid: '0', guid: guid(as).toUpperCase(), g_tk: c ? hash33(c.key, 5381) : 5381 };
  if (c) {
    Object.assign(comm, { uin: c.id, qq: String(c.id), authst: c.key, tmeLoginType: c.type });
    if (c.openid) comm.openid = c.openid;
  }
  return comm;
}
function unpack(r) {
  if (r.status !== 200) throw new Error('QQ 音乐服务返回 ' + r.status);
  const r0 = r.json().req_0 || {};
  if (r0.code) throw refused(r0.code);
  return r0.data || {};
}
/** 调网关（电脑版身份）：返回 req_0.data；[as] 是单独登录的会员账号，不给就是登录账号 */
async function call(module, method, param, extraComm, as) {
  const c = as || cred();
  return unpack(await nk.http({ url: GATE, json: { comm: Object.assign(pcComm(c, as), extraComm || {}), req_0: { module, method, param } }, headers: pcHeaders(c) }));
}

// 手机版身份：最近播放、历史日推、电台模式、云盘这些只有手机 App 里有的功能用它。只带登录信息和本机随机设备号，不编设备指纹
const APP_VER = 14090008;
async function callApp(module, method, param, as) {
  const c = as || cred(), dev = guid(as);
  const comm = { ct: 11, cv: APP_VER, v: APP_VER, chid: '10003505', tmeAppID: 'qqmusic', OpenUDID: dev, udid: dev };
  const headers = { 'User-Agent': 'QQMusic ' + APP_VER + '(android 14)' };
  if (c) { Object.assign(comm, { qq: String(c.id), authst: c.key, tmeLoginType: String(c.type) }); headers.Cookie = cookieHeader(c); }
  return unpack(await nk.http({ url: GATE, json: { comm, req_0: { module, method, param } }, headers }));
}
// 手机版身份不认这次登录时歇十分钟，期间直接用电脑版身份
let appRest = 0;
const appOn = () => Date.now() >= appRest;
/** 读数据：先用手机版身份问，被拒了换电脑版身份再问一次。网络不通换身份也没用，照常抛 */
async function read(module, method, param) {
  if (!appOn()) return call(module, method, param);
  try { return await callApp(module, method, param); } catch (e) {
    if (!e.qq) throw e;
    const d = await call(module, method, param);
    if (EXPIRED.includes(e.qq) || e.qq === 2001) appRest = Date.now() + 10 * 60000;
    return d;
  }
}
/** 改数据：只发一次，不换身份重发 */
const write = (module, method, param) => (appOn() ? callApp : call)(module, method, param);
function mustLogin() { const c = cred(); if (!c) throw new Error('请先登录 QQ 音乐'); return c; }
/** 歌单、收藏这类接口的结果码：0 是成功，字段名各写各的 */
function okRet(d, what) {
  const n = Number([d.retCode, d.Retcode, d.SubCode, d.result].find((x) => typeof x === 'number')) || 0;
  if (n) throw new Error(what + '（' + n + '）');
  return d;
}

// 歌曲 mid → 文件信息 / 试听 mid / 是否会员歌 / 数字 id；歌单分类、评论 CmId 与自建歌单 dirId 缓存（限制上限防长会话内存增长）
function capPut(obj, k, v, max) {
  if (Object.prototype.hasOwnProperty.call(obj, k)) delete obj[k];
  obj[k] = v;
  const keys = Object.keys(obj);
  if (keys.length > (max || 2000)) delete obj[keys[0]];
}
const files = {}, trials = {}, vip = {}, ids = {}, types = {}, alIds = {}, myDirIds = {}, catIds = {}, cmIds = {}, cmSeq = {}, totals = {};
function song(s0) {
  const s = s0.songInfo || s0;
  const mid = s.mid || s.songmid;
  if (s.file) capPut(files, mid, s.file);
  if (s.id) { capPut(ids, mid, s.id); capPut(types, mid, Number(s.type) || 0); }
  if (s.vs && s.vs[0]) capPut(trials, mid, s.vs[0]);
  const sw = s.action && typeof s.action.switch === 'number' ? s.action.switch : null;
  capPut(vip, mid, !!((s.pay && s.pay.pay_play === 1) || (sw !== null && (sw & 2) === 0)));
  const singers = s.singer || [];
  const al = s.album || {};
  const alMid = al.mid || s.albummid || '';
  return {
    id: mid, title: s.name || s.title || s.songname, artist: singers.map(x => x.name).join(' / ') || '未知艺人',
    album: al.name || al.title || '', duration: (s.interval || 0) * 1000,
    cover: albumPic(alMid) || singerPic(singers[0] && singers[0].mid),
    artists: singers.map(x => ({ id: 'ar' + x.mid, name: x.name })), albumId: alMid ? 'al' + alMid : '', vip: vip[mid],
  };
}

// ---------- 搜索 ----------
function searchId() { return String(Math.floor(Math.random() * 20 + 1) * 18014398509481984 + Math.floor(Math.random() * 4194305) * 4294967296 + Date.now() % 86400000); }
async function searchRaw(q, type, page) {
  // 歌词（7）和用户（8）只有手机版搜索有；别的走电脑版搜索，被拒了换手机版再搜一次
  if (type === 7 || type === 8) return searchApp(q, type, page);
  try {
    const d = await call('music.search.SearchCgiService', 'DoSearchForQQMusicDesktop', { searchid: searchId(), query: q, search_type: type, num_per_page: 30, page_num: page || 1, highlight: 0, grp: 1 });
    return d.body || {};
  } catch (e) {
    if (!e.qq) throw e;
    try { return await searchApp(q, type, page); } catch (e2) { throw e; }
  }
}
async function searchApp(q, type, page) {
  const d = await callApp('music.search.SearchCgiService', 'DoSearchForQQMusicMobile', { searchid: searchId(), query: q, search_type: type, num_per_page: 20, page_num: page || 1, highlight: false, grp: true, selectors: {}, vec_selectors: [] });
  return d.body || {};
}

// ---------- 个性化推荐 ----------
// 首页推荐流（登录后按账号出）：v_shelf → v_niche → v_card；同一会话里短时间复用，日推和推荐歌单共用一份
let feedCache = null;
async function recFeed() {
  const c = cred(), key = c ? String(c.id) : '';
  if (feedCache && feedCache.key === key && Date.now() - feedCache.at < 10 * 60 * 1000) return feedCache.data;
  const data = await call('music.recommend.RecommendFeed', 'get_recommend_feed', { direction: 0, page: 1, s_num: 0, v_cache: [], v_uniq: [] });
  feedCache = { key, at: Date.now(), data };
  return data;
}
function feedCards(d) {
  const out = [];
  (d.v_shelf || []).forEach(sh => (sh.v_niche || []).forEach(n => (n.v_card || []).forEach(c => { if (c) out.push(c); })));
  return out;
}
// 私人 FM：第一批之后接着要；最近出过的歌不再重复给（只记最近 200 首）
let fmStarted = false, likedMids = null, askedMe = false;
function fmFresh(list) {
  const seen = nk.store.get('fmSeen') || [];
  const s = {}; seen.forEach(id => { s[id] = 1; });
  const fresh = list.filter(t => t && t.id && !s[t.id]);
  const out = fresh.length ? fresh : list;
  nk.store.set('fmSeen', seen.concat(out.map(t => t.id)).slice(-200));
  return out;
}

// ---------- 播放 ----------
const FMTS = [
  { p: 'C400', ext: 'm4a', size: 'size_96aac', kbps: 96, level: 'standard' },
  { p: 'M500', ext: 'mp3', size: 'size_128mp3', kbps: 128, level: 'standard' },
  { p: 'C600', ext: 'm4a', size: 'size_192aac', kbps: 192, level: 'higher' },
  { p: 'M800', ext: 'mp3', size: 'size_320mp3', kbps: 320, level: 'exhigh' },
  { p: 'F000', ext: 'flac', size: 'size_flac', kbps: 0, level: 'lossless' },
  { p: 'RS01', ext: 'flac', size: 'size_hires', kbps: 0, level: 'hires' },
];
async function details(mids, as) {
  const d = await call('music.trackInfo.UniformRuleCtrl', 'CgiGetTrackInfo', { mids, types: mids.map(() => 0), modify_stamp: mids.map(() => 0), ctx: 0, client: 1 }, null, as);
  return (d.tracks || []).map(song);
}
/** 最近几次取歌要的和给的音质，只进排查信息，不带歌名和编号 */
function noteStream(want, got) { nk.store.set('streamLog', (nk.store.get('streamLog') || []).concat({ at: Date.now(), want, got: got ? got.level : '没给' }).slice(-10)); }
async function vkey(mid, filename, as) {
  const c = as || cred();
  const baseParam = {
    uin: c ? String(c.id) : '0',
    filename: [filename],
    guid: guid(as).toUpperCase(),
    songmid: [mid],
    songtype: [0],
    ctx: 1,
    loginflag: c ? 1 : 0,
    platform: '20',
  };
  let info = ((await call('music.vkey.GetVkey', 'UrlGetVkey', baseParam, null, as)).midurlinfo || [])[0] || {};
  if (!info.purl && c) {
    try {
      const alt = ((await call('vkey.GetVkeyServer', 'CgiGetVkey', baseParam, null, as)).midurlinfo || [])[0] || {};
      if (alt.purl) info = alt;
    } catch (e) {}
  }
  return info;
}

/** 数字 id 缺的先查出来（收藏、歌单、评论这些接口不认 mid） */
async function needIds(mids) { const l = [...new Set(mids)].filter((m) => !ids[m]); for (let i = 0; i < l.length; i += 100) await details(l.slice(i, i + 100)); }
const songRef = (m) => ({ songId: Number(ids[m]), songType: types[m] || 0 });

// ---------- 登录账号和会员账号 ----------
const LEVELS = ['standard', 'higher', 'exhigh', 'lossless', 'hires'];
const hasVipSlot = nk.host.has('auth.slot') && nk.host.has('source.sessions');
/** 要这一档时，这首歌按它自己有的文件最高能给到第几档；没有文件信息时不知道，给 -1 */
function topOf(mid, quality) {
  const f = files[mid] || {}; let top = -1;
  FMTS.forEach((m) => { const n = LEVELS.indexOf(m.level); if (n <= quality && f[m.size] > 0) top = Math.max(top, n); });
  return top;
}
/** 从想要的音质往下试，拿到完整的就停；[as] 见 call */
async function fullStream(mid, quality, as) {
  if (!files[mid]) await details([mid], as);
  const f = files[mid] || {}, media = f.media_mid || mid + mid;
  for (let i = Math.min(Math.max(quality + 1, 1), FMTS.length - 1); i >= 0; i--) {
    const m = FMTS[i];
    if (m.size in f && !(f[m.size] > 0) && i > 0) continue;
    const info = await vkey(mid, `${m.p}${media}.${m.ext}`, as);
    if (info.purl) return { url: CDN + info.purl, ext: m.ext, kbps: m.kbps, level: m.level };
  }
  return null;
}
/** 会员账号用谁：login 沿用登录账号（默认），own 单独扫码登录的那个 */
const vipFrom = () => (hasVipSlot && nk.store.get('vipFrom') === 'own' ? 'own' : 'login');
/** 单独登录的凭证：本体从系统密钥库里取出来交给回调的，字段不全当没登录 */
function vipCred(ctx) { const c = ctx && ctx.credential, id = c && uinOf(c.id); return id && typeof c.key === 'string' && c.key ? Object.assign({}, c, { id }) : null; }
/** 这个账号的登录还有没有效：两种身份都说过期才算失效（失效了本体会删掉会员账号的凭证），没问清楚就抛 */
async function alive(as) {
  let last;
  for (const ask of [callApp, (m, f, p) => call(m, f, p, null, as)]) {
    try { await ask('music.UserInfo.userInfoServer', 'GetLoginUserInfo', {}, as); return true; } catch (e) { if (!EXPIRED.includes(e.qq)) last = e; }
  }
  if (last) throw last;
  return false;
}
// 设置页上的头像和名字：登录账号的就在凭证里；会员账号的存着上次看到的，隔十分钟悄悄问一次，变了才重画
const ASK_REST = 10 * 60000, asked = { login: 0, vip: 0 };
let loginDead = false, vipRev;
async function askLogin() {
  if (Date.now() - asked.login < ASK_REST) return;
  asked.login = Date.now();
  try { const c = cred(), dead = !(await alive()); if ((cred() || {}).key === c.key && dead !== loginDead) { loginDead = dead; nk.ui.refresh(); } } catch (e) { asked.login = Date.now() - ASK_REST + 60000; }
}
async function askVip() {
  if (Date.now() - asked.vip < ASK_REST) return;
  asked.vip = Date.now();
  try {
    const rev = vipRev, x = await nk.auth.profile('vip'), old = nk.store.get('vipCard') || {};   // 登录失效时本体会改会话状态，页面跟着重画
    if (x && rev === vipRev && (x.name !== old.name || (x.avatar || '') !== old.avatar)) { nk.store.set('vipCard', { name: x.name, avatar: x.avatar || '' }); nk.ui.refresh(); }
  } catch (e) { asked.vip = Date.now() - ASK_REST + 60000; }
}
function dropVipCard() { nk.store.set('vipCard', null); asked.vip = 0; }
/** 排查信息：没有账号、歌曲和人的编号 */
function debugInfo() {
  const c = cred(), clock = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  return ['QQ 音乐 ' + VERSION, '登录账号：' + (c ? (c.type === 1 ? '微信' : 'QQ') + (c.euin ? '' : '，没拿到主页编号') : '没登录'), '会员账号：' + VIP_FROM.find((x) => x.value === vipFrom()).label,
    '手机版身份：' + (appOn() ? '可用' : '歇着，' + clock(appRest) + ' 后再试')]
    .concat((nk.store.get('streamLog') || []).map((x) => clock(x.at) + ' 登录账号取歌 要 ' + (LEVELS[x.want] || x.want) + ' 给 ' + x.got)).join('\n');
}
const VIP_FROM = [{ value: 'login', label: '沿用登录账号' }, { value: 'own', label: '单独登录' }];

// ---------- 用户 ----------
// QQ 音乐里别人的号是加密的（encrypt uin），自己的两种都有：本体认的是登录时的号，评论、粉丝列表里给的是加密的
const str = (o, ...keys) => { for (const k of keys) if (o && (typeof o[k] === 'string' && o[k].trim() || typeof o[k] === 'number' && o[k])) return String(o[k]).trim(); return ''; };
async function homepage(uid, as) {
  const c = as || cred();
  const r = await nk.http({ url: `https://c.y.qq.com/rsc/fcgi-bin/fcg_get_profile_homepage.fcg?cid=205360838&userid=${encodeURIComponent(uid)}&reqfrom=1&format=json`, headers: Object.assign({ 'User-Agent': UA, Referer: 'https://y.qq.com/' }, c ? { Cookie: cookieHeader(c) } : {}) });
  return (r.json() || {}).data || {};
}
const isMe = (uid) => { const c = cred(); return !!c && (String(uid) === String(c.id) || (!!c.euin && String(uid) === c.euin)); };
/** 列表里出现自己时换回登录时的号，本体才认得出「这是我」 */
const uidOf = (euin) => { const c = cred(); return c && c.euin && c.euin === euin ? String(c.id) : String(euin || ''); };
async function euinOf(uid) {
  const c = cred();
  if (!isMe(uid)) return /^\d+$/.test(String(uid)) ? str((await homepage(uid)).creator, 'encrypt_uin') : String(uid);
  if (c.euin) return c.euin;
  return ((await fetchProfile(c)) || {}).euin || '';
}
/** 关注的人 / 关注的歌手 / 粉丝的一页 */
async function relations(method, host, from, size, pos) {
  const p = { HostUin: host, From: from || 0, Size: size || 30, FromPos: pos || '' };
  if (method !== 'GetFansList') p.MID = '';
  const d = await read('music.concern.RelationList', method, p);
  if (d.LockFlag) throw new Error('对方没有公开这个列表');
  const items = (d.List || []).map((x) => {
    const mid = str(x, 'MID', 'SingerMid'), name = str(x, 'Name');
    if (mid) return { kind: 'artist', id: 'ar' + mid, name, cover: https(x.AvatarUrl || x.Pic || '') || singerPic(mid) };
    const eu = str(x, 'EncUin'); return eu ? { uid: uidOf(eu), name, avatar: https(x.AvatarUrl || ''), signature: str(x, 'Desc') } : null;
  }).filter(Boolean);
  return { items, more: !!d.HasMore && (d.List || []).length > 0, pos: d.LastPos === undefined || d.LastPos === null ? '' : d.LastPos, got: (d.List || []).length };
}

/** 账号最近播放的歌；一首都没有时内层的结果码是 -300 */
async function recentRaw() {
  const d = await read('music.musicasset.PlayRecentlyRead', 'GetPlayRecentlyInfo', { type: 2, updateTime: 0 });
  return ((d.data && d.data.songList) || d.songList || []).filter(Boolean);
}

// ---------- 私信（只读） ----------
// 发送要填的消息类型编号没有找到资料，填错了会发出别的东西，所以不提供发送。内容不写日志
let dmTail = null;
const dmSession = {}, dmAt = {};
const msOf = (t) => { const n = Number(t) || 0; return n > 1e14 ? Math.floor(n / 1000) : n > 1e12 ? n : n * 1000; };
/** 一条私信的内容：有标题的当网页卡片，只有图的当图片，别的当文字；debug 里只有类型和有哪些字段 */
function dmBody(x) {
  const m = (x && x.meta_data) || {}, title = str(m, 'title'), text = str(m, 'content'), pic = https(str(m, 'pic')), out = { text };
  if (title) { out.text = ''; out.link = { title, sub: text, cover: pic, url: https(str(m, 'url')) }; } else if (pic) out.image = { url: pic, w: Number(m.width) || 0, h: Number(m.height) || 0 };
  if (!out.text && !out.link && !out.image) out.text = '[这条要到 QQ 音乐 App 里看]';
  if (!text || out.link || out.image) out.debug = ['msg_type', 'show_type'].map((k) => k + '=' + (Number(x && x[k]) || 0)).join(' ') + ' biz_type=' + (Number(m.biz_type) || 0) + ' 有：' + Object.keys(m).filter((k) => m[k] && /^\w{1,30}$/.test(k)).join(',');
  return out;
}
async function dmSessions(first) {
  if (first) dmTail = null; else if (!dmTail) return { items: [], more: false };
  const d = await read('music.privateMsg.PrivateMsgRead', 'GetSessionList', Object.assign({ last_id: '', order: 1, size: 20, last_time: 0, from: 0, FansFlag: 1 }, dmTail || {}));
  const l = d.sessions || [], end = l[l.length - 1];
  dmTail = Number(d.has_more) === 1 && end ? { last_id: String(end.session_id || ''), last_time: Number(end.sort_time) || 0 } : null;
  const items = l.map((x) => {
    const u = x.user || {}, uid = uidOf(str(u, 'encrypt_uin', 'uin')); if (!uid) return null;
    dmSession[uid] = String(x.session_id || '');
    const n = x.new_msg || {}, b = dmBody(n);
    return { user: { uid, name: str(u, 'nick') || 'QQ 音乐用户', avatar: https(str(u, 'avatar')) }, text: b.link ? '[链接] ' + b.link.title : b.image ? '[图片]' : b.text, time: msOf(n.time || x.sort_time), unread: Number(x.new_msg_cnt) || 0 };
  }).filter(Boolean);
  const done = nk.store.get('dmRead') || {};
  items.forEach((x) => { if (x.time && x.time <= (done[x.user.uid] || 0)) x.unread = 0; });
  return { items, more: !!dmTail };
}

// ---------- 自己的歌单 ----------
/** 歌单号 → 目录号（改歌单的接口认后者）；[fresh] 时重新读一遍，删歌单前用，免得删错 */
async function dirIdOf(id, fresh) {
  if (id === 'liked') return 201;
  const key = String(id);
  if (fresh || !myDirIds[key]) { delete myDirIds[key]; await ownPlaylists(); }
  if (!myDirIds[key]) throw new Error('这张歌单不是自己建的，改不了');
  return myDirIds[key];
}
const plPic = (p) => https(['picUrl', 'bigpicUrl', 'bigPicUrl', 'coverUrl', 'logo', 'albumPicUrl'].map((k) => p[k]).find((x) => typeof x === 'string' && x.startsWith('http')));
async function ownPlaylists() {
  const d = await call('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin: String(mustLogin().id) });
  return (d.v_playlist || []).map((p) => {
    if (p.tid && p.dirId) myDirIds[String(p.tid)] = p.dirId;
    return p.dirId === 201 ? { id: 'liked', name: '我喜欢', count: p.songNum, cover: plPic(p), liked: true, mine: true } : { id: String(p.tid), name: p.dirName, count: p.songNum, cover: plPic(p), mine: true };
  });
}
/** 自己歌单的资料，原样留着没改的几项，存的时候要一起交回去 */
async function dirInfo(dirId) {
  const o = (await read('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', { dirid: dirId, optype: 3, tag: 1, userinfo: 0, pic_dpi: 300 })).dirinfo;
  if (!o || Number(o.dirid) !== Number(dirId) || typeof o.title !== 'string') throw new Error('没有读到这张歌单的资料');
  return o;
}
async function saveDir(dirId, change) {
  const o = await dirInfo(dirId), n = Object.assign({ name: o.title, desc: o.desc || '', pic: o.picurl || '' }, change);
  if ([...n.name].length > 20) throw new Error('QQ 音乐的歌单名最多 20 个字');
  okRet(await write('music.musicasset.PlaylistBaseWrite', 'EditPlaylist', {
    dirId, mask: 95, dirNewName: n.name, dirNewDesc: n.desc, dirNewPicUrl: n.pic, dirNewPicUrl2: change.pic ? '' : o.picurl2 || '',
    dirNewtaglist: (o.tag || []).map((t) => t && t.id).filter(Boolean).join(','), dirShow: Number(o.dir_show) || 1,
  }), 'QQ 音乐没有保存歌单');
}

// ---------- 传图片（歌单封面） ----------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const b64bytes = (a) => { let o = ''; for (let i = 0; i < a.length; i += 3) { const n = (a[i] << 16) | ((a[i + 1] || 0) << 8) | (a[i + 2] || 0); for (let k = 0; k < 4; k++) o += i + k > a.length ? '=' : B64[(n >> (18 - 6 * k)) & 63]; } return o; };
/** musics.fcg 的请求签名：正文的 SHA-1 挑几位拼起来，算法是公开的 */
function gateSign(text) {
  const h = nk.crypto.sha1(text).toUpperCase(), pick = (l) => l.map((i) => h[i]).join('');
  const mix = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179].map((v, i) => v ^ parseInt(h.slice(i * 2, i * 2 + 2), 16));
  return ('zzc' + pick([23, 14, 6, 36, 16, 7, 19]) + b64bytes(mix).replace(/[+/=]/g, '') + pick([16, 1, 32, 12, 19, 27, 8, 5])).toLowerCase();
}
async function fileCall(method, param) {
  const c = mustLogin(), text = JSON.stringify({ comm: pcComm(c), req_0: { module: 'music.filesys.FileSystem', method, param } });
  return unpack(await nk.http({ url: GATE_SIGNED + '?sign=' + gateSign(text), method: 'POST', body: text, headers: Object.assign(pcHeaders(c), { 'Content-Type': 'application/json' }) }));
}
/** 把 jpg 传到 QQ 音乐给的存储桶，返回图片地址。登录信息不发给存储节点，只用这次给的临时签名 */
async function uploadPic(jpegBase64) {
  const pad = /=*$/.exec(jpegBase64)[0].length, size = jpegBase64.length / 4 * 3 - pad;
  const d = await fileCall('InitUpload', { BusID: 'songlist', Files: [{ FileSha1: nk.crypto.sha1(jpegBase64, 'base64'), FileName: 'cover.jpg', FileSize: size }] });
  const a = d.AuthInfo || {}, f = (d.Files || [])[0] || {}, bk = (((f.Buckets || [])[0]) || {}).Bucket || {};
  if (!a.SecretID || !a.SecretKey || !f.ObjectKey || !/^[\w.-]+$/.test(bk.Name || '') || !/^[\w-]+$/.test(bk.Region || '')) throw new Error('QQ 音乐没有给出上传地址');
  const host = bk.Name + '.cos.' + bk.Region + '.myqcloud.com', path = '/' + String(f.ObjectKey).replace(/^\/+/, '');
  const now = Math.floor(Date.now() / 1000), span = (Number(a.StartTime) || now - 60) + ';' + (Number(a.ExpiredTime) || now + 600);
  const sign = nk.crypto.hmac('sha1', nk.crypto.hmac('sha1', a.SecretKey, span), 'sha1\n' + span + '\n' + nk.crypto.sha1('put\n' + path + '\n\nhost=' + host + '\n') + '\n');
  const headers = { 'Content-Type': 'image/jpeg', Authorization: `q-sign-algorithm=sha1&q-ak=${a.SecretID}&q-sign-time=${span}&q-key-time=${span}&q-header-list=host&q-url-param-list=&q-signature=${sign}` };
  if (a.Token) headers['x-cos-security-token'] = a.Token;
  const r = await nk.http({ url: 'https://' + host + path.split('/').map(encodeURIComponent).join('/'), method: 'PUT', bodyBase64: jpegBase64, headers });
  if (r.status < 200 || r.status >= 300) throw new Error('封面没有传上去（' + r.status + '）');
  const done = await fileCall('FinishUpload', { BusID: 'songlist', Results: [{ Storage: { Bucket: { Name: bk.Name, Region: bk.Region }, ObjectKey: f.ObjectKey }, UploadResult: 0 }] });
  const u = (((done.Objects || [])[0]) || {}).Url || {}, url = https(u.CDNURL || u.URL || '');
  if (!url) throw new Error('封面传上去了，QQ 音乐没有给出图片地址');
  return url;
}

// ---------- QQ 扫码登录（照官方电脑版登录框的流程，cookie 按域名保存） ----------
const U1 = 'https://graph.qq.com/oauth2.0/login_jump';
let jar = {};
function keep(r, host) {
  (r.headers['set-cookie'] || []).forEach(c => {
    const parts = c.split(';'); const kv = parts[0]; const i = kv.indexOf('='); if (i < 0) return;
    const d = parts.slice(1).map(x => x.trim()).find(x => /^domain=/i.test(x));
    const dom = (d ? d.slice(7) : host).replace(/^\./, '').toLowerCase();
    const k = kv.slice(0, i).trim() + '@' + dom, v = kv.slice(i + 1).trim();
    if (v) jar[k] = v; else delete jar[k];
  });
}
function cookieFor(host) { return Object.keys(jar).filter(k => { const d = k.split('@')[1]; return host === d || host.endsWith('.' + d); }).map(k => k.split('@')[0] + '=' + jar[k]).join('; '); }
function jarGet(name, dom) { const k = Object.keys(jar).find(k => k.split('@')[0] === name && (!dom || k.split('@')[1] === dom)); return k ? jar[k] : null; }
async function req(url, o) {
  const host = url.split('://')[1].split(/[/?]/)[0].toLowerCase();
  const headers = { 'User-Agent': UA, Referer: (o && o.referer) || 'https://xui.ptlogin2.qq.com/' };
  const ck = cookieFor(host); if (ck) headers.Cookie = ck;
  const r = await nk.http(Object.assign({ url, headers, redirect: false }, o && o.form ? { form: o.form } : {}, o && o.binary ? { binary: true } : {}, o && o.timeout ? { timeout: o.timeout } : {}));
  keep(r, host);
  return r;
}
/** 网页版的几个老接口，改数据用，只发一次 */
async function webWrite(url, what) {
  const r = await nk.http({ url, headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookieHeader(cred()) } });
  if (r.status !== 200) throw new Error('QQ 音乐服务返回 ' + r.status);
  const j = r.json() || {}, code = Number(j.code);
  if (EXPIRED.includes(code)) throw refused(code);
  if (code !== 0) throw new Error(what + '（' + j.code + '）');
}
const qs = (o) => Object.keys(o).map(k => k + '=' + encodeURIComponent(o[k])).join('&');
const REDIRECT = 'https://y.qq.com/portal/wx_redirect.html';
const WX_APPID = 'wx48db31d50e334801';
const qrState = (c) => [0, 405].includes(c) ? 'done' : [67, 404].includes(c) ? 'scanned' : [65, 402].includes(c) ? 'expired' : [68, 403].includes(c) ? 'refused' : 'wait';
/** 取昵称、头像和加密的号，存进凭证里 */
async function fetchProfile(c) {
  if (!c || !c.id) return c;
  try {
    const cr = (await homepage(c.id)).creator || {}, now = cred();
    if (!now || now.key !== c.key) return now || c;   // 等的时候换了账号或退出了：别写回去
    if (cr.nick || cr.headpic || cr.encrypt_uin) {
      const next = Object.assign({}, now, { nick: cr.nick || now.nick, avatar: https(cr.headpic) || now.avatar }, cr.encrypt_uin ? { euin: String(cr.encrypt_uin) } : {});
      nk.store.set('cred', next);
      return next;
    }
  } catch (e) {}
  return c;
}
/** 微信登录的号有 19 位，超过数字能精确表示的范围：留着文字，QQ 号还是数字 */
const uinOf = (x) => { const t = String(x || '').trim(); return !/^\d+$/.test(t) || /^0+$/.test(t) ? 0 : Number.isSafeInteger(Number(t)) ? Number(t) : t; };
/** 登录成功：存成登录账号；[ctx] 带槽名时是单独登录的会员账号，凭证交给本体存进系统密钥库，这边不留 */
async function finish(d, type, ctx) {
  const id = uinOf(d.str_musicid) || uinOf(d.musicid);
  if (!d.musickey || !id) throw new Error('登录失败：没有拿到凭证');
  const base = { id, key: d.musickey, type };
  if (d.openid) base.openid = d.openid;
  if (d.refresh_key) base.refresh = d.refresh_key;
  if (d.encryptUin) base.euin = d.encryptUin;
  if (ctx && ctx.slot) return { state: 'done', credential: base };
  forget();
  nk.store.set('cred', base);
  await fetchProfile(base);
  return { state: 'done' };
}
/** 换账号、退出时清掉上一个账号的缓存 */
function forget() {
  feedCache = null; fmStarted = false; appRest = 0; likedMids = null; askedMe = false; loginDead = false; asked.login = 0;
  nk.store.set('fmSeen', null); nk.store.set('streamLog', null); nk.store.set('dmRead', null);
  dmTail = null;
  [myDirIds, dmSession, dmAt].forEach((o) => Object.keys(o).forEach((k) => delete o[k]));
}

// ---------- QRC 逐字歌词解密（基于 MIT 协议开源库 qrc-decoder / Copyright (c) apoint123 + 纯 JS RFC 1951 Inflate） ----------
const qrcDecrypt = (() => {
const KEY_1 = new Uint8Array([33,64,35,41,40,42,36,37]);
const KEY_2 = new Uint8Array([49,50,51,90,88,67,33,64]);
const KEY_3 = new Uint8Array([33,64,35,41,40,78,72,76]);
const S_BOXES = [
	[14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
	[15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,15,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
	[10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
	[7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,10,13,8,9,4,5,11,12,7,2,14],
	[2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
	[12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
	[4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
	[13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11]
];
const P_BOX = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
const E_BOX_TABLE = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
const KEY_RND_SHIFT = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
const KEY_PERM_C = [56,48,40,32,24,16,8,0,57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35];
const KEY_PERM_D = [62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,60,52,44,36,28,20,12,4,27,19,11,3];
const KEY_COMPRESSION = [13,16,10,23,0,4,2,27,14,5,20,9,22,18,11,3,25,7,15,6,26,19,12,1,40,51,30,36,46,54,29,39,50,44,32,47,43,48,38,55,33,52,45,41,49,35,28,31];
let Mode =  function(Mode) {
	Mode[Mode["Encrypt"] = 0] = "Encrypt";
	Mode[Mode["Decrypt"] = 1] = "Decrypt";
	return Mode;
}({});
function permuteFromKeyBytes(key, table) {
	let output = 0n;
	let currentBitMask = 1n << BigInt(table.length - 1);
	for (let i = 0; i < table.length; i++) {
		const pos = table[i];
		const wordIndex = pos >> 5;
		const bitInWord = pos & 31;
		const byteInWord = bitInWord >> 3;
		const bitInByte = bitInWord & 7;
		if (key[wordIndex * 4 + 3 - byteInWord] >> 7 - bitInByte & 1) output |= currentBitMask;
		currentBitMask >>= 1n;
	}
	return output;
}
function rotateLeft28Bit(value, amount) {
	const BITS_28_MASK = 4294967280n;
	const val = value & BITS_28_MASK;
	return (val << BigInt(amount) | val >> BigInt(28 - amount)) & BITS_28_MASK;
}
function keySchedule(key, mode) {
	const schedule = new Int32Array(32);
	const c0 = permuteFromKeyBytes(key, KEY_PERM_C);
	const d0 = permuteFromKeyBytes(key, KEY_PERM_D);
	let c = c0 << 4n;
	let d = d0 << 4n;
	for (let i = 0; i < 16; i++) {
		const shift = KEY_RND_SHIFT[i];
		c = rotateLeft28Bit(c, shift);
		d = rotateLeft28Bit(d, shift);
		const toGen = mode === Mode.Decrypt ? 15 - i : i;
		let subkey48bit = 0n;
		for (let k = 0; k < KEY_COMPRESSION.length; k++) {
			const pos = KEY_COMPRESSION[k];
			if ((pos < 28 ? c >> BigInt(31 - pos) & 1n : d >> BigInt(31 - (pos - 27)) & 1n) === 1n) subkey48bit |= 1n << BigInt(47 - k);
		}
		const b5 = Number(subkey48bit >> 40n & 255n);
		const b4 = Number(subkey48bit >> 32n & 255n);
		const b3 = Number(subkey48bit >> 24n & 255n);
		const high24 = b5 << 16 | b4 << 8 | b3;
		const b2 = Number(subkey48bit >> 16n & 255n);
		const b1 = Number(subkey48bit >> 8n & 255n);
		const b0 = Number(subkey48bit & 255n);
		const low24 = b2 << 16 | b1 << 8 | b0;
		schedule[toGen * 2] = high24;
		schedule[toGen * 2 + 1] = low24;
	}
	return schedule;
}
const IP_RULE = [34,42,50,58,2,10,18,26,36,44,52,60,4,12,20,28,38,46,54,62,6,14,22,30,40,48,56,64,8,16,24,32,33,41,49,57,1,9,17,25,35,43,51,59,3,11,19,27,37,45,53,61,5,13,21,29,39,47,55,63,7,15,23,31];
const INV_IP_RULE = [37,5,45,13,53,21,61,29,38,6,46,14,54,22,62,30,39,7,47,15,55,23,63,31,40,8,48,16,56,24,64,32,33,1,41,9,49,17,57,25,34,2,42,10,50,18,58,26,35,3,43,11,51,19,59,27,36,4,44,12,52,20,60,28];
const IP_LEFT_TABLE = new Int32Array(2048);
const IP_RIGHT_TABLE = new Int32Array(2048);
const INV_IP_LEFT_TABLE = new Int32Array(2048);
const INV_IP_RIGHT_TABLE = new Int32Array(2048);
function generatePermutationTables() {
	const applyPermutation = (input, rule) => {
		let output = 0n;
		for (let i = 0; i < 64; i++) {
			const srcBit1Based = rule[i];
			if (input >> BigInt(64 - srcBit1Based) & 1n) output |= 1n << BigInt(63 - i);
		}
		return output;
	};
	for (let bytePos = 0; bytePos < 8; bytePos++) for (let byteVal = 0; byteVal < 256; byteVal++) {
		const permuted = applyPermutation(BigInt(byteVal) << BigInt(56 - bytePos * 8), IP_RULE);
		const idx = bytePos << 8 | byteVal;
		IP_LEFT_TABLE[idx] = Number(permuted >> 32n & 4294967295n);
		IP_RIGHT_TABLE[idx] = Number(permuted & 4294967295n);
	}
	for (let blockPos = 0; blockPos < 8; blockPos++) for (let blockVal = 0; blockVal < 256; blockVal++) {
		const permuted = applyPermutation(BigInt(blockVal) << BigInt(56 - blockPos * 8), INV_IP_RULE);
		const idx = blockPos << 8 | blockVal;
		INV_IP_LEFT_TABLE[idx] = Number(permuted >> 32n & 4294967295n);
		INV_IP_RIGHT_TABLE[idx] = Number(permuted & 4294967295n);
	}
}
generatePermutationTables();
function calculateSboxIndex(a) {
	return a & 32 | (a & 31) >> 1 | (a & 1) << 4;
}
function applyQqPboxPermutation(input) {
	let output = 0;
	for (let i = 0; i < 32; i++) {
		const sourceBit1Based = P_BOX[i];
		const destBitMask = 1 << 31 - i;
		if ((input & 1 << 32 - sourceBit1Based) !== 0) output |= destBitMask;
	}
	return output;
}
const SP_TABLE = new Int32Array(512);
function generateSpTables() {
	for (let sBoxIdx = 0; sBoxIdx < 8; sBoxIdx++) for (let sBoxInput = 0; sBoxInput < 64; sBoxInput++) {
		const sBoxIndex = calculateSboxIndex(sBoxInput);
		const prePBoxVal = S_BOXES[sBoxIdx][sBoxIndex] << 28 - sBoxIdx * 4;
		SP_TABLE[sBoxIdx << 6 | sBoxInput] = applyQqPboxPermutation(prePBoxVal);
	}
}
generateSpTables();
const EBOX_HIGH_TABLE = new Int32Array(1024);
const EBOX_LOW_TABLE = new Int32Array(1024);
function generateEBoxTables() {
	for (let chunkIdx = 0; chunkIdx < 4; chunkIdx++) {
		const shiftIn32 = (3 - chunkIdx) * 8;
		for (let byteVal = 0; byteVal < 256; byteVal++) {
			let high24 = 0;
			let low24 = 0;
			const input = byteVal << shiftIn32;
			for (let i = 0; i < 24; i++) if (input >>> 32 - E_BOX_TABLE[i] & 1) high24 |= 1 << 23 - i;
			for (let i = 24; i < 48; i++) if (input >>> 32 - E_BOX_TABLE[i] & 1) low24 |= 1 << 47 - i;
			const tableIdx = chunkIdx << 8 | byteVal;
			EBOX_HIGH_TABLE[tableIdx] = high24;
			EBOX_LOW_TABLE[tableIdx] = low24;
		}
	}
}
generateEBoxTables();
function fFunction(state, keyHigh24, keyLow24) {
	const b0 = state >>> 24 & 255;
	const b1 = state >>> 16 & 255;
	const b2 = state >>> 8 & 255;
	const b3 = state & 255;
	const eboxHigh24 = EBOX_HIGH_TABLE[b0] | EBOX_HIGH_TABLE[256 | b1] | EBOX_HIGH_TABLE[512 | b2] | EBOX_HIGH_TABLE[768 | b3];
	const eboxLow24 = EBOX_LOW_TABLE[b0] | EBOX_LOW_TABLE[256 | b1] | EBOX_LOW_TABLE[512 | b2] | EBOX_LOW_TABLE[768 | b3];
	const xorHigh24 = eboxHigh24 ^ keyHigh24;
	const xorLow24 = eboxLow24 ^ keyLow24;
	return SP_TABLE[xorHigh24 >>> 18 & 63] | SP_TABLE[64 | xorHigh24 >>> 12 & 63] | SP_TABLE[128 | xorHigh24 >>> 6 & 63] | SP_TABLE[192 | xorHigh24 & 63] | SP_TABLE[256 | xorLow24 >>> 18 & 63] | SP_TABLE[320 | xorLow24 >>> 12 & 63] | SP_TABLE[384 | xorLow24 >>> 6 & 63] | SP_TABLE[448 | xorLow24 & 63];
}
function desCrypt(input, output, keySchedule) {
	let left = 0;
	let right = 0;
	for (let i = 0; i < 8; i++) {
		const idx = i << 8 | input[i];
		left |= IP_LEFT_TABLE[idx];
		right |= IP_RIGHT_TABLE[idx];
	}
	for (let i = 0; i < 15; i++) {
		const temp = right;
		right = (left ^ fFunction(right, keySchedule[i * 2], keySchedule[i * 2 + 1])) >>> 0;
		left = temp;
	}
	left = (left ^ fFunction(right, keySchedule[30], keySchedule[31])) >>> 0;
	let outLeft = 0;
	let outRight = 0;
	for (let i = 0; i < 4; i++) {
		const idxL = i << 8 | left >>> 24 - i * 8 & 255;
		outLeft |= INV_IP_LEFT_TABLE[idxL];
		outRight |= INV_IP_RIGHT_TABLE[idxL];
		const idxR = i + 4 << 8 | right >>> 24 - i * 8 & 255;
		outLeft |= INV_IP_LEFT_TABLE[idxR];
		outRight |= INV_IP_RIGHT_TABLE[idxR];
	}
	output[0] = outLeft >>> 24 & 255;
	output[1] = outLeft >>> 16 & 255;
	output[2] = outLeft >>> 8 & 255;
	output[3] = outLeft & 255;
	output[4] = outRight >>> 24 & 255;
	output[5] = outRight >>> 16 & 255;
	output[6] = outRight >>> 8 & 255;
	output[7] = outRight & 255;
}
function hexToUint8Array(hex) {
	if (typeof Buffer !== "undefined") return Buffer.from(hex, "hex");
	if (hex.length % 2 !== 0) throw new Error("无效的十六进制字符串: 长度必须是偶数");
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < hex.length; i += 2) bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
	return bytes;
}
function uint8ArrayToHex(bytes) {
	if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("hex");
	return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
const DES_BLOCK_SIZE = 8;
var QqMusicCodec = class {
	encryptSchedule;
	decryptSchedule;
	constructor() {
		this.decryptSchedule = [
			keySchedule(KEY_3, Mode.Decrypt),
			keySchedule(KEY_2, Mode.Encrypt),
			keySchedule(KEY_1, Mode.Decrypt)
		];
		this.encryptSchedule = [
			keySchedule(KEY_1, Mode.Encrypt),
			keySchedule(KEY_2, Mode.Decrypt),
			keySchedule(KEY_3, Mode.Encrypt)
		];
	}
	decryptBlock(input, output) {
		const temp1 = new Uint8Array(8);
		const temp2 = new Uint8Array(8);
		desCrypt(input, temp1, this.decryptSchedule[0]);
		desCrypt(temp1, temp2, this.decryptSchedule[1]);
		desCrypt(temp2, output, this.decryptSchedule[2]);
	}
	encryptBlock(input, output) {
		const temp1 = new Uint8Array(8);
		const temp2 = new Uint8Array(8);
		desCrypt(input, temp1, this.encryptSchedule[0]);
		desCrypt(temp1, temp2, this.encryptSchedule[1]);
		desCrypt(temp2, output, this.encryptSchedule[2]);
	}
};
const CODEC = new QqMusicCodec();
  function inflateZlib(src) {
    // 跳过 2 字节 zlib 头（CMF + FLG）
    let p = 2, bitBuf = 0, bitCnt = 0;
    const out = [];
    const bits = (n) => {
      while (bitCnt < n) { if (p >= src.length) throw new Error('inflate eof'); bitBuf |= src[p++] << bitCnt; bitCnt += 8; }
      const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v;
    };
    const buildTree = (lens) => {
      const maxB = 15, cnt = new Int32Array(maxB + 1);
      for (let i = 0; i < lens.length; i++) if (lens[i]) cnt[lens[i]]++;
      const next = new Int32Array(maxB + 1);
      let code = 0;
      for (let b = 1; b <= maxB; b++) { code = (code + cnt[b - 1]) << 1; next[b] = code; }
      const tbl = {};
      for (let i = 0; i < lens.length; i++) {
        const l = lens[i]; if (!l) continue;
        tbl[(l << 16) | next[l]++] = i;
      }
      return tbl;
    };
    const decodeSym = (tbl) => {
      let c = 0;
      for (let l = 1; l <= 15; l++) {
        c = (c << 1) | bits(1);
        const v = tbl[(l << 16) | c];
        if (v !== undefined) return v;
      }
      throw new Error('inflate bad huffman');
    };
    const LEN_BASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    const LEN_EXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
    const DIST_BASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
    const DIST_EXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
    const CL_ORDER  = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
    const fixedLit = buildTree(Array.from({ length: 288 }, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
    const fixedDist = buildTree(Array.from({ length: 32 }, () => 5));
    let bfinal = 0;
    while (!bfinal) {
      bfinal = bits(1);
      const btype = bits(2);
      if (btype === 0) {
        bitBuf = 0; bitCnt = 0;
        const len = src[p] | (src[p + 1] << 8); p += 4;
        for (let i = 0; i < len; i++) out.push(src[p++]);
      } else if (btype === 1 || btype === 2) {
        let litT = fixedLit, distT = fixedDist;
        if (btype === 2) {
          const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
          const clLens = new Array(19).fill(0);
          for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
          const clT = buildTree(clLens);
          const all = [];
          while (all.length < hlit + hdist) {
            const sym = decodeSym(clT);
            if (sym < 16) all.push(sym);
            else if (sym === 16) { const r = bits(2) + 3, prev = all[all.length - 1]; for (let k = 0; k < r; k++) all.push(prev); }
            else if (sym === 17) { const r = bits(3) + 3; for (let k = 0; k < r; k++) all.push(0); }
            else { const r = bits(7) + 11; for (let k = 0; k < r; k++) all.push(0); }
          }
          litT = buildTree(all.slice(0, hlit));
          distT = buildTree(all.slice(hlit));
        }
        while (true) {
          const sym = decodeSym(litT);
          if (sym === 256) break;
          if (sym < 256) { out.push(sym); continue; }
          const li = sym - 257;
          const len = LEN_BASE[li] + bits(LEN_EXT[li]);
          const di = decodeSym(distT);
          const dist = DIST_BASE[di] + bits(DIST_EXT[di]);
          for (let k = 0; k < len; k++) out.push(out[out.length - dist]);
        }
      } else throw new Error('inflate bad btype');
    }
    return new Uint8Array(out);
  }
  function utf8Decode(bytes) {
    let i = (bytes.length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) ? 3 : 0, s = '';
    while (i < bytes.length) {
      const c = bytes[i++];
      if (c < 128) s += String.fromCharCode(c);
      else if (c < 224) s += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
      else if (c < 240) s += String.fromCharCode(((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
      else {
        const cp = (((c & 7) << 18) | ((bytes[i++] & 63) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63)) - 0x10000;
        s += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
      }
    }
    return s;
  }
  return function decryptQrcHex(hex) {
    if (!hex || hex.length < 16 || hex.length % 16 !== 0) return '';
    const enc = hexToUint8Array(hex);
    const dec = new Uint8Array(enc.length);
    for (let i = 0; i < enc.length; i += 8) CODEC.decryptBlock(enc.subarray(i, i + 8), dec.subarray(i, i + 8));
    return utf8Decode(inflateZlib(dec));
  };
})();

/** 把解密出的 QRC XML 转成 NEKOPLAY 原生逐字歌词 yrc 格式：[行开始,行时长](字开始,字时长,0)字 */
function qrcToYrc(xml) {
  if (!xml) return null;
  const m = /LyricContent="([\s\S]*?)"/.exec(xml);
  const raw = (m ? m[1] : xml).replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const lm = /^\[(\d+),(\d+)\](.*)$/.exec(line.trim());
    if (!lm) continue;
    const body = lm[3];
    const parts = [];
    const re = /([^()]*?)\((\d+),(\d+)\)/g;
    let wm;
    while ((wm = re.exec(body))) {
      if (wm[1]) parts.push(`(${wm[2]},${wm[3]},0)${wm[1]}`);
    }
    if (parts.length) out.push(`[${lm[1]},${lm[2]}]${parts.join('')}`);
  }
  return out.length ? out.join('\n') : null;
}

nk.register({
  // 宿主媒体规则：封面缩略图尺寸参数（宿主 0.6.9+ 读取）
  media: [
    { hosts: ['gtimg.cn'], image: { from: 'R500x500', to: 'R{s}x{s}', sizes: [150, 300, 500, 800] } },
    // 私信里的图片、头像和活动链接只认腾讯自己的这几个域名
    { hosts: ['qpic.cn', 'qlogo.cn', 'qq.com'], headers: { Referer: 'https://y.qq.com/' } },
  ],
  // ---------- 搜索 ----------
  async search(q, type, page) {
    if (type === 'artist') {
      const b = await searchRaw(q, 1, page);
      return ((b.singer && b.singer.list) || b.item_singer || []).map(a => {
        const mid = a.singerMID || a.singermid || a.mid;
        return { id: 'ar' + mid, name: a.singerName || a.name, cover: https(a.singerPic) || singerPic(mid) };
      });
    }
    if (type === 'album') {
      const b = await searchRaw(q, 2, page);
      return ((b.album && b.album.list) || b.item_album || []).map(a => {
        const mid = a.albumMID || a.albummid || a.mid;
        if (a.albumID) capPut(alIds, mid, a.albumID);
        return { id: 'al' + mid, name: a.albumName || a.name, cover: https(a.albumPic) || albumPic(mid), count: a.song_count, year: (a.publicTime || '').slice(0, 4), artist: a.singerName || (a.singer_list || []).map(x => x.name).join(' / ') };
      });
    }
    if (type === 'playlist') {
      const b = await searchRaw(q, 3, page);
      return ((b.songlist && b.songlist.list) || b.item_songlist || []).map(p => ({ id: String(p.dissid), name: p.dissname, count: p.song_count, cover: https(p.imgurl) }));
    }
    if (type === 'user') {
      mustLogin();
      return ((await searchRaw(q, 8, page)).item_user || []).map((u) => ({
        uid: uidOf(str(u, 'encrypt_uin', 'encryptUin', 'EncryptUin', 'encUin', 'EncUin', 'euin', 'uin')), name: str(u, 'nick', 'nickname', 'name', 'title', 'UserName').replace(/<\/?em>/g, ''),
        avatar: https(str(u, 'pic', 'avatar', 'avatarUrl', 'AvatarUrl', 'headurl', 'headpic', 'logo')), signature: str(u, 'desc', 'subtitle', 'signature'),
      })).filter((u) => u.uid && u.name);
    }
    const b = await searchRaw(q, type === 'lyric' ? 7 : 0, page);
    return ((b.song && b.song.list) || b.item_song || []).map(song);
  },
  async hotSearch() {
    const d = await call('music.musicsearch.HotkeyService', 'GetHotkeyForQQMusicMobile', { searchid: searchId(), remoteplace: 'txt.mqq.all' });
    return (d.vec_hotkey || []).map(x => x.query || x.title).filter(Boolean);
  },
  async suggest(q) {
    const r = await nk.http({ url: 'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?key=' + encodeURIComponent(q) + '&format=json', headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' } });
    const d = (r.json() || {}).data || {};
    const out = [];
    ['song', 'singer', 'album'].forEach(k => ((d[k] && d[k].itemlist) || []).forEach(x => { if (x.name) out.push(x.name); }));
    return [...new Set(out)].slice(0, 10);
  },
  async details(mids) { return details(mids); },
  async track(id) { return (await details([String(id)]))[0] || null; },

  // ---------- 播放地址：从想要的音质往下试，整首拿不到时放试听 ----------
  async stream(mid, quality) {
    const full = await fullStream(mid, quality), from = vipFrom(), own = from === 'own';
    noteStream(quality, full);
    // restriction 会让本体去找单独登录的会员账号：vip 是放不了，quality 是完整但音质偏低。沿用时不写
    if (full) return own && LEVELS.indexOf(full.level) < topOf(mid, quality) ? Object.assign(full, { restriction: 'quality' }) : full;
    const need = own && (vip[mid] || !cred()) ? { restriction: 'vip' } : {};
    // 放不了整首就放试听。一律写 vip：本体靠它不缓存、不下载这一段，单独登录了会员账号时先拿那个号去取整首；沿用时 resolvePlayback 看 from 就不去取
    if (trials[mid]) {
      const info = await vkey(mid, `RS02${trials[mid]}.mp3`);
      if (info.purl) return Object.assign({ url: CDN + info.purl, ext: 'mp3', kbps: 128, level: 'standard', trial: true, message: cred() ? '这首是会员/数字专辑歌曲，当前账号权限不足或登录已过期，只能放 1 分钟试听（如已开通会员请重新登录）' : '这首是会员歌曲，未登录只能放 1 分钟试听片段', restriction: 'vip', vip: { from } });
    }
    return Object.assign({ error: cred() ? '没有可用的播放地址（这首歌需要 QQ 音乐会员或单独购买）' : '这首歌需要登录 QQ 音乐才能播放' }, need);
  },
  /** 登录账号放不了、或者给的音质偏低时，本体在隔离的环境里拿单独登录的会员账号来取一次在线播放地址，按那个号自己的权限；读不到、也不碰登录账号 */
  async resolvePlayback(mid, quality, primary, ctx) {
    if (primary && primary.vip && primary.vip.from === 'login') return null;
    const c = vipCred(ctx); if (!c) return { status: 'relogin' };
    const least = primary && primary.restriction === 'quality' ? LEVELS.indexOf(primary.level) : -1;
    try {
      const x = await fullStream(mid, quality, c).catch((e) => { if (EXPIRED.includes(e.qq)) return null; throw e; });
      if (x && LEVELS.indexOf(x.level) > least) return Object.assign({ status: 'ok', badge: '会员账号' }, x);
      return (await alive(c)) ? null : { status: 'relogin' };
    } catch (e) { return { status: 'temporaryError' }; }
  },
  /** 单独登录的会员账号是谁：只交回名字和头像 */
  async sessionProfile(ctx) {
    const c = vipCred(ctx); if (!c || !(await alive(c))) return { status: 'relogin' };
    const cr = (await homepage(c.id, c)).creator || {};
    return cr.nick ? { name: String(cr.nick), avatar: https(cr.headpic || '') } : null;
  },

  async lyric(mid) {
    let yrc = null, tr = null, lrc = '';
    try {
      if (!ids[mid]) await details([mid]);
      const q = await call('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo', {
        songMid: mid, songID: Number(ids[mid] || 0), crypt: 1, ct: 19, cv: 2201,
        lrc_t: 0, qrc: 1, qrc_t: 0, roma: 0, roma_t: 0, trans: 1, trans_t: 0, type: 1,
      });
      if (q.lyric && /^[0-9a-fA-F]+$/.test(q.lyric.slice(0, 32))) {
        yrc = qrcToYrc(qrcDecrypt(q.lyric));
      }
      if (q.trans) {
        tr = /^[0-9a-fA-F]+$/.test(q.trans.slice(0, 32)) ? (qrcDecrypt(q.trans) || null) : (b64(q.trans) || null);
      }
    } catch (e) {}
    if (!yrc) {
      const d = await call('music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo', {
        songMid: mid, crypt: 0, ct: 19, cv: 2201, lrc_t: 0, qrc: 0, qrc_t: 0, roma: 0, roma_t: 0, trans: 1, trans_t: 0, type: 1,
      });
      lrc = b64(d.lyric);
      if (!tr) tr = b64(d.trans) || null;
    }
    return { lrc, tr, yrc };
  },

  // ---------- 歌单 / 专辑 / 歌手 ----------
  async playlist(id) {
    if (id.startsWith('top')) {
      const d = await call('music.musicToplist.Toplist', 'GetDetail', { topid: Number(id.slice(3)), offset: 0, num: 100, period: '' });
      return (d.songInfoList || []).map(song);
    }
    const liked = id === 'liked', c = cred();
    const out = [];
    for (let begin = 0; out.length < 3000;) {
      const p = { disstid: liked ? 0 : Number(id), dirid: liked ? 201 : 0, tag: 1, song_begin: begin, song_num: 200, userinfo: 1, orderlist: 1, onlysonglist: 0 };
      if (liked) Object.assign(p, { enc_host_uin: '', uin: c ? c.id : 0 });
      const d = await call('music.srfDissInfo.DissInfo', 'CgiGetDiss', p);
      const l = (d.songlist || []).map(song);
      capPut(totals, id, Number(d.total_song_num) || 0);
      out.push(...l);
      if (!l.length || out.length >= (d.total_song_num || out.length)) break;
      begin += l.length;
    }
    return out;
  },
  async album(id) {
    const mid = id.replace(/^al/, '');
    let info = null; try { info = await call('music.musichallAlbum.AlbumInfoServer', 'GetAlbumDetail', { albumMid: mid }); } catch (e) {}
    const songs = await call('music.musichallAlbum.AlbumSongList', 'GetAlbumSongList', { albumMid: mid, begin: 0, num: 200, order: 2 });
    const tracks = (songs.songList || []).map(song);
    const b = (info && info.basicInfo) || {};
    if (b.albumID) capPut(alIds, mid, b.albumID);
    const singers = (info && info.singer && info.singer.singerList) || [];
    return { album: { id, name: b.albumName || (tracks[0] && tracks[0].album) || '', cover: albumPic(mid), count: songs.totalNum || tracks.length, year: (b.publishDate || '').slice(0, 4), artist: singers.map(x => x.name).join(' / ') }, tracks };
  },
  async artist(id) {
    const mid = id.replace(/^ar/, '');
    const songs = await call('musichall.song_list_server', 'GetSingerSongList', { singerMid: mid, order: 1, number: 50, begin: 0 });
    const tracks = (songs.songList || []).map(song);
    let s = null; try { s = ((await call('music.musichallSinger.SingerInfoInter', 'GetSingerDetail', { singer_mids: [mid], groups: 1, wikis: 1 })).singer_list || [])[0]; } catch (e) {}
    const name = (s && s.basic_info && s.basic_info.name) || ((tracks[0] && tracks[0].artists.find(a => a.id === id)) || {}).name || '';
    return { name, cover: singerPic(mid), desc: (s && s.ex_info && s.ex_info.desc) || '', tracks };
  },
  async artistAlbums(id, offset, limit) {
    const mid = id.replace(/^ar/, '');
    const d = await call('music.musichallAlbum.AlbumListServer', 'GetAlbumList', { singerMid: mid, begin: offset || 0, num: limit || 30, order: 0 });
    const list = (d.albumList || []).map(a => {
      if (a.albumID && a.albumMid) capPut(alIds, a.albumMid, a.albumID);
      return { id: 'al' + a.albumMid, name: a.albumName || '', cover: albumPic(a.albumMid), count: a.totalNum || 0, year: (a.publishDate || '').slice(0, 4), artist: a.singerName || '' };
    });
    return { items: list, more: (offset || 0) + list.length < (d.total || 0) };
  },

  // ---------- 发现：排行榜 / 推荐歌单 / 歌单广场 / 新碟 / 新歌 / 每日推荐 ----------
  async toplists() {
    const d = await call('music.musicToplist.Toplist', 'GetAll', {});
    const out = [];
    (d.group || []).forEach(g => (g.toplist || []).forEach(t => out.push({ id: 'top' + t.topId, name: t.title, count: t.totalNum, cover: https(t.frontPicUrl || t.headPicUrl) })));
    return out;
  },
  async recPlaylists() {
    // 登录后先用个性化推荐流里的歌单卡（type 500 / subtype 0），没有再用歌单广场的通用推荐
    if (cred()) {
      try {
        const own = uniq(feedCards(await recFeed()).filter(x => x.type === 500 && !x.subtype && x.id).map(x => ({
          id: String(x.id), name: x.title || '', count: x.cnt || 0, cover: https(x.cover || ''), desc: x.subtitle || '',
        })));
        if (own.length) return own;
      } catch (e) {}
    }
    const d = await call('music.playlist.PlaylistSquare', 'GetRecommendFeed', { From: 0, Size: 30 });
    return uniq((d.List || []).map(x => {
      const b = (x.Playlist && x.Playlist.basic) || {};
      const cv = b.cover || {};
      return { id: String(b.tid || ''), name: b.title || '', count: b.song_cnt || 0, cover: https(cv.big_url || cv.medium_url || cv.default_url || ''), desc: b.desc || '' };
    }));
  },
  async categories() {
    const d = await call('music.playlist.PlaylistSquare', 'GetAllTag', {});
    const out = ['全部'];
    (d.v_group || []).forEach(g => (g.v_item || []).forEach(it => {
      if (it.name && it.id) { catIds[it.name] = it.id; out.push(it.name); }
    }));
    return [...new Set(out)];
  },
  async square(cat, offset) {
    const size = 30, off = offset || 0;
    if (!cat || cat === '全部') {
      const d = await call('music.playlist.PlaylistSquare', 'GetRecommendFeed', { From: off, Size: size });
      const items = uniq((d.List || []).map(x => {
        const b = (x.Playlist && x.Playlist.basic) || {};
        const cv = b.cover || {};
        return { id: String(b.tid || ''), name: b.title || '', count: b.song_cnt || 0, cover: https(cv.big_url || cv.medium_url || cv.default_url || ''), desc: b.desc || '' };
      }));
      return { items, more: !!d.HasMore && items.length > 0 };
    }
    if (!Object.keys(catIds).length) try { await this.categories(); } catch (e) {}
    const cid = catIds[cat] || 3317;
    const curPage = Math.floor(off / size) + 1;
    const d = await call('playlist.PlayListPlazaServer', 'get_playlist_by_category', { id: cid, curPage, size, order: 5, titleid: cid });
    const items = uniq((d.v_playlist || []).map(p => ({
      id: String(p.tid || ''), name: p.title || '', count: (p.song_ids && p.song_ids.length) || 0,
      cover: https(p.cover_url_big || p.cover_url_medium || ''), desc: p.desc || '',
    })));
    return { items, more: items.length >= size };
  },
  async newAlbums(area, offset) {
    const map = { ALL: 1, ZH: 1, EA: 2, KR: 3, JP: 4 };
    const a = typeof area === 'number' ? (area > 0 ? area : 1) : (map[String(area || 'ALL').toUpperCase()] || 1);
    const d = await call('newalbum.NewAlbumServer', 'get_new_album_info', { area: a, sin: offset || 0, num: 30 });
    return uniq((d.albums || []).map(x => {
      if (x.id && x.mid) capPut(alIds, x.mid, x.id);
      return { id: 'al' + x.mid, name: x.name || '', cover: albumPic(x.mid), artist: (x.singers || []).map(s => s.name).join(' / '), year: (x.release_time || '').slice(0, 4), count: 0 };
    }));
  },
  async newSongs(area) {
    const map = { 0: 5, 7: 1, 96: 2, 16: 3, 8: 4 };
    const t = map[Number(area) || 0] || 5;
    const d = await call('newsong.NewSongServer', 'get_new_song_info', { type: t });
    return (d.songlist || []).slice(0, 50).map(song);
  },
  async daily() {
    // 登录后用自己的「每日30首」：先直接要，没有就到推荐流里找这张卡，拿到当天的歌单 id 再取歌
    if (cred()) {
      try {
        const l = ((await read('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', { dirid: 202, optype: 3, tag: 1, userinfo: 0, pic_dpi: 300 })).songlist || []).map((x) => song(x.track || x)).filter((t) => t.id);
        if (l.length) return l.slice(0, 30);
      } catch (e) {}
      try {
        const card = feedCards(await recFeed()).find(x => x.subtype === 510 || /每日\s*30\s*首/.test(x.title || ''));
        if (card && card.id) {
          const list = await this.playlist(String(card.id));
          if (list.length) return list.slice(0, 30);
        }
      } catch (e) {}
    }
    try {
      const rec = await this.recPlaylists();
      if (rec.length) {
        const list = await this.playlist(rec[0].id);
        if (list.length) return list.slice(0, 30);
      }
    } catch (e) {}
    return (await this.newSongs(0)).slice(0, 30);
  },
  async historyDates() {
    mustLogin();
    const two = (n) => String(n).padStart(2, '0');
    const l = ((await read('music.srfDissInfo.aiHistory', 'get_aiHistoryinfo', { tid: 0, dirid: 202, spec: {} })).items || []).filter((x) => x && x.year && x.month && x.day);
    return [...new Set(l.map((x) => x.year + '-' + two(x.month) + '-' + two(x.day)))].sort().reverse();
  },
  async historySongs(date) {
    mustLogin();
    const [year, month, day] = String(date).split('-').map(Number);
    return ((await read('music.srfDissInfo.aiHistory', 'get_aiHistoryinfo', { tid: 0, dirid: 202, spec: { year, month, day, bSet: true, optime: 0 } })).songlist || []).map((x) => song(x.track || x)).filter((t) => t.id);
  },
  /** 猜你喜欢的听歌模式：名字和池子都由 QQ 给；没登录、没拿到时只有默认的一个，等于没有模式 */
  async fmModes() {
    if (!cred()) return [];
    const d = await read('music.startup.RadioConfig', 'GetRadioSceneConfigs', {}), seen = {};
    const l = [].concat(d.TopConfigList || [], d.RecConfigList || [], d.ConfigList || []).map((x) => ({ id: String(((x && x.Ext) || {}).pool_id || ''), name: str(x, 'Name') }))
      .filter((x) => x.id && x.name && !seen[x.name] && (seen[x.name] = 1)).slice(0, 16);
    return l.length ? [{ id: 'default', name: '猜你喜欢' }].concat(l.filter((x) => x.name !== '猜你喜欢')) : [];
  },
  async fm(mode) {
    if (mode && mode !== 'default' && cred()) {
      try {
        const l = fmFresh(((await read('music.radioProxy.MbTrackRadioSvr', 'get_radio_track', { id: 99, num: 5, ext: { scene_id: String(mode) } })).tracks || []).map(song));
        if (l.length) return l;
      } catch (e) {}
      // 这个模式这次没给歌：退回默认的猜你喜欢，FM 不会断
    }
    // 登录后走「猜你喜欢」：按你的听歌口味出歌，第一批 firstplay=1，之后接着要下一批
    if (cred()) {
      try {
        const d = await call('mb_track_radio_svr', 'get_radio_track', { id: 99, firstplay: fmStarted ? 0 : 1, num: 10 });
        fmStarted = true;
        const l = fmFresh((d.tracks || []).map(song));
        if (l.length) return l;
      } catch (e) {}
    }
    const d = await call('pf.radiosvr', 'GetRadiosonglist', { id: 99, firstplay: 1, num: 10 });
    return fmFresh((d.track_list || []).map(song));
  },
  async fmTrash(mid) {
    mustLogin(); await needIds([mid]);
    if (!ids[mid]) throw new Error('未找到歌曲信息');
    okRet(await write('music.feedback.FeedbackBlack', 'AddDislike', { Songs: [{ ID: String(ids[mid]) }] }), 'QQ 音乐没有记下不喜欢');
  },
  /** 心动模式：QQ 没有同名接口，用「接着放相似的歌」给推荐，和「我喜欢」里随机挑的歌混着排（两首自己的、一首推荐的） */
  async heartbeat(mid, playlistId) {
    mustLogin(); await needIds([mid]);
    if (!ids[mid]) throw new Error('未找到歌曲信息');
    if (!likedMids || likedMids.id !== playlistId || Date.now() - likedMids.at > 10 * 60000) likedMids = { id: playlistId, at: Date.now(), list: await this.playlist(playlistId) };
    const own = likedMids.list, has = new Set(own.map((t) => t.id));
    const rec = uniq(((await read('music.recommend.AutoPlayServer', 'GetAutoPlayList', { vecSong: [Number(ids[mid])], amount: 1, from: 8 })).vecSong || []).map((x) => song(x.track || x))).filter((t) => t.id !== mid && !has.has(t.id));
    if (!rec.length) throw new Error('QQ 音乐没有给出相似的歌');
    const mine = own.filter((t) => t.id !== mid);
    for (let i = mine.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [mine[i], mine[j]] = [mine[j], mine[i]]; }
    const out = [];
    for (let i = 0; i < rec.length && i < 15; i++) out.push(...mine.slice(i * 2, i * 2 + 2), Object.assign({}, rec[i], { rec: true }));
    return out;
  },
  async simiSongs(mid) {
    if (!ids[mid]) await details([mid]);
    if (!ids[mid]) return [];
    const d = await call('music.recommend.TrackRelationServer', 'GetSimilarSongs', { songid: Number(ids[mid]), songtype: 0 });
    return (d.vecSong || []).map(song);
  },
  async simiArtists(id) {
    const mid = id.replace(/^ar/, '');
    const r = await nk.http({ url: `https://c.y.qq.com/v8/fcg-bin/fcg_v8_simsinger.fcg?singer_mid=${encodeURIComponent(mid)}&start=0&num=20&utf8=1&format=json`, headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/' } });
    const items = (((r.json() || {}).singers || {}).items) || [];
    return uniq(items.map(a => ({ id: 'ar' + a.mid, name: a.name || '', cover: singerPic(a.mid) || https(a.pic || '') })));
  },
  /** 歌曲百科：歌曲详情页的语种、流派、发行时间、唱片公司、简介，外加 BPM 和 QQ 音乐百科网页 */
  async songWiki(mid) {
    const d = await call('music.pf_song_detail_svr', 'get_song_detail_yqq', { song_mid: mid });
    const items = Object.values(d.info || {}).filter(o => o && o.title).sort((a, b) => (a.pos || 0) - (b.pos || 0)).map(o => {
      const vals = (o.content || []).map(x => String((x && x.value) || '').trim()).filter(Boolean);
      return o.type === 'SPECIAL_DISPLAY' ? { title: o.title, text: vals.join('\n') } : { title: o.title, values: vals };
    }).filter(x => x.text || (x.values && x.values.length));
    const bpm = (d.track_info || {}).bpm;
    if (bpm) items.splice(Math.min(2, items.length), 0, { title: 'BPM', values: [String(bpm)] });
    const url = (d.extras || {}).wikiurl;
    return { items, url: url ? https(url) : undefined };
  },
  async simiPlaylists(mid) {
    if (!ids[mid]) await details([mid]);
    if (!ids[mid]) return [];
    const d = await call('music.recommend.TrackRelationServer', 'GetRelatedPlaylist', { songid: Number(ids[mid]) });
    return uniq((d.vecPlaylist || []).map(p => ({ id: String(p.tid || ''), name: p.title || '', count: p.song_cnt || 0, cover: https(p.cover || '') })));
  },
  async comments(mid, hot, offset) {
    if (!ids[mid]) await details([mid]);
    if (!ids[mid]) return { items: [], total: 0 };
    const size = 20, page = Math.floor((offset || 0) / size), at = mid + (hot ? ':h:' : ':n:');
    // 往后翻要带上一页最后一条的序号
    const base = { BizType: 1, BizId: String(ids[mid]), LastCommentSeqNo: page ? cmSeq[at + (page - 1)] || '' : '', PageSize: size, PageNum: page };
    const param = Object.assign(base, hot ? { HotType: 1, WithAirborne: 1 } : { FromCommentId: '', WithAirborne: 1 });
    const d = await call('music.globalComment.CommentRead', hot ? 'GetHotCommentList' : 'GetNewCommentList', param);
    const cl = d.CommentList || {}, tail = (cl.Comments || []).slice(-1)[0];
    if (tail && tail.SeqNo) capPut(cmSeq, at + page, String(tail.SeqNo));
    const items = uniq((cl.Comments || []).map((c, idx) => {
      const rawId = String(c.CmId || c.CommentId || (page + '_' + idx + '_' + (c.PubTime || 0)));
      const numId = hash33(rawId, 5381) || (idx + 1);
      capPut(cmIds, numId, rawId);
      return {
        id: numId,
        user: c.Nick || 'QQ音乐用户',
        uid: uidOf(c.EncryptUin),
        avatar: https(c.Avatar || ''),
        content: c.Content || '',
        liked: c.PraiseNum || 0,
        time: (c.PubTime || 0) * 1000,
        reply: null,
        replies: Number(c.ReplyCnt) || (c.SubComments && c.SubComments.length) || 0,
        likedByMe: !!c.IsPraised,
      };
    }));
    return { items, total: Number(cl.Total || cl.CommentTotal || d.TotalCmNum) || items.length };
  },
  async commentFloor(mid, parent, cursor) {
    if (!ids[mid]) await details([mid]);
    const cmId = cmIds[parent];
    if (!ids[mid] || !cmId) return { items: [], next: -1 };
    const page = cursor && cursor > 0 ? Number(cursor) : 0;
    const size = 20;
    const d = await call('music.globalComment.CommentRead', 'GetSubCommentList', {
      BizType: 1, BizId: String(ids[mid]), RootCmId: cmId, PageSize: size, PageNum: page,
    });
    const cl = d.CommentList || d.SubCommentList || {};
    const list = cl.Comments || cl.SubComments || [];
    const items = uniq(list.map((c, idx) => {
      const rawId = String(c.CmId || c.CommentId || ('sub_' + page + '_' + idx + '_' + (c.PubTime || 0)));
      const numId = hash33(rawId, 5381) || (idx + 1);
      capPut(cmIds, numId, rawId);
      return {
        id: numId,
        user: c.Nick || 'QQ音乐用户',
        uid: uidOf(c.EncryptUin),
        avatar: https(c.Avatar || ''),
        content: c.Content || '',
        liked: c.PraiseNum || 0,
        time: (c.PubTime || 0) * 1000,
        reply: c.ReplyNick ? ('@' + c.ReplyNick + '：') : null,
        replies: 0,
        likedByMe: !!c.IsPraised,
      };
    }));
    const total = Number(cl.Total || cl.CommentTotal) || 0;
    return { items, next: items.length >= size && (page + 1) * size < total ? page + 1 : -1 };
  },
  async commentPost(mid, content, replyTo) {
    mustLogin(); await needIds([mid]);
    if (!ids[mid]) throw new Error('未找到歌曲信息');
    const param = { Content: String(content || ''), BizType: 1, BizId: String(ids[mid]) };
    if (replyTo) { if (!cmIds[replyTo]) throw new Error('没有找到要回复的评论，刷新一下再试'); param.RepliedCmId = cmIds[replyTo]; }
    const d = await write('music.globalComment.CommentWriteServer', 'AddComment', param);
    if (d.VerifyUrl) throw new Error('QQ 音乐要先验证，到官方 App 里发一次评论再来');
    if (Number(d.SubCode)) throw new Error((d.Msg || 'QQ 音乐没有发出评论') + '（' + d.SubCode + '）');
  },
  async commentLike(mid, cid, on) {
    const c = mustLogin(), cmId = cmIds[cid];
    if (!cmId) throw new Error('没有找到这条评论，刷新一下再试');
    await webWrite('https://c.y.qq.com/base/fcgi-bin/fcg_global_comment_praise_h5.fcg?' + qs({ g_tk: hash33(c.key, 5381), loginUin: c.id, format: 'json', inCharset: 'utf8', outCharset: 'utf-8', cmd: on ? 1 : 2, reqtype: 2, commentid: cmId }), 'QQ 音乐没有记下点赞');
  },
  async recMvs() {
    const d = await call('MvService.MvInfoProServer', 'GetAllocMvInfo', { area_id: 15, version_id: 7, start: 0, size: 30, order: 1 });
    return uniq((d.list || []).map(m => ({
      id: String(m.vid || ''), name: m.title || '', cover: https(m.picurl || ''),
      artist: (m.singers || []).map(s => s.name).join(' / '), duration: (m.duration || 0) * 1000, plays: m.playcnt || 0,
    })));
  },
  async topMvs() {
    const d = await call('MvService.MvInfoProServer', 'GetAllocMvInfo', { area_id: 15, version_id: 7, start: 0, size: 50, order: 0 });
    return uniq((d.list || []).map(m => ({
      id: String(m.vid || ''), name: m.title || '', cover: https(m.picurl || ''),
      artist: (m.singers || []).map(s => s.name).join(' / '), duration: (m.duration || 0) * 1000, plays: m.playcnt || 0,
    })));
  },
  async artistMvs(id) {
    const mid = id.replace(/^ar/, '');
    const d = await call('MvService.MvInfoProServer', 'GetSingerMvList', { singermid: mid, start: 0, count: 30, order: 1 });
    return uniq((d.list || []).map(m => ({
      id: String(m.vid || ''), name: m.title || m.name || '', cover: https(m.pic || m.picurl || ''),
      artist: m.singer_name || (m.singers || []).map(s => s.name).join(' / '), duration: (m.duration || 0) * 1000, plays: m.playcnt || m.listenCount || 0,
    })));
  },
  async mvUrl(vid) {
    const d = await call('music.stream.MvUrlProxy', 'GetMvUrls', { vids: [String(vid)], request_type: 10003, addrtype: 3, format: 264 });
    const v = d[String(vid)] || {};
    const mp4 = (v.mp4 || []).filter(x => x.freeflow_url && x.freeflow_url.length);
    const best = mp4[mp4.length - 1];
    return best ? https(best.freeflow_url[0]) : null;
  },

  // ---------- 电台 ----------
  // QQ 的官方电台是按主题一直往下放歌的频道，不是播客：打开时要三批歌
  async hotRadios(offset) {
    if (offset) return [];
    let l = [];
    try { l = ((await read('music.radio.PfRadioSvr', 'GetRecRadioList', { Offset: 0, PageSize: 100 })).Radios || []).map((x) => ({ id: x.ID, name: str(x, 'Title'), cover: x.BgPicUrl })); } catch (e) { if (!e.qq) throw e; }
    if (!l.length) l = [].concat(...((await call('pf.radiosvr', 'GetRadiolist', { uin: String((cred() || {}).id || 0) })).radio_list || []).map((g) => (g.list || []).map((x) => ({ id: x.id, name: str(x, 'title'), cover: x.pic_url }))));
    return uniq(l.filter((x) => x.id && Number(x.id) !== 99 && x.name).map((x) => ({ id: 'rd' + x.id, name: x.name, cover: https(x.cover || ''), desc: '', count: 0 })));
  },
  async radioPrograms(rid) {
    const id = Number(String(rid).replace(/^rd/, '')), out = [];
    try { for (let i = 0; i < 3; i++) out.push(...((await read('music.radioProxy.MbTrackRadioSvr', 'get_radio_track', { id, num: 5 })).tracks || []).map(song)); } catch (e) { if (!e.qq) throw e; }
    if (!out.length) out.push(...((await call('pf.radiosvr', 'GetRadiosonglist', { id, firstplay: 1, num: 10 })).track_list || []).map(song));
    return uniq(out);
  },

  // ---------- 账号与个人主页 ----------
  async account() {
    let c = cred(); if (!c) return null;
    // 加密的号缺了也补一次；补不到这次运行里就不再问
    if (!c.nick || !c.avatar || (!c.euin && !askedMe)) { askedMe = true; c = (await fetchProfile(c)) || c; }
    return { uid: String(c.id), name: c.nick || String(c.id), avatar: c.avatar || null };
  },
  async user(id) {
    const c = cred(), uin = String(id || (c && c.id) || '');
    if (!uin) throw new Error('未找到用户');
    const cr = (await homepage(uin)).creator || {}, nums = cr.nums || {}, me = isMe(uin);
    return {
      uid: uin,
      name: cr.nick || (me && c.nick) || uin,
      avatar: https(cr.headpic || (me && c.avatar) || '') || null,
      bg: https(cr.backpic && cr.backpic.picurl ? cr.backpic.picurl : cr.backpic) || null,
      signature: cr.encrypt_uin ? 'QQ 音乐用户' : '',
      level: 0,
      listened: 0,
      // 关注里人和歌手分开数，列表里是连在一起的
      follows: Number(nums.follownum || nums.followusernum || 0) + Number(nums.followsingernum || 0),
      fans: Number(nums.fansnum || 0),
      followed: false,
    };
  },
  /** 关注：先列关注的人，列完接着列关注的歌手。游标记着列到哪一段 */
  async userFollows(u, offset, limit, cursor) {
    mustLogin();
    const host = await euinOf(u); if (!host) throw new Error('没有认出这个用户');
    let c = cursor || { who: 'user', from: 0, pos: '' }, out = [];
    while (true) {
      const r = await relations(c.who === 'singer' ? 'GetFollowSingerList' : 'GetFollowUserList', host, c.from, limit, c.pos);
      out = out.concat(r.items);
      c = r.more ? { who: c.who, from: c.from + r.got, pos: r.pos } : c.who === 'user' ? { who: 'singer', from: 0, pos: '' } : null;
      if (!c || out.length) return { items: out, more: !!c, cursor: c };
    }
  },
  async userFans(u, offset, limit, cursor) {
    mustLogin();
    const host = await euinOf(u); if (!host) throw new Error('没有认出这个用户');
    const c = cursor || { from: 0, pos: '' }, r = await relations('GetFansList', host, c.from, limit, c.pos);
    return { items: r.items, more: r.more, cursor: r.more ? { from: c.from + r.got, pos: r.pos } : null };
  },
  async followUser(u, on) {
    mustLogin();
    const host = await euinOf(u); if (!host) throw new Error('没有认出这个用户');
    await write('music.sociality.RelationWriteSvr', on ? 'Follow' : 'UnFollow', { euin: host, uin: String(u) });
  },
  async profileInfo() {
    const c = mustLogin();
    const cr = (await homepage(c.id)).creator || {};
    return {
      name: cr.nick || c.nick || String(c.id),
      avatar: https(cr.headpic || c.avatar || '') || null,
      signature: str(cr, 'signature', 'desc') || '',
      bg: https(cr.backpic && cr.backpic.picurl ? cr.backpic.picurl : cr.backpic) || null,
    };
  },
  /** 会员：HugeVip 是超级会员，只有 iVipFlag 是绿钻。没见过的写法不猜；到期时间拿不到就不写 */
  async vipInfo() {
    const c = cred(); if (!c) return null;
    const x = ((await read('userInfo.VipQueryServer', 'SRFVipQuery_V2', { uin_list: [String(c.id)] })).infoMap || {})[String(c.id)] || {};
    const huge = Number(x.HugeVip) === 1;
    if (!huge && Number(x.iVipFlag) !== 1) return null;
    let end = 0;
    try { const d = await read('VipLogin.VipLoginInter', 'vip_login_base', {}); end = Number(huge ? (d.identity || {}).HugeVipEnd : (d.userinfo || {}).expire) || Date.parse(String((huge ? (d.identity || {}).HugeVipEnd : (d.userinfo || {}).expire) || '').replace(/ /, 'T') + '+08:00') || 0; } catch (e) {}
    if (end > 0 && end < 1e12) end *= 1000;
    const out = { name: huge ? '超级会员' : '绿钻', level: Number(x.iCurLevel) || 0 };
    if (end > Date.now()) out.expireAt = end;
    return out;
  },
  async userPlaylists(u) {
    if (isMe(u)) return this.myPlaylists();
    let l = [];
    try {
      const d = await call('music.musicasset.PlaylistBaseRead', 'GetPlaylistByUin', { uin: String(u) });
      l = (d.v_playlist || []).map((p) => ({ id: String(p.tid), name: p.dirId === 201 ? '我喜欢' : p.dirName, count: p.songNum || 0, cover: plPic(p), liked: p.dirId === 201, mine: true }));
    } catch (e) { if (!e.qq) throw e; }
    if (l.length) return l;
    return uniq((((await homepage(u)).mydiss || {}).list || []).map((p) => ({ id: String(p.dissid || ''), name: p.title || '', count: parseInt(p.subtitle, 10) || 0, cover: https(p.picurl || ''), mine: true })));
  },
  /** 听歌排行：只有自己的。最近一周用 QQ 的周榜，拿不到时用在 NEKOPLAY 里听过的次数；所有时间 QQ 没有榜，用最近播放里带的次数和这边记的次数 */
  async playRecord(u, week) {
    if (!isMe(u)) return [];
    const out = [], at = {};
    const add = (t, n) => { if (!t.id || !(n > 0)) return; if (at[t.id]) at[t.id].count = Math.max(at[t.id].count, n); else out.push(at[t.id] = { track: t, count: n }); };
    try {
      if (week) ((await read('music.individuation.ListenReportSvr', 'GetRank', { type: 2, uin: '', version: 'v2', token: '' })).rank || []).forEach((x) => add(song(x.track || x), Number(x.listenCnt)));
      else (await recentRaw()).forEach((x) => add(song(x.track || x), Number(x.listenCnt)));
    } catch (e) {}
    if (!week || !out.length) {
      const stats = nk.store.get('playStats') || {}, weekAgo = Date.now() - 7 * 86400 * 1000;
      const mine = Object.keys(stats).map((mid) => { const st = stats[mid] || {}; return { mid, count: week ? (st.lastAt >= weekAgo ? st.weekCount || st.count || 0 : 0) : st.count || 0, lastAt: st.lastAt || 0 }; })
        .filter((x) => x.count > 0).sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 60);
      if (mine.length) try { const by = {}; (await details(mine.map((e) => e.mid))).forEach((t) => { by[t.id] = t; }); mine.forEach((e) => { if (by[e.mid]) add(by[e.mid], e.count); }); } catch (e) {}
    }
    return out.sort((a, b) => b.count - a.count);
  },
  async recentPlays(limit) {
    mustLogin();
    const ms = (n) => (n > 1e12 ? n : n * 1000);
    return (await recentRaw()).map((x) => Object.assign(song(x.track || x), { playedAt: ms(Number(x.lastTime) || 0), device: '' })).filter((t) => t.id && t.playedAt)
      .sort((a, b) => b.playedAt - a.playedAt).slice(0, Math.max(1, Number(limit) || 300));
  },
  // ---------- 私信（宿主 account.messages，只读：没有 sendMessage） ----------
  async messageThreads(offset) { mustLogin(); return dmSessions(!offset); },
  async messages(uid, before, limit) {
    const c = mustLogin(), at = dmAt[uid] || (dmAt[uid] = {});
    if (!dmSession[uid]) await dmSessions(true);
    // 往前翻要带手上最早那条的编号，不认识这个时间就当翻完了
    if (before && !at[before]) return { items: [], more: false };
    const d = await read('music.privateMsg.PrivateMsgRead', 'GetMessage', Object.assign({ order: 1, size: Math.max(1, Math.min(Number(limit) || 30, 50)), flag: 0, last_id: before ? at[before] : '' }, dmSession[uid] ? { session_id: dmSession[uid] } : { user_id: String(uid) }));
    const items = (d.messages || []).map((x) => {
      const from = x.from_user || {}, who = str(from, 'encrypt_uin'), time = msOf(x.time);
      if (x.id) at[time] = String(x.id);
      return Object.assign({ id: String(x.id || ''), mine: who ? who === c.euin : str(from, 'uin') === String(c.id), time }, dmBody(x));
    });
    return { items, more: Number(d.has_more) === 1 && items.length > 0 };
  },
  /** 看过和这个人的对话了。QQ 音乐只有「全部标为已读」，会把没打开的也清掉，所以只在这里记到哪一条，不告诉 QQ 音乐 */
  async markRead(uid, time) {
    const all = nk.store.get('dmRead') || {}, t = Number(time) || 0;
    if (!uid || t <= (all[uid] || 0)) return true;
    all[uid] = t;
    nk.store.set('dmRead', Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 200)));
    return true;
  },
  /** 云盘里能对上曲库的歌；只有文件、没有歌曲编号的放不了，不列 */
  async cloud() {
    const uin = String(mustLogin().id), out = [];
    for (let page = 1; page <= 10; page++) {
      const d = await read('music.WeiyunMusic.WeiyunMusicRead', 'GetMatchAudio', { uin, file_id: '', page_no: page, page_size: 2000 });
      (d.info_list || []).forEach((x) => { const o = x && x.song_info; if (o && (o.mid || o.songmid)) out.push(song(o)); });
      if (Number(d.has_more) !== 1) break;
    }
    return uniq(out);
  },
  async scrobbleStart(mid) {
    if (!mid) return;
    const stats = nk.store.get('playStats') || {};
    const cur = stats[mid] || { count: 0, weekCount: 0, lastAt: 0 };
    cur.startedAt = Date.now();
    stats[mid] = cur;
    nk.store.set('playStats', stats);
  },
  async scrobble(mid, seconds) {
    if (!mid) return;
    // 1. 持久化听歌次数（供个人主页「听歌排行」最近一周 / 所有时间展示）
    const stats = nk.store.get('playStats') || {};
    const now = Date.now(), weekAgo = now - 7 * 86400 * 1000;
    const cur = stats[mid] || { count: 0, weekCount: 0, lastAt: 0 };
    const nextWeek = cur.lastAt >= weekAgo ? (cur.weekCount || 0) + 1 : 1;
    stats[mid] = { count: (cur.count || 0) + 1, weekCount: nextWeek, lastAt: now };
    const ks = Object.keys(stats);
    if (ks.length > 300) {
      ks.sort((a, b) => (stats[a].lastAt || 0) - (stats[b].lastAt || 0)).slice(0, ks.length - 300).forEach(k => delete stats[k]);
    }
    nk.store.set('playStats', stats);
    // 2. 静默向 QQ 音乐网页端上报听歌时长（不影响正常播放）
    const c = cred();
    if (!c) return;
    try {
      if (!ids[mid]) await details([mid]);
      const sid = ids[mid] || 0;
      const q = qs({
        format: 'json', inCharset: 'utf8', outCharset: 'utf-8',
        g_tk: hash33(c.key, 5381), uin: c.id,
        id: sid, songid: sid, mid, songtype: 0, type: 1,
        playtime: Math.max(1, Math.round(Number(seconds) || 0)), guid: guid().toUpperCase(),
      });
      await nk.http({
        url: 'https://stat6.y.qq.com/pc/fcgi-bin/cgi_music_webreport.fcg?' + q,
        headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookieHeader(c) },
      });
    } catch (e) {}
  },
  async subAlbums() {
    const c = cred(); if (!c) return [];
    const out = [];
    for (let sin = 0; sin < 600;) {
      const r = await nk.http({ url: 'https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?' + qs({ ct: 20, cid: 205360956, userid: c.id, reqtype: 2, sin, ein: sin + 99, format: 'json' }), headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: cookieHeader(c) } });
      const j = r.json() || {}, code = Number(j.code) || 0; if (code) throw refused(code);
      const l = (j.data || {}).albumlist || [];
      l.forEach((a) => {
        const mid = str(a, 'albummid', 'albumMid', 'mid'), aid = a.albumid || a.albumId; if (!mid) return;
        if (aid) capPut(alIds, mid, aid);
        out.push({ id: 'al' + mid, name: str(a, 'albumname', 'albumName', 'name'), cover: albumPic(mid), artist: str(a, 'singername', 'singerName') || (a.singer || []).map((x) => x.name).join(' / '), year: typeof a.pubtime === 'number' && a.pubtime > 0 ? String(new Date(a.pubtime * 1000).getFullYear()) : str(a, 'pubtime', 'pubTime').slice(0, 4), count: Number(a.songnum || a.songNum) || 0 });
      });
      sin += l.length;
      if (!l.length || sin >= (Number((j.data || {}).totalalbum) || 0)) break;
    }
    return uniq(out);
  },
  async subArtists() {
    const c = cred(); if (!c) return [];
    const host = await euinOf(c.id), out = [];
    for (let from = 0, pos = '', i = 0; i < 10; i++) {
      const r = await relations('GetFollowSingerList', host, from, 100, pos);
      r.items.forEach((a) => { if (a.kind === 'artist') out.push({ id: a.id, name: a.name, cover: a.cover, songs: 0, albums: 0, followed: true }); });
      if (!r.more) break;
      from += r.got; pos = r.pos;
    }
    return uniq(out);
  },
  async myPlaylists() {
    const c = cred(); if (!c) return [];
    const mine = await ownPlaylists();
    let fav = [];
    try { fav = ((await call('music.musicasset.PlaylistFavRead', 'CgiGetPlaylistFavInfo', { uin: (await euinOf(c.id)) || String(c.id), offset: 0, size: 100 })).v_list || []).map((p) => ({ id: String(p.tid), name: p.name, count: p.songnum, cover: plPic(p) })); } catch (e) {}
    return mine.sort((a, b) => (b.liked ? 1 : 0) - (a.liked ? 1 : 0)).concat(fav);
  },
  async like(mid, on) {
    if (!cred()) return;
    if (!ids[mid]) await details([mid]);
    const d = await call('music.musicasset.PlaylistDetailWrite', on ? 'AddSonglist' : 'DelSonglist', { dirId: 201, tid: 0, bFmtUtf8: true, v_songInfo: [{ songId: ids[mid], songType: 0 }] });
    if (d.retCode && d.retCode !== 80092) throw new Error('QQ 音乐收藏失败（' + d.retCode + '）');
  },
  async createPlaylist(name, priv) {
    mustLogin();
    const d = okRet(await call('music.musicasset.PlaylistBaseWrite', 'AddPlaylist', { dirName: String(name || '新建歌单'), private: priv ? 1 : 0 }), 'QQ 音乐没有建好歌单');
    const o = d.result && typeof d.result === 'object' ? d.result : d, tid = String(o.tid || '');
    if (!tid) throw new Error('QQ 音乐没有建好歌单');
    if (o.dirId) myDirIds[tid] = o.dirId;
    // 要的是隐私歌单：读回来看看，还是公开的就说清楚，不当成设好了
    if (priv && o.dirId) {
      let show = 0; try { show = Number((await dirInfo(o.dirId)).dir_show); } catch (e) {}
      if (show === 1) throw new Error('歌单建好了，但现在是公开的，要设成隐私得去 QQ 音乐 App 里改');
    }
    return tid;
  },
  async deletePlaylist(id) {
    mustLogin();
    const dirId = await dirIdOf(id, true);
    if (Number(dirId) >= 200) throw new Error('这张歌单不能删');
    okRet(await call('music.musicasset.PlaylistBaseWrite', 'DelPlaylist', { dirId }), 'QQ 音乐没有删掉歌单');
    delete myDirIds[String(id)];
  },
  // ---------- 编辑自建歌单（宿主 playlist.edit） ----------
  async playlistInfo(id) {
    const o = await dirInfo(await dirIdOf(id));
    return { name: o.title, cover: https(o.picurl || ''), desc: o.desc || '' };
  },
  async updatePlaylist(id, info) {
    const x = info || {}, n = {};
    if (x.name != null) n.name = String(x.name).trim();
    if (x.desc != null) n.desc = String(x.desc);
    await saveDir(await dirIdOf(id), n);
  },
  // 换封面：先把 jpg 传到 QQ 音乐的图床，再把图片地址设成歌单封面
  async playlistCover(id, jpegBase64) { const dirId = await dirIdOf(id); await saveDir(dirId, { pic: await uploadPic(jpegBase64) }); },
  // 歌单曲目顺序：接口要整张歌单的歌，少一首就可能丢，所以先读一遍，没提到的排在后面
  async reorderPlaylist(pid, mids) {
    mustLogin();
    const dirId = await dirIdOf(pid), now = (await this.playlist(String(pid))).map((t) => t.id);
    if (now.length >= 3000) throw new Error('这张歌单太长，到 QQ 音乐 App 里排');
    const have = new Set(now), want = [...new Set(mids)].filter((m) => have.has(m)), put = new Set(want), all = want.concat(now.filter((m) => !put.has(m)));
    if (all.some((m) => !ids[m]) || totals[pid] > all.length) throw new Error('歌单里有几首歌读不出来，这次没有调整顺序');
    okRet(await write('music.musicasset.PlaylistDetailWrite', 'SeqSonglist', { dirId, tid: pid === 'liked' ? 0 : Number(pid), v_songPair: all.map(songRef) }), 'QQ 音乐没有保存顺序');
  },
  async playlistSubscribed(id) {
    if (!cred() || !/^\d+$/.test(String(id))) return false;
    return !!((await read('music.musicasset.PlaylistFavRead', 'IsPlaylistFan', { v_tid: [Number(id)] })).m_fan || {})[String(id)];
  },
  async subscribePlaylist(id, on) {
    const c = mustLogin();
    const d = okRet(await write('music.musicasset.PlaylistFavWrite', on ? 'FavPlaylist' : 'CancelFavPlaylist', { uin: String(c.id), v_playlistId: [Number(id)] }), 'QQ 音乐歌单收藏失败');
    if ((d.v_failedPlaylistId || []).length) throw new Error('QQ 音乐歌单收藏失败');
  },
  async followArtist(id, on) {
    const c = mustLogin();
    await webWrite('https://c.y.qq.com/rsc/fcgi-bin/fcg_order_singer_' + (on ? 'add' : 'del') + '.fcg?' + qs({ g_tk: hash33(c.key, 5381), format: 'json', singermid: id.replace(/^ar/, '') }), 'QQ 音乐关注失败');
  },
  async editPlaylist(pid, op, mids) {
    mustLogin(); await needIds(mids);
    const v_songInfo = mids.filter((m) => ids[m]).map(songRef);
    if (!v_songInfo.length) throw new Error('未找到歌曲信息');
    const d = await call('music.musicasset.PlaylistDetailWrite', op === 'add' ? 'AddSonglist' : 'DelSonglist', { dirId: await dirIdOf(pid), tid: pid === 'liked' ? 0 : Number(pid), bFmtUtf8: true, v_songInfo });
    if (d.retCode && d.retCode !== 80092) throw new Error('QQ 音乐歌单编辑失败（' + d.retCode + '）');
  },
  async subAlbum(id, on) {
    if (!cred()) throw new Error('请先登录 QQ 音乐');
    const mid = id.replace(/^al/, '');
    if (!alIds[mid]) {
      const info = await call('music.musichallAlbum.AlbumInfoServer', 'GetAlbumDetail', { albumMid: mid });
      if (info && info.basicInfo && info.basicInfo.albumID) capPut(alIds, mid, info.basicInfo.albumID);
    }
    if (!alIds[mid]) throw new Error('未找到该专辑 ID');
    const d = okRet(await call('music.musicasset.AlbumFavWrite', on ? 'FavAlbum' : 'CancelFavAlbum', { uin: String(cred().id), v_albumId: [Number(alIds[mid])] }), 'QQ 音乐专辑收藏失败');
    if ((d.v_failedAlbumId || []).length) throw new Error('QQ 音乐专辑收藏失败');
  },
  async setCookie(text) {
    const get = (k) => { const m = new RegExp('(?:^|[;\\s])' + k + '=([^;\\s]+)').exec(text || ''); return m ? m[1] : ''; };
    const uin = (get('uin') || get('qqmusic_uin') || get('wxuin')).replace(/^[o0]+/i, '');
    const key = get('qm_keyst') || get('qqmusic_key') || '';
    const type = Number(get('tmeLoginType')) || (key.startsWith('W_X') ? 1 : 2);
    if (!uin || !key) throw new Error('Cookie 里需要包含 uin 和 qm_keyst（或 qqmusic_key）');
    return finish({ str_musicid: uin, musickey: key, openid: get('wxopenid') || get('psrf_qqopenid') || get('openid'), encryptUin: get('euin') }, type);
  },
  async logout() { nk.store.set('cred', null); forget(); },

  // ---------- 换设备时搬账号（宿主 accounts.migrate） ----------
  exportCredentials() { const c = cred(); return c ? { format: 'qqm-v1', cred: c } : null; },
  importCredentials(p) {
    const c = p && p.format === 'qqm-v1' && p.cred, id = c && uinOf(c.id);
    if (!id || typeof c.key !== 'string' || !c.key || ![1, 2].includes(Number(c.type))) return { ok: false, message: '登录信息不完整' };
    const next = { id, key: c.key, type: Number(c.type) };
    ['openid', 'refresh', 'nick', 'avatar', 'euin'].forEach((k) => { if (typeof c[k] === 'string' && c[k]) next[k] = c[k]; });
    forget(); nk.store.set('cred', next);
    return { ok: true };
  },
  async verifyCredentials() {
    if (!cred()) return { ok: false, reason: 'expired' };
    try { return (await alive()) ? { ok: true } : { ok: false, reason: 'expired' }; } catch (e) { return { ok: false, reason: 'network' }; }
  },

  // ---------- 设置（设置 → 播放） ----------
  // 有系统密钥库时只留一个入口，选项都在那一页；没有的设备不能单独登录会员账号，选项就直接放在这里
  settings: hasVipSlot ? [{ section: 'play', key: 'accounts', type: 'action', title: '账号', button: '管理', action: 'openPage' }] : [
    { section: 'play', key: 'info', type: 'action', title: '排查信息', button: '复制', action: 'copyInfo' },
  ],
  /** 插件自己的设置页（设置 → 播放 → 账号）：登录账号和会员账号各一块 */
  async render() {
    const card = (title, ...children) => ({ type: 'card', gap: 10, children: [{ type: 'text', text: title, weight: 700, size: 16 }, ...children] });
    const person = (x, state, bad) => {
      const text = { type: 'text', text: state, tone: bad ? 'bad' : 'sub', size: 13 };
      return !x || !x.name ? [text] : [{ type: 'row', wrap: false, gap: 12, children: [{ type: 'cover', url: x.avatar || '', title: x.name, size: 44 },
        { type: 'column', grow: true, gap: 2, children: [{ type: 'text', text: x.name, weight: 700, size: 15, lines: 1 }].concat(bad ? [text] : []) }] }];
    };
    const c = cred(), from = vipFrom(), who = [];
    if (c) askLogin();
    if (hasVipSlot) who.push({ type: 'select', label: '账号', value: from, options: VIP_FROM, action: 'setVipFrom' });
    if (from === 'own') {
      let st = 'empty', rev; try { const x = await nk.auth.status('vip'); st = x.state; rev = x.rev; } catch (e) { /* 当没登录 */ }
      // 换过账号、移除了：存着的头像和名字是上一个号的
      if (st === 'empty' || (vipRev !== undefined && rev !== vipRev && st === 'ready')) dropVipCard();
      vipRev = rev;
      if (st === 'ready' && nk.host.has('auth.profile')) askVip();
      const buttons = [{ type: 'button', text: st === 'ready' ? '换一个账号' : '扫码登录', primary: st !== 'ready', action: 'vipSignIn' }];
      if (st === 'ready' || st === 'relogin') buttons.push({ type: 'button', text: '移除', action: 'vipRemove' });
      who.push(...person(st === 'empty' ? null : nk.store.get('vipCard'), { ready: '已登录', relogin: '登录已失效，要重新扫码' }[st] || '未登录', st === 'relogin'), { type: 'row', gap: 8, children: buttons });
    }
    return { type: 'column', gap: 12, children: [
      card('登录账号', ...person(c && { name: c.nick || String(c.id), avatar: c.avatar }, !c ? '未登录' : loginDead ? '登录已失效，要重新登录' : '已登录', !!c && loginDead)),
      ...(who.length ? [card('会员账号', ...who)] : []),
      { type: 'row', gap: 8, children: [{ type: 'button', text: '复制排查信息', action: 'copyInfo' }] },
    ] };
  },
  onAction(action, payload) {
    const v = (payload || {}).value;
    switch (action) {
      // 切回沿用时，单独登录过的先留着，换回来不用重新扫码
      case 'setVipFrom': nk.store.set('vipFrom', v === 'own' ? 'own' : 'login'); return { refresh: true };
      case 'openPage': return { open: 'plugin:qqmusic' };
      case 'vipSignIn': return nk.auth.open({ slot: 'vip' });
      case 'vipRemove': return nk.auth.remove('vip');
      case 'copyInfo': nk.ui.copy(debugInfo()); return { toast: '已复制' };
      default: return null;
    }
  },

  /** 登录方式：网页登录（内嵌 QQ 互联页，手机和电脑同一套）、QQ 扫码、微信扫码 */
  // 扫码是主要方式；网页登录（账号密码 / 快捷登录）作为备选放最后
  loginModes() { return [{ id: 'qq', name: 'QQ 扫码' }, { id: 'wx', name: '微信扫码' }, { id: 'web', name: '网页登录（备选）', web: true }]; },

  /** 扫码登录第一步：返回二维码图片（base64）和查询用的 key */
  async loginQr(mode) {
    if (mode === 'wx') {
      const page = await req('https://open.weixin.qq.com/connect/qrconnect?' + qs({ appid: WX_APPID, redirect_uri: REDIRECT + '?login_type=2&surl=https://y.qq.com/', response_type: 'code', scope: 'snsapi_login', state: 'STATE', href: 'https://y.qq.com/mediastyle/music_v17/src/css/popup_wechat.css#wechat_redirect' }));
      const m = /uuid=(.+?)"/.exec(page.body); if (!m) throw new Error('获取微信二维码失败');
      const img = await req('https://open.weixin.qq.com/connect/qrcode/' + m[1], { binary: true, referer: 'https://open.weixin.qq.com/connect/qrconnect' });
      return { image: img.bodyBase64, key: 'wx:' + m[1], hint: '用微信扫码，并在手机上点确认', poll: 300, saveApp: 'weixin://dl/scan', saveAppName: '微信' };
    }
    jar = {};
    await req('https://xui.ptlogin2.qq.com/cgi-bin/xlogin?' + qs({ appid: '716027609', daid: '383', style: '33', login_text: '登录', hide_title_bar: '1', hide_border: '1', target: 'self', s_url: U1, pt_3rd_aid: '100497308', theme: '2' }), { referer: 'https://graph.qq.com/' });
    const r = await req('https://xui.ptlogin2.qq.com/ssl/ptqrshow?' + qs({ appid: '716027609', e: '2', l: 'M', s: '3', d: '72', v: '4', t: String(Math.random()), daid: '383', pt_3rd_aid: '100497308', u1: U1 }), { binary: true });
    const key = jarGet('qrsig'); if (!key) throw new Error('获取 QQ 二维码失败');
    return { image: r.bodyBase64, key, hint: '用手机 QQ 扫码，并在手机上点确认' };
  },
  /** 扫码登录第二步：轮询状态 wait / scanned / done / expired / refused */
  async loginCheck(key, ctx) {
    if (key.startsWith('wx:')) {
      // 微信是长轮询：一次最多挂 30 秒
      let t = '';
      try { t = (await req('https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=' + key.slice(3) + '&_=' + Date.now(), { referer: 'https://open.weixin.qq.com/', timeout: 35 })).body; } catch (e) { return { state: 'wait' }; }
      const m = /window\.wx_errcode=(\d+);window\.wx_code='([^']*)'/.exec(t); if (!m) return { state: 'wait' };
      const st = qrState(Number(m[1])); if (st !== 'done') return { state: st };
      if (!m[2]) throw new Error('微信登录：获取 code 失败');
      return finish(await call('music.login.LoginServer', 'Login', { code: m[2], strAppid: WX_APPID }, { tmeLoginType: 1 }), 1, ctx);
    }
    const pr = (await req('https://xui.ptlogin2.qq.com/ssl/ptqrlogin?' + qs({ u1: U1, ptqrtoken: hash33(key), ptredirect: '0', h: '1', t: '1', g: '1', from_ui: '1', ptlang: '2052', action: '0-0-' + Date.now(), js_ver: '25100115', js_type: '1', login_sig: jarGet('pt_login_sig') || '', pt_uistyle: '40', aid: '716027609', daid: '383', pt_3rd_aid: '100497308', o1vId: '', pt_js_version: 'v1.0.0' })));
    const t = pr.body;
    const m = /ptuiCB\((.*?)\)/.exec(t); if (!m) return { state: 'wait', message: pr.status !== 200 ? 'QQ 返回 HTTP ' + pr.status + '，还在重试' : undefined };
    const args = (m[1].match(/'((?:\\.|[^'])*)'/g) || []).map(x => x.slice(1, -1));
    const code = Number(args[0]);
    const st = qrState(code); if (st !== 'done') return { state: st };
    // 确认了：check_sig 拿 p_skey → authorize 拿 code → 换 QQ 音乐凭证
    let r = await req(args[2]);
    for (let i = 0; !jarGet('p_skey') && r.header('location') && i < 4; i++) r = await req(r.header('location'));
    const pskey = jarGet('p_skey', 'graph.qq.com') || jarGet('p_skey');
    if (!pskey) throw new Error('QQ 登录：获取 p_skey 失败');
    const a = await req('https://graph.qq.com/oauth2.0/authorize', { referer: 'https://graph.qq.com/', form: {
      response_type: 'code', client_id: '100497308', redirect_uri: REDIRECT + '?login_type=1&surl=https://y.qq.com/', scope: '', state: 'state', switch: '',
      from_ptlogin: '1', src: '1', update_auth: '1', openapi: '1010', g_tk: String(hash33(pskey, 5381)), auth_time: String(Date.now()),
      ui: Array.from({ length: 32 }, () => '0123456789ABCDEF'[Math.floor(Math.random() * 16)]).join('') } });
    const cm = /[?&]code=([^&]+)/.exec(a.header('location') || ''); if (!cm) throw new Error('QQ 登录：获取 code 失败');
    jar = {};
    return finish(await call('QQConnectLogin.LoginServer', 'QQLogin', { code: cm[1] }, { tmeLoginType: 2 }), 2, ctx);
  },

  // ---------- 网页登录 ----------
  /** 手机和电脑统一用 QQ 互联电脑版登录页（扫码 / 账号密码 / 快捷登录），不再跳转手机 QQ；done：网页跳到这里就算登录完成 */
  loginWeb() {
    const q = qs({ response_type: 'code', client_id: '100497308', redirect_uri: REDIRECT + '?login_type=1&surl=https://y.qq.com/', state: 'state', display: 'pc' });
    return { url: 'https://graph.qq.com/oauth2.0/show?which=Login&' + q, pc: true,
      done: '^https://y\\.qq\\.com/portal/wx_redirect\\.html',
      hint: '用手机 QQ 扫码，或者用账号密码登录；电脑上已经登录了 QQ 时可直接点头像快捷登录' };
  },
  async loginWebDone(url, cookie, ctx) {
    const m = /[?&]code=([^&#]+)/.exec(url); if (!m) throw new Error('没有拿到登录 code');
    return finish(await call('QQConnectLogin.LoginServer', 'QQLogin', { code: m[1] }, { tmeLoginType: 2 }), 2, ctx);
  },
});
