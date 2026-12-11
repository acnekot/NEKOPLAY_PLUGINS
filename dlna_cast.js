// @id dlna_cast
// @name DLNA 投放
// @name:en DLNA Cast
// @name:ja DLNA キャスト
// @type feature
// @version 1.2.0
// @api 4
// @minHost 0.7.1
// @permissions storage, lan, lan.serve
// @author NEKOPLAY
// @desc 把歌投到局域网里的 DLNA 音箱、电视播放
// @desc:en Play songs on DLNA speakers and TVs on your network
// @desc:ja 曲を LAN 内の DLNA スピーカーやテレビで再生
// @details 曲目菜单（列表里长按、播放页「更多」）多出「投放到 DLNA 设备」和「停止 DLNA 投放」，本地歌和已下载的歌都能投；新版电脑版 NEKOPLAY 还能投没下载的在线歌（由电脑代取音频，设备不用装音源也不用登录）
// @details 「设置 → 播放」里点「选择设备」：搜索局域网里的 DLNA 播放设备，或者手动填设备说明地址（如 http://192.168.1.8:8200/description.xml）或 IP:端口
// @details 新版 NEKOPLAY 的「播放设备」面板里也会列出搜到的 DLNA 设备：点一台就选它当投放设备，点正在投放的那台就停止投放
// @details 投放后由设备从这台电脑拉取歌曲播放，支持拖进度；停止投放后地址立即收回
// @details 需要桌面版 NEKOPLAY（Windows / macOS / Linux）；第一次投放时 Windows 可能弹防火墙询问，允许「专用网络」即可
// @details 例：NEKOPLAY → MiAir Next → 小米 AI 音箱；其他兼容 DLNA MediaRenderer 的设备同理

if (!nk.host.has || !nk.host.has('actions.track')) throw new Error('需要更新 NEKOPLAY：这个插件用到插件接口 v3');
const CAN_CAST = nk.host.has('lan.serve');
const CAN_ONLINE = nk.host.has('lan.serveOnline');
const RENDERER = 'urn:schemas-upnp-org:device:MediaRenderer:1';
const AVT = 'urn:schemas-upnp-org:service:AVTransport:';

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

/** 读设备说明：名字和 AVTransport 的控制地址；不是播放设备时抛错 */
async function describe(location) {
  const r = await nk.http({ url: location, timeout: 5 });
  if (r.status !== 200) throw new Error('读不到设备说明（HTTP ' + r.status + '）');
  const xml = r.body || '';
  const base = tag(xml, 'URLBase') || location;
  const services = xml.match(/<(?:[\w-]+:)?service>[\s\S]*?<\/(?:[\w-]+:)?service>/gi) || [];
  const svc = services.find((s) => tag(s, 'serviceType').indexOf(AVT) === 0);
  if (!svc) throw new Error('这个设备不能接收投放（没有 AVTransport 服务）');
  return { location, name: tag(xml, 'friendlyName') || hostOf(location), model: tag(xml, 'modelName'),
    control: absolute(base, tag(svc, 'controlURL')), service: tag(svc, 'serviceType') };
}

/** 发一个 AVTransport 动作；设备回错误时抛出它给的说明 */
async function soap(dev, action, args) {
  const body = '<?xml version="1.0" encoding="utf-8"?>'
    + '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>'
    + '<u:' + action + ' xmlns:u="' + dev.service + '"><InstanceID>0</InstanceID>'
    + Object.keys(args || {}).map((k) => '<' + k + '>' + esc(args[k]) + '</' + k + '>').join('')
    + '</u:' + action + '></s:Body></s:Envelope>';
  const r = await nk.http({ url: dev.control, method: 'POST', body, timeout: 8,
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPACTION: '"' + dev.service + '#' + action + '"' } });
  if (r.status !== 200) {
    const why = tag(r.body || '', 'errorDescription') || tag(r.body || '', 'faultstring');
    throw new Error(action + ' 失败（HTTP ' + r.status + (why ? '：' + why : '') + '）');
  }
  return r.body || '';
}

/** 设备显示用的元数据（DIDL-Lite） */
function didl(s) {
  const info = 'http-get:*:' + s.mime + ':DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';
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
  nk.store.set('casting', null);
  nk.lan.stop();
  if (c && d) { try { await soap(d, 'Stop', {}); } catch (e) { if (!quiet) throw e; } }
  return c;
}

async function cast(track) {
  if (!CAN_CAST) return { toast: '这个版本的 NEKOPLAY 不支持投放（需要桌面版 0.7.1 或更新）' };
  const d = device();
  if (!d) return { toast: '先选一个投放设备', open: 'plugin:dlna_cast' };
  if (!track || !track.id) return { toast: '这首歌不能投放' };
  nk.lan.stop();
  const s = nk.lan.serve(track, { peer: hostOf(d.control) });
  try { await soap(d, 'Stop', {}); } catch (e) { /* 设备空闲时有的会报错，不影响 */ }
  try {
    await soap(d, 'SetAVTransportURI', { CurrentURI: s.url, CurrentURIMetaData: didl(s) });
    await soap(d, 'Play', { Speed: '1' });
  } catch (e) {
    nk.lan.stop(s.url);
    throw e;
  }
  nk.store.set('casting', { id: s.id, title: s.title, artist: s.artist, url: s.url, at: Date.now() });
  return { toast: '已投放到「' + d.name + '」：' + s.title };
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
