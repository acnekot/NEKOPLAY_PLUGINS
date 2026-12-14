// @id dlna_cast
// @name DLNA 投放
// @name:en DLNA Cast
// @name:ja DLNA キャスト
// @type feature
// @version 1.4.1
// @api 4
// @minHost 0.7.1
// @permissions storage, lan, lan.serve, player.remote
// @author NEKOPLAY
// @desc 把歌投到局域网里的 DLNA 音箱、电视播放
// @desc:en Play songs on DLNA speakers and TVs on your network
// @desc:ja 曲を LAN 内の DLNA スピーカーやテレビで再生
// @details 曲目菜单（列表里长按、播放页「更多」）多出「投放到 DLNA 设备」和「停止 DLNA 投放」，本地歌和已下载的歌都能投；新版电脑版 NEKOPLAY 还能投没下载的在线歌（由电脑代取音频，设备不用装音源也不用登录）
// @details 「设置 → 播放」里点「选择设备」：搜索局域网里的 DLNA 播放设备，或者手动填设备说明地址（如 http://192.168.1.8:8200/description.xml）或 IP:端口
// @details 新版 NEKOPLAY 的「播放设备」面板里也会列出搜到的 DLNA 设备：点一台就选它当投放设备，点正在投放的那台就停止投放
// @details 投放后由设备从这台电脑拉取歌曲播放，支持拖进度；停止投放后地址立即收回
// @details 新版电脑版 NEKOPLAY 投放后播放页和播放条跟着设备走：进度条、时间和歌词高亮按设备实际播放位置走，在设备上暂停、继续、跳转也会同步；设备支持跳转时在 NEKOPLAY 拖进度条能控制设备。设备报不出进度时显示 --:--，不拿估算值冒充；设备停止、断开或换放别的内容时提示投放已结束
// @details 投放前先问设备收哪些格式；设备不收这首的格式（比如只收 MP3 的音箱遇到 FLAC）时，新版 NEKOPLAY 先在电脑上转成设备收的 MP3 / WAV 再投，转码要几秒
// @details 投放中在列表里点歌、点上一首 / 下一首，新版 NEKOPLAY 会把那首投到设备上；一首放完自动投下一首
// @details 在线歌在音响支持原格式且无需自定义请求头时优先直链投放（音响不支持 HTTPS 时自动尝试同 CDN 的 HTTP 版本），不可用或需转码时回退到本地服务
// @details 设备 15 秒内没来电脑取歌时会明确提示「音响没有连上本机」，方便区分是本地网络 / 防火墙拦截还是格式不支持
// @details 需要桌面版 NEKOPLAY（Windows / macOS / Linux）；macOS 首次投放请允许「系统设置 > 隐私与安全性 > 本地网络 / 防火墙」，Windows 允许「专用网络」即可
// @details 例：NEKOPLAY → MiAir Next → 小米 AI 音箱；其他兼容 DLNA MediaRenderer 的设备同理

if (!nk.host.has || !nk.host.has('actions.track')) throw new Error('需要更新 NEKOPLAY：这个插件用到插件接口 v3');
const CAN_CAST = nk.host.has('lan.serve');
const CAN_ONLINE = nk.host.has('lan.serveOnline');
// 本体 0.8.4+（#143）：把投放发布成一个跟着设备走的远端会话
const CAN_SYNC = nk.host.has('player.remote@3');
// 本体 0.8.4+：serve 认曲目引用和 accept、nk.lan.stats；有播放内核时能转码
const CAN_V2 = nk.host.has('lan.serve@2');
const CAN_TRANSCODE = CAN_V2 && nk.host.has('lan.transcode');
/** 同步时多久问一次设备 */
const POLL_MS = 1000;
const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AVT = 'urn:schemas-upnp-org:service:AVTransport:';
const CM = 'urn:schemas-upnp-org:service:ConnectionManager:';

// ---------- 小工具 ----------
const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const unesc = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = new RegExp('<(?:[\\w-]+:)?' + name + '[^>]*>([\\s\\S]*?)</(?:[\\w-]+:)?' + name + '>', 'i').exec(xml); return m ? unesc(m[1].trim()) : ''; };
const hostOf = (url) => { const m = /^https?:\/\/(\[[^\]]+\]|[^/:?#]+)/i.exec(url || ''); return m ? m[1].replace(/^\[|\]$/g, '') : ''; };
/** 相对地址按设备说明的地址（或 URLBase）补全 */
function absolute(base, rel) {
  if (/^https?:\/\//i.test(rel)) return rel;
  const origin = (/^(https?:\/\/[^/?#]+)/i.exec(base) || [])[1] || '';
  if (rel.startsWith('/')) return origin + rel;
  const dir = base.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  return (dir.endsWith('/') ? dir : dir + '/') + rel;
}
/** 毫秒 → H:MM:SS.000（DIDL 的 duration） */
function hms(ms) {
  const s = Math.max(0, Math.floor((ms || 0) / 1000));
  return Math.floor(s / 3600) + ':' + String(Math.floor(s / 60) % 60).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0') + '.000';
}

/** H:MM:SS[.fff] → 毫秒；NOT_IMPLEMENTED、空串之类拿不到的返回 null */
function parseTime(t) {
  const m = /^\s*(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d+))?\s*$/.exec(String(t || ''));
  if (!m) return null;
  const frac = m[4] ? Number(('0.' + m[4])) : 0;
  return ((+m[1]) * 3600 + (+m[2]) * 60 + (+m[3]) + frac) * 1000 | 0;
}
/** 毫秒 → H:MM:SS（Seek 的 REL_TIME） */
function hmsSeek(ms) { return hms(ms).replace(/\.000$/, ''); }

/** 读设备说明：名字和 AVTransport 的控制地址；不是播放设备时抛错 */
async function describe(location) {
  const r = await nk.http({ url: location, timeout: 5 });
  if (r.status !== 200) throw new Error('读不到设备说明（HTTP ' + r.status + '）');
  const xml = r.body || '';
  const base = tag(xml, 'URLBase') || location;
  const services = xml.match(/<(?:[\w-]+:)?service>[\s\S]*?<\/(?:[\w-]+:)?service>/gi) || [];
  const svc = services.find((s) => tag(s, 'serviceType').indexOf(AVT) === 0);
  if (!svc) throw new Error('这个设备不能接收投放（没有 AVTransport 服务）');
  const cm = services.find((s) => tag(s, 'serviceType').indexOf(CM) === 0);
  return { location, name: tag(xml, 'friendlyName') || hostOf(location), model: tag(xml, 'modelName'),
    control: absolute(base, tag(svc, 'controlURL')), service: tag(svc, 'serviceType'),
    cm: cm ? { control: absolute(base, tag(cm, 'controlURL')), service: tag(cm, 'serviceType') } : null };
}

/** 发一个 AVTransport 动作；设备回错误时抛出它给的说明 */
function soap(dev, action, args) { return call(dev, action, args, true); }

/** 发一个 UPnP 动作到 svc（{control, service}）；instance 为 true 时带 InstanceID=0（AVTransport 的动作都要） */
async function call(svc, action, args, instance) {
  const body = '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + '<u:' + action + ' xmlns:u="' + svc.service + '">' + (instance ? '<InstanceID>0</InstanceID>' : '')
    + Object.keys(args || {}).map((k) => '<' + k + '>' + esc(args[k]) + '</' + k + '>').join('')
    + '</u:' + action + '></s:Body></s:Envelope>';
  const r = await nk.http({ url: svc.control, method: 'POST', body, timeout: 8,
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: '"' + svc.service + '#' + action + '"' } });
  if (r.status !== 200) {
    const why = tag(r.body || '', 'errorDescription') || tag(r.body || '', 'faultstring');
    throw new Error(action + ' 失败（HTTP ' + r.status + (why ? '：' + why : '') + '）');
  }
  return r.body || '';
}

/** 设备显示用的元数据（DIDL-Lite）：protocolInfo 按实际发出的协议与格式填写 */
function didl(s) {
  const proto = /^https:\/\//i.test(String(s.url || '')) ? 'https-get' : 'http-get';
  const mime = String(s.mime || 'audio/mpeg').trim();
  const m = mime.split(';')[0].trim().toLowerCase();
  const extra = s.direct || m === 'audio/flac'
    ? '*'
    : m === 'audio/mpeg'
      ? 'DLNA.ORG_PN=MP3;DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000'
      : m === 'audio/l16'
        ? 'DLNA.ORG_PN=LPCM;DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000'
        : '*';
  const info = proto + ':*:' + mime + ':' + extra;
  return '<DIDL-Lite xmlns="urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:upnp="urn:schemas-upnp-org:metadata-1-0/upnp/">'
    + '<item id="nekoplay" parentID="-1" restricted="1">'
    + '<dc:title>' + esc(s.title) + '</dc:title><dc:creator>' + esc(s.artist) + '</dc:creator>'
    + '<upnp:artist>' + esc(s.artist) + '</upnp:artist><upnp:album>' + esc(s.album) + '</upnp:album>'
    + (s.cover && /^https?:\/\//.test(s.cover) ? '<upnp:albumArtURI>' + esc(s.cover) + '</upnp:albumArtURI>' : '')
    + '<upnp:class>object.item.audioItem.musicTrack</upnp:class>'
    + '<res protocolInfo="' + info + '"' + (s.size >= 0 ? ' size="' + s.size + '"' : '') + (s.duration > 0 ? ' duration="' + hms(s.duration) + '"' : '') + '>' + esc(s.url) + '</res>'
    + '</item></DIDL-Lite>';
}

// ---------- 状态 ----------
const device = () => nk.store.get('device');
const casting = () => nk.store.get('casting');
let found = null; // 上次搜到的设备
let scanning = false;
let note = '';

/** 手动填的地址：完整网址当设备说明地址；只有 IP[:端口] 时在搜到的设备里找这台 */
async function resolveManual(text) {
  const v = String(text || '').trim();
  if (!v) throw new Error('先填设备地址');
  if (/^https?:\/\//i.test(v)) return describe(v);
  const host = v.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const port = (/:(\d+)$/.exec(v) || [])[1];
  const l = await nk.lan.discover({ st: RENDERER, timeout: 3000 });
  const hit = l.find((d) => hostOf(d.location) === host && (!port || d.location.indexOf(':' + port + '/') > 0));
  if (!hit) throw new Error('在局域网里没找到 ' + v + '，请填完整的设备说明地址');
  return describe(hit.location);
}

async function scan() {
  scanning = true; note = '';
  try {
    const l = await nk.lan.discover({ st: RENDERER, timeout: 3000 });
    const seen = {};
    const out = [];
    for (const d of l) {
      if (seen[d.location]) continue; seen[d.location] = 1;
      try { out.push(await describe(d.location)); } catch (e) { nk.log('跳过', d.location, String(e && e.message || e)); }
    }
    found = out;
    note = out.length ? '' : '没有搜到设备。确认设备和电脑在同一个局域网，或者手动填地址';
  } finally { scanning = false; }
}

async function stopCast(quiet) {
  const c = casting();
  const d = device();
  queue = null;
  await endSync('已停止投放');
  nk.store.set('casting', null);
  nk.lan.stop();
  if (c && d) { try { await soap(d, 'Stop', {}); } catch (e) { if (!quiet) throw e; } }
  return c;
}

// ---------- 设备收哪些格式 ----------
const sinks = {}; // 设备说明地址 → 收的类型（GetProtocolInfo 的 Sink 第三段）；问不到是 null
const sinkHttps = {}; // 设备说明地址 → 是否声明支持 https-get

/** 老版本存下的设备没有 ConnectionManager 地址：重新读一次设备说明补上 */
async function withCm(d) {
  if (d.cm !== undefined) return d;
  try {
    const f = await describe(d.location);
    if (device() && device().location === d.location) nk.store.set('device', f);
    return f;
  } catch (e) { return Object.assign({}, d, { cm: null }); }
}

async function sinkOf(d) {
  if (Object.prototype.hasOwnProperty.call(sinks, d.location)) return sinks[d.location];
  let l = null;
  let https = false;
  if (d.cm) {
    try {
      const sink = tag(await call(d.cm, 'GetProtocolInfo', {}, false), 'Sink');
      const parts = sink.split(',').map((p) => p.trim()).filter(Boolean);
      https = parts.some((p) => /^https-get:/i.test(p));
      l = parts.map((p) => (p.split(':')[2] || '').trim()).filter(Boolean);
      if (!l.length) l = null;
    } catch (e) { nk.log('问不到设备收的格式', String(e && e.message || e)); }
  }
  sinks[d.location] = l;
  sinkHttps[d.location] = https;
  return l;
}

/** 给人看的格式名：audio/mpeg → MP3 */
function formatNames(l) {
  const map = { 'audio/mpeg': 'MP3', 'audio/mp3': 'MP3', 'audio/x-mp3': 'MP3', 'audio/flac': 'FLAC', 'audio/x-flac': 'FLAC', 'audio/wav': 'WAV', 'audio/x-wav': 'WAV',
    'audio/wave': 'WAV', 'audio/l16': 'LPCM', 'audio/mp4': 'AAC', 'audio/x-m4a': 'AAC', 'audio/aac': 'AAC', 'audio/ogg': 'OGG', 'audio/x-ms-wma': 'WMA', 'audio/ape': 'APE', 'audio/x-ape': 'APE' };
  const out = [];
  (l || []).forEach((m) => {
    const k = m.split(';')[0].trim().toLowerCase();
    if (k.indexOf('audio/') !== 0 && k !== '*' && k !== '*/*') return;
    const n = k === '*' || k === '*/*' || k === 'audio/*' ? '任意格式' : (map[k] || k.replace('audio/', '').toUpperCase());
    if (out.indexOf(n) < 0) out.push(n);
  });
  return out;
}

// ---------- 投放队列 ----------
// 投放中在列表里点歌、上一首 / 下一首（本体发 replace / playItem / next / prev / add）：插件记住这串歌，逐首投给设备
let queue = null; // { tracks: [曲目或曲目引用], items: [项 id], index }
let qseq = 0;
const newItems = (n) => { qseq++; return Array.from({ length: n }, (_, i) => 'q' + qseq + '_' + i); };

// ---------- 跟着设备同步（#143） ----------
// 投放后把设备发布成本体的远端会话：播放页、播放条、进度条、歌词都跟着设备报的位置走，
// 在 NEKOPLAY 里点播放 / 暂停 / 拖进度经 onRemoteCommand 转给设备。
let sync = null; // { sid, dev, s, timer, busy, fails, state, pos, known, sawPlay, zeroSince, startedAt, seekable, switching }

/** 设备说的状态 + 位置 → 会话快照；withQueue 时带上整个队列（换歌时发一次，平时不重复发） */
function snapOf(x, withQueue) {
  const s = x.s;
  const dur = x.dur > 0 ? x.dur : (s.duration || 0);
  const o = { track: { served: s.url, title: s.title, artist: s.artist, album: s.album, duration: dur, cover: s.cover },
    playing: x.state === 'PLAYING', loading: x.state === 'TRANSITIONING' || !x.sawPlay,
    position: x.known ? Math.max(0, x.pos) : 0, duration: dur, positionKnown: !!x.known };
  if (queue) {
    o.index = queue.index; o.itemId = queue.items[queue.index];
    if (withQueue) {
      o.queue = queue.tracks.map((t, i) => (i === queue.index ? Object.assign({}, t, { served: s.url }) : t));
      o.items = queue.items.slice();
    }
  }
  return o;
}

/** 远端会话支持的操作：有队列能力时多了点歌和切歌 */
function opsOf(seekable) {
  return ['play', 'pause', 'toggle'].concat(seekable ? ['seek'] : [], CAN_V2 ? ['next', 'prev', 'playItem', 'replace', 'add'] : []);
}

function fresh(x, s) {
  Object.assign(x, { s, state: 'TRANSITIONING', pos: 0, dur: 0, known: false, sawPlay: false, zeroSince: 0, startedAt: Date.now(), fails: 0, hitsSeen: false });
}

async function startSync(d, s) {
  if (!CAN_SYNC) return;
  // 同一台设备上换歌：接着用这个会话，界面不跳回本机
  if (sync && sync.dev.location === d.location) {
    const x = sync;
    x.dev = d; fresh(x, s);
    try { await nk.player.session.update(x.sid, { snapshot: snapOf(x, true), connected: true, error: '' }); } catch (e) { /* 会话没了就当没同步 */ }
    return;
  }
  await endSync(null);
  // 设备说了自己能做哪些操作：明确不带 Seek 的就不让拖；问不到的先当能拖，拖失败时提示
  let seekable = true;
  try {
    const acts = tag(await soap(d, 'GetCurrentTransportActions', {}), 'Actions');
    if (acts) seekable = /(^|,)\s*Seek\s*(,|$)/i.test(acts) || /seek/i.test(acts);
  } catch (e) { /* 不少设备不实现这个动作 */ }
  const x = { sid: null, dev: d, timer: null, busy: false, seekable, switching: false };
  fresh(x, s);
  try {
    x.sid = await nk.player.session.registerProvider({ name: d.name, platform: 'dlna', cast: true,
      ops: opsOf(seekable), actions: [{ id: 'stop', label: '停止投放' }], snapshot: snapOf(x, true) });
  } catch (e) {
    // 没给「远端播放会话」权限：照旧投放，只是界面不跟着设备走
    nk.log('不同步进度', String(e && e.message || e));
    return;
  }
  sync = x;
  x.timer = setInterval(() => { poll(x); }, POLL_MS);
  poll(x);
}

/** 结束同步；msg 为 null 时不提示（换歌时接着投下一首） */
async function endSync(msg) {
  const x = sync;
  if (!x) return;
  sync = null;
  if (x.timer) clearInterval(x.timer);
  try { await nk.player.session.unregister(x.sid, { message: msg || '' }); } catch (e) { /* 插件被停用时本体已经撤掉了 */ }
}

/** 设备自己停了、断了或换放别的：收回地址，界面说明原因 */
async function deviceEnded(x, msg) {
  if (sync !== x) return;
  queue = null;
  await endSync(msg);
  if (casting() && casting().url === x.s.url) { nk.store.set('casting', null); nk.lan.stop(); }
}

/** 设备有没有来这台电脑取过歌（本体 lan.serve@2）；直链投放或问不到返回 null */
function fetched(x) {
  if (x.s && x.s.direct) return null;
  if (!CAN_V2 || !nk.lan.stats) return null;
  try { const st = nk.lan.stats(x.s.url); return st ? st.hits > 0 : null; } catch (e) { return null; }
}
const NO_FETCH = '音响没有连上本机（15 秒内未收到拉流请求）：如使用 macOS，请检查「系统设置 > 隐私与安全性 > 本地网络」和「防火墙」是否允许 NEKOPLAY；或确认电脑与音响在同一局域网';

/** 问一次设备的状态和位置 */
async function poll(x) {
  if (sync !== x || x.busy || x.switching) return;
  x.busy = true;
  try {
    const ti = await soap(x.dev, 'GetTransportInfo', {});
    const state = tag(ti, 'CurrentTransportState').toUpperCase();
    let pi = '';
    try { pi = await soap(x.dev, 'GetPositionInfo', {}); } catch (e) { pi = ''; }
    if (sync !== x || x.switching) return;
    const wasDown = x.fails >= 3;
    x.fails = 0;
    // 设备换放别的内容了（别的 App 投了歌、在音箱上点了别的）：不再跟着它
    const uri = tag(pi, 'TrackURI');
    if (uri && uri !== x.s.url && uri.indexOf(x.s.url) < 0 && x.sawPlay) { await deviceEnded(x, '设备已经在放别的内容'); return; }
    // 设备说在放，但从没来取过歌：它放的不是这首（或者根本没放出声）
    const got = fetched(x);
    if (got) x.hitsSeen = true;
    const waited = Date.now() - x.startedAt;
    if (got === false && waited > 15000) { await deviceEnded(x, NO_FETCH); return; }
    if (state === 'PLAYING') x.sawPlay = true;
    if (state === 'STOPPED' || state === 'NO_MEDIA_PRESENT') {
      if (x.sawPlay) {
        const nearEnd = x.known && x.dur > 0 && x.dur - x.pos < 5000;
        // 一首放完：队列里还有就投下一首
        if (nearEnd && queue && queue.index + 1 < queue.tracks.length) { x.switching = true; setTimeout(() => { playAt(queue.index + 1).catch((e) => deviceEnded(x, String(e && e.message || e))).then(() => { x.switching = false; }); }, 0); return; }
        await deviceEnded(x, nearEnd ? '这首歌在设备上放完了' : '设备停止了播放');
        return;
      }
      if (waited > 20000) {
        await deviceEnded(x, got === false ? NO_FETCH : x.hitsSeen ? '音响已连上本机并拉取音频，但没有开始播放，可能是音响不支持当前音频格式' : '设备没有开始播放');
        return;
      }
    }
    const rel = pi ? parseTime(tag(pi, 'RelTime')) : null;
    const dur = pi ? parseTime(tag(pi, 'TrackDuration')) : null;
    if (dur && dur > 0) x.dur = dur;
    // 位置一直停在 0 却说在播放：多半是设备不报进度，别把 0 当真
    if (rel === 0 && state === 'PLAYING') { if (!x.zeroSince) x.zeroSince = Date.now(); } else x.zeroSince = 0;
    x.known = rel != null && !(x.zeroSince && Date.now() - x.zeroSince > 5000);
    if (rel != null) x.pos = rel;
    x.state = state || x.state;
    const o = { snapshot: snapOf(x, false) };
    if (wasDown) { o.connected = true; o.error = ''; }
    await nk.player.session.update(x.sid, o);
  } catch (e) {
    if (sync !== x) return;
    x.fails++;
    // 连着 3 次问不到：显示已断开，不再往前推进度；半分钟还连不上就结束同步
    if (x.fails === 3) { try { await nk.player.session.update(x.sid, { connected: false, error: '设备没有回应' }); } catch (_) {} }
    if (x.fails >= 30) await deviceEnded(x, '和设备的连接断了');
  } finally { x.busy = false; }
}

const queueOp = (op) => ['next', 'prev', 'playItem', 'replace', 'add'].indexOf(op) >= 0;

/** 投放中切歌、点歌、加歌（本体 Ctl 发来的 next / prev / playItem / replace / add） */
async function queueCmd(cmd) {
  const op = cmd.op;
  if (!queue) queue = { tracks: [], items: [], index: -1 };
  if (op === 'add') {
    const l = Array.isArray(cmd.tracks) ? cmd.tracks.filter(Boolean) : [];
    if (!l.length) return { ok: false, message: '没有要加的歌' };
    const at = cmd.after === 'current' ? queue.index + 1 : queue.tracks.length;
    queue.tracks.splice(at, 0, ...l);
    queue.items.splice(at, 0, ...newItems(l.length));
    if (sync) { try { await nk.player.session.update(sync.sid, { snapshot: snapOf(sync, true) }); } catch (e) { /* 只影响显示 */ } }
    return { ok: true };
  }
  let i;
  if (op === 'replace') {
    const l = Array.isArray(cmd.tracks) ? cmd.tracks.filter(Boolean) : [];
    if (!l.length) return { ok: false, message: '没有要放的歌' };
    queue = { tracks: l, items: newItems(l.length), index: 0 };
    i = Math.max(0, Math.min(l.length - 1, cmd.index | 0));
  } else if (op === 'playItem') i = queue.items.indexOf(String(cmd.item));
  else if (op === 'next') i = queue.index + 1;
  else i = queue.index - 1;
  if (i < 0 || i >= queue.tracks.length) return { ok: false, message: op === 'next' ? '已经是最后一首' : op === 'prev' ? '已经是第一首' : '队列里没有这首' };
  const r = await playAt(i);
  try { if (r && r.toast) nk.ui.toast(r.toast); } catch (e) { /* 老本体没有 */ }
  return { ok: true };
}

/** 投队列里第 i 首 */
async function playAt(i) {
  if (!queue || i < 0 || i >= queue.tracks.length) throw new Error('队列里没有这首');
  queue.index = i;
  return cast(queue.tracks[i], true);
}

/** 把一首歌投到选好的设备；fromQueue 为 false 时（曲目菜单里点的）队列重置成只有这一首 */
async function cast(track, fromQueue) {
  if (!CAN_CAST) return { toast: '这个版本的 NEKOPLAY 不支持投放（需要桌面版 0.7.1 或更新）' };
  let d = device();
  if (!d) return { toast: '先选一个投放设备', open: 'plugin:dlna_cast' };
  if (!track || !(track.id || track.kind)) return { toast: '这首歌不能投放' };
  if (!fromQueue) queue = { tracks: [track], items: newItems(1), index: 0 };
  const x = sync && sync.dev.location === d.location ? sync : null;
  if (x) x.switching = true;
  try {
    if (!x) await endSync(null);
    d = CAN_V2 ? await withCm(d) : d;
    const sink = CAN_V2 ? await sinkOf(d) : null;
    // 设备收的格式里没有「任意格式」时可能要转码，先说一声（转码要几秒）
    if (CAN_TRANSCODE && sink && !sink.some((m) => /^(\*|\*\/\*|audio\/\*)$/i.test(m.split(';')[0].trim()))) {
      try { nk.ui.toast('正在准备投放到「' + d.name + '」…'); } catch (e) { /* 老本体没有 */ }
    }
    nk.lan.stop();
    const serveOpts = Object.assign(
      { peer: hostOf(d.control), direct: true, https: !!sinkHttps[d.location] },
      sink ? { accept: sink } : {},
    );
    const s = nk.lan.serve(track, serveOpts);
    try { await soap(d, 'Stop', {}); } catch (e) { /* 设备空闲时有的会报错，不影响 */ }
    try {
      await soap(d, 'SetAVTransportURI', { CurrentURI: s.url, CurrentURIMetaData: didl(s) });
      await soap(d, 'Play', { Speed: '1' });
    } catch (e) {
      if (!s.direct) nk.lan.stop(s.url);
      throw e;
    }
    nk.store.set('casting', { id: s.id, title: s.title, artist: s.artist, url: s.url, at: Date.now(), transcoded: s.transcoded || '', direct: !!s.direct });
    await startSync(d, s);
    const conv = s.transcoded ? '（设备不收 ' + String(s.from || '').toUpperCase() + '，已转成 ' + String(s.transcoded).toUpperCase().replace('L16', 'LPCM') + '）' : '';
    return { toast: '已投放到「' + d.name + '」：' + s.title + conv };
  } catch (e) {
    // 换歌失败：上一首的地址已经收回了，结束这次投放，别让界面卡在设备上
    if (x && sync === x) { queue = null; await endSync('换歌失败：' + String(e && e.message || e)); nk.store.set('casting', null); }
    throw e;
  } finally { if (x) x.switching = false; }
}

function pageTree() {
  const d = device();
  const c = casting();
  const kids = [
    { type: 'tag', text: 'DLNA' },
    { type: 'text', text: 'DLNA 投放', size: 28, weight: 800 },
    { type: 'text', tone: 'sub', size: 13, text: CAN_CAST
      ? '在任意曲目的菜单里点「投放到 DLNA 设备」，设备会从这台电脑拉取歌曲播放。'
        + (CAN_ONLINE ? '本地歌、已下载的歌和在线歌都能投，在线歌由这台电脑代取音频。' : '只能投本地歌和已下载的歌。')
      : '这个版本的 NEKOPLAY 不支持投放：需要桌面版 0.7.1 或更新。' },
    { type: 'divider' },
    { type: 'text', text: '当前设备', weight: 700 },
    d ? { type: 'item', title: d.name, sub: (d.model ? d.model + ' · ' : '') + hostOf(d.location), icon: 'send' }
      : { type: 'text', tone: 'sub', text: '还没有选设备' },
  ];
  const fm = d && sinks[d.location] ? formatNames(sinks[d.location]) : [];
  if (fm.length) kids.push({ type: 'text', tone: 'sub', size: 13, text: '这台设备收：' + fm.join('、') + (CAN_TRANSCODE ? '。别的格式会先转码再投' : '') });
  if (c && c.transcoded) kids.push({ type: 'text', tone: 'sub', size: 13, text: '这首已转成 ' + String(c.transcoded).toUpperCase().replace('L16', 'LPCM') + ' 投放' });
  if (c) {
    kids.push({ type: 'row', gap: 8, children: [
      { type: 'text', text: '正在投放：' + c.title + (c.artist ? ' - ' + c.artist : ''), grow: true },
      { type: 'button', text: '停止投放', action: 'stop' },
    ] });
  }
  kids.push({ type: 'divider' }, { type: 'row', gap: 8, children: [
    { type: 'button', text: scanning ? '正在搜索…' : '搜索设备', primary: true, action: 'scan' },
  ] });
  if (note) kids.push({ type: 'text', tone: 'sub', size: 13, text: note });
  (found || []).forEach((f, i) => kids.push({ type: 'item', title: f.name, sub: (f.model ? f.model + ' · ' : '') + hostOf(f.location),
    icon: 'send', trailing: d && d.location === f.location ? '当前' : '选用', action: 'pick', payload: { i } }));
  kids.push({ type: 'input', label: '手动填地址', hint: 'http://192.168.1.8:8200/description.xml 或 192.168.1.8:8200', value: d ? d.location : '', submit: '使用', action: 'manual' });
  return { type: 'column', gap: 12, children: kids };
}

/** 「播放设备」面板里的一行（本体 player.cast，#107）：id 用设备说明地址 */
function panelItem(f) {
  const d = device();
  const c = casting();
  const picked = !!(d && d.location === f.location);
  const where = f.model || hostOf(f.location);
  return { id: f.location, name: f.name, active: !!(picked && c),
    sub: picked && c ? c.title : (picked ? '已选用 · ' + where : where) };
}

nk.registerFeature({
  // 「播放设备」面板打开时调用：搜一遍局域网，选过的设备即使这次没搜到也列出来
  async castDevices() {
    if (!CAN_CAST) return [];
    try { await scan(); } catch (e) { nk.log('搜索失败', String(e && e.message || e)); }
    const d = device();
    const list = (found || []).slice();
    if (d && !list.some((f) => f.location === d.location)) list.unshift(d);
    return list.map(panelItem);
  },
  // 面板里点了一台：正在往它投就停止，否则选它当投放设备
  async onCast(e) {
    const id = e && e.id;
    const d = device();
    try {
      if (d && d.location === id && casting()) { await stopCast(true); return { ok: true, toast: '已停止投放' }; }
      const f = (found || []).find((x) => x.location === id) || (d && d.location === id ? d : null);
      if (!f) return { ok: false, message: '设备列表已经变了，请重新打开' };
      await stopCast(true);
      nk.store.set('device', f);
      return { ok: true, toast: '投放设备：' + f.name + '。在曲目菜单里点「投放到 DLNA 设备」' };
    } catch (err) {
      return { ok: false, message: String(err && err.message || err) };
    }
  },
  // 用户在播放页、播放条上操作投放会话（#143）
  async onRemoteCommand(cmd) {
    const x = sync;
    if (!x || !cmd || cmd.session !== x.sid) return { ok: false, message: '投放已经结束' };
    try {
      const op = cmd.op;
      if (op === 'action' && cmd.id === 'stop') { await stopCast(true); return { ok: true }; }
      if (op === 'play' || (op === 'toggle' && x.state !== 'PLAYING')) await soap(x.dev, 'Play', { Speed: '1' });
      else if (op === 'pause' || op === 'toggle') await soap(x.dev, 'Pause', {});
      else if (op === 'seek') {
        try { await soap(x.dev, 'Seek', { Unit: 'REL_TIME', Target: hmsSeek(cmd.position || 0) }); } catch (e) { return { ok: false, message: '这台设备不支持跳转进度' }; }
      } else if (CAN_V2 && queueOp(op)) {
        // 切歌、点歌：设备一次只能放一首，插件按队列把那首投过去
        return await queueCmd(cmd);
      } else return { ok: false, message: '投放时不支持这个操作' };
      // 马上再问一次，界面不用等下一轮
      setTimeout(() => { poll(x); }, 300);
      return { ok: true };
    } catch (e) {
      return { ok: false, message: String(e && e.message || e) };
    }
  },
  actions: [
    { id: 'cast', title: '投放到 DLNA 设备' },
    { id: 'stop', title: '停止 DLNA 投放' },
  ],
  settings: [
    { section: 'play', key: 'choose', type: 'action', title: 'DLNA 投放设备', desc: '搜索局域网里的音箱、电视，或者手动填地址', button: '选择', action: 'choose' },
    { section: 'play', key: 'stopAll', type: 'action', title: '停止 DLNA 投放', desc: '让设备停下并收回这台电脑上的投放地址', button: '停止', action: 'stop' },
  ],

  render() { return pageTree(); },

  async onAction(a, p) {
    p = p || {};
    try {
      if (a === 'cast') return await cast(p.track);
      if (a === 'stop') { const c = await stopCast(false); return { toast: c ? '已停止投放' : '现在没有在投放' }; }
      if (a === 'choose') return { open: 'plugin:dlna_cast' };
      if (a === 'scan') { await scan(); return {}; }
      if (a === 'pick') {
        const f = (found || [])[p.i];
        if (!f) return { toast: '设备列表已经变了，请重新搜索' };
        await stopCast(true);
        nk.store.set('device', f);
        return { toast: '投放设备：' + f.name };
      }
      if (a === 'manual') {
        const f = await resolveManual(p.value);
        await stopCast(true);
        nk.store.set('device', f);
        return { toast: '投放设备：' + f.name };
      }
    } catch (e) {
      return { toast: String(e && e.message || e) };
    }
    return {};
  },
});
