// @id listen_together
// @name 一起听
// @name:en Listen Together
// @name:ja 一緒に聴く
// @type feature
// @version 0.4.2
// @api 4
// @minHost 0.8.0
// @requires bus, player.execute, player.snapshot, player.queues, events.on, settings.labs
// @permissions storage, player.control
// @labs true
// @author NEKOPLAY
// @desc 用网易云的「一起听」和朋友同步听歌：自己开房间，或者进朋友的房间
// @desc:en Listen in sync with a friend through NetEase's Listen Together: host a room or join one
// @desc:ja NetEase の「一緒に聴く」で友だちと同期再生：部屋を開く、または参加する
// @details 尝鲜功能：用的是非官方接口，还没有大范围试过，可能不稳定，也可能触发网易云风控，建议先用小号试
// @details 开房间后把邀请链接或二维码发给朋友；你播放、暂停、切歌、拖进度、改列表时对方跟着变，也可以让朋友一起控制
// @details 也能直接私信邀请：挑一个好友，点发送就把邀请发过去，能发成官方那种「加入一起听」卡片，也能发文字加链接（要新版 NEKOPLAY 和新版网易云插件）；私信里收到的邀请点一下就进房
// @details 进朋友的房间：粘贴邀请链接，就跟着对方放；自己按暂停就先不跟，随时可以接着跟
// @details 房间的列表和你自己的分开：随时切回自己的列表单独听，房间照样挂着，切回来接上当前进度
// @details 状态灯：绿的在线，黄的连接中，红的掉线并写明原因；掉线时歌照常放，连上后自动对齐，锁屏和切到别的应用也保持同步（要新版 NEKOPLAY）
// @details 只有网易云的歌能同步；本机放不了的歌（要会员、没有版权）会说明并跳过，不会绕过会员限制
// @details 装好后在「设置 → 尝鲜功能」打开，播放列表顶上就多一个「一起听」
// @details 需要「网易云音乐」1.10.0 或「网易云音乐 Beta」2.3.0 以上并登录（私信邀请要 1.11.0 或 2.4.0）；登录信息只留在那个插件里，这个插件拿不到，也不联网

if (!nk.host.has || !nk.host.has('bus') || !nk.host.has('player.queues')) throw new Error('需要更新 NEKOPLAY：一起听要用插件间消息和单独的播放队列');

const VERSION = '0.4.2';
/** 能转发一起听接口的音源插件；都登录了时用正在放的歌所属的那个 */
const SOURCES = ['netease', 'netease_beta'];
/** 房间列表最多同步多少首：长列表只发当前这首附近的一段 */
const LIST_MAX = 500;
const LIST_BEFORE = 100;
/** 多久做一次（毫秒）：跟听时读房间、房主读朋友的操作、报平安；停了一分钟以上就放慢 */
const PULL_GUEST = 3000, PULL_HOST = 5000, BEAT = 15000, IDLE_X = 3, IDLE_AFTER = 60000;
/** 进度差多少才重新对齐：房主上报、跟听收到新指令时、跟听平时 */
/** 一次请求最多等多久；掉线后最多隔多久再试一次；连着失败几次才算掉线（前面只算连接中） */
const WAIT = 10000, RETRY_MAX = 15000, BAD_AFTER = 2;
const DRIFT_HOST = 2500, DRIFT_CMD = 1500, DRIFT_IDLE = 3000, SEEK_GAP = 8000;

let via = SOURCES[0];   // 现在通过哪个音源插件说话
let room = null;        // 正在的房间
let busy = '';          // 正在做的事（开房、进房），按钮防连点
let note = '';          // 房间结束、出错时留在首页的一句话
let timer = null, ticking = false, again = false;
let log = [];           // 最近的接口返回（去掉昵称和房间号），排查问题时用户可以复制出来
let shown = '';
let trail = [];         // 连上、掉线、前后台、网络变化的经过，和 log 一起复制出去
let leftover = '';      // 房间被关了，但列表还在放：留着这份，等用户自己切回去
let kick = null;        // 正在等的请求：网络一换就不等了

// ---------- 小工具 ----------
const obj = (x) => { if (typeof x === 'string') { try { x = JSON.parse(x); } catch (e) { return null; } } return x && typeof x === 'object' ? x : null; };
const pick = (o, ...keys) => { for (const k of keys) if (o && o[k] !== undefined && o[k] !== null && o[k] !== '') return o[k]; return undefined; };
const num = (x) => { const n = Number(x); return Number.isFinite(n) ? n : 0; };
/** 网易云的歌曲号；别的来源返回空。正式版的歌在本体里没有前缀，Beta 的是「@netease_beta:号」 */
const songKey = (t) => { if (!t || !SOURCES.includes(t.source)) return ''; const id = String(t.id).replace(/^@\w+:/, ''); return /^\d+$/.test(id) ? id : ''; };
/**
 * 房间放在自己的一份播放队列里（宿主 player.queues），和用户的列表分开。读和写都带上 slot：
 * 用户切回自己的列表时，这份停着、按时间往下走，命令只改它，不碰用户在听的；切回来就接着出声
 */
const SLOT = 'room';
const lite = () => nk.player.snapshot({ slot: SLOT, queue: false });
const full = () => nk.player.snapshot({ slot: SLOT });
const run = (cmd) => nk.player.execute(Object.assign({ slot: SLOT }, cmd));
/** 用户现在在听的，不管是哪份 */
const heard = () => nk.player.snapshot({ queue: false });
const BAD_NET = '连不上网易云，请检查网络或 VPN';
/** 报错换成看得懂的话；原文进排查信息 */
function plain(e) {
  const m = String((e && e.message) || e);
  if (e && e.api) return m;
  if (/resolve host|unknown ?host|no address|hostname|getaddrinfo|ENOTFOUND|EAI_|-1003|name or service/i.test(m)) return BAD_NET;
  if (/time[d ]?-? ?out|超时/i.test(m)) return '网易云没有回应，网络可能不稳';
  if (/ssl|tls|certificate|certpath|handshake|trust anchor/i.test(m)) return '和网易云的安全连接失败，请检查 VPN 或代理';
  if (/网络错误|refused|reset|unreachable|abort|closed|broken pipe|unexpected end|failed to connect|-100\d/i.test(m)) return BAD_NET;
  return /[\u4e00-\u9fff]/.test(m) ? m : '和网易云的连接出错了';
}
const jot = (line) => { trail.push(new Date().toISOString().slice(11, 19) + ' ' + String(line).replace(/https?:\/\/\S+/g, '…').slice(0, 200)); trail = trail.slice(-40); };
const title = (t) => (t && t.title ? '「' + t.title + '」' : '这首歌');

/** 记一条接口返回：昵称、头像、链接换掉，房间号和用户号换成代号 */
function remember(op, r) {
  const ids = {};
  const scrub = (v, k, deep) => {
    if (deep > 7) return '…';
    if (/nick|name|avatar|url|sign|img|token|cookie|desc|title/i.test(k)) return v == null ? v : '…';
    if (typeof v === 'string' && /^\s*[{[]/.test(v)) { const j = obj(v); if (j) return { _json: scrub(j, '', deep + 1) }; }
    if (Array.isArray(v)) return v.slice(0, 4).map((x) => scrub(x, k, deep + 1)).concat(v.length > 4 ? ['共 ' + v.length + ' 项'] : []);
    if (v && typeof v === 'object') { const o = {}; Object.keys(v).slice(0, 40).forEach((x) => { o[x] = scrub(v[x], x, deep + 1); }); return o; }
    if (/room.*id/i.test(k)) return '房间号';
    if (/(user|uid|inviter|creator|operator)/i.test(k) && /^\d{4,}$/.test(String(v))) return ids[v] || (ids[v] = room && String(v) === room.me ? '我' : '用户' + (Object.keys(ids).length + 1));
    return v;
  };
  const line = JSON.stringify({ op, code: r ? r.code : null, message: r ? r.message : '没有回应', data: r ? scrub(r.data, '', 0) : null }).slice(0, 1500);
  const last = log.findIndex((x) => x.op === op);
  // 反复轮询的同一个接口只留最近两条，不把别的挤掉
  if (last >= 0 && log.filter((x) => x.op === op).length >= 2) log.splice(last, 1);
  log.push({ op, line, at: new Date().toISOString().slice(11, 19) });
}

/** 问音源插件；最多等 [WAIT]，网络换了就不等了 */
function ask(id, op, data) {
  let t, mine;
  const stop = new Promise((_, no) => {
    t = setTimeout(() => no(new Error('等了 ' + WAIT / 1000 + ' 秒没有回应，超时')), WAIT);
    kick = mine = () => { const e = new Error('网络换了，重新连'); e.kicked = true; no(e); };
  });
  const done = () => { clearTimeout(t); if (kick === mine) kick = null; };
  const p = Promise.race([nk.bus.send(id, op, data || {}), stop]);
  p.then(done, done);
  return p;
}

/** 调网易云插件转发的接口；没拿到结果或接口报错都抛错，e.code 是网易云的返回码 */
async function call(op, data) {
  let r;
  try { r = await ask(via, op, data); } catch (e) { log.push({ op, line: JSON.stringify({ op, error: String(e.message || e) }), at: new Date().toISOString().slice(11, 19) }); log = log.slice(-16); throw e; }
  remember(op, r);
  if (!r) throw new Error('网易云没有回应');
  // 响应头里的时间只精确到秒，补半秒
  if (r.now > 0 && room) room.skew = r.now + 500 - Date.now();
  if (!r.ok) { const e = new Error((r.message || '网易云接口出错') + '（' + r.code + '）'); e.api = r.code; throw e; }
  return r.data || {};
}

/** 装着哪些能转发的音源插件：太旧的没有接收消息的函数，不会出现在这里 */
const peers = () => nk.bus.peers().map((p) => p.id).filter((id) => SOURCES.includes(id));
const NEED = '先安装「网易云音乐」插件，已经装了就更新到最新版';

// ---------- 读接口返回 ----------
// 开源项目里只能确认 data.roomInfo.roomId、data.inRoom、data.roomInfo.roomUsers 和 data.playlist.displayList.result；
// 播放指令 playCommand 的字段是按上报时的字段名推的，没有用真账号核对过，所以几种写法都认，认不出就当没有
function readRoom(d) {
  const r = obj(pick(d, 'roomInfo', 'room')) || d || {};
  const users = pick(r, 'roomUsers', 'users', 'members') || pick(d, 'roomUsers', 'users');
  const inRoom = pick(d, 'inRoom', 'inroom');
  return {
    roomId: String(pick(r, 'roomId', 'id') || ''), creator: String(pick(r, 'creatorId', 'creatorUid', 'ownerId') || ''),
    inRoom: inRoom === undefined ? null : !!inRoom, ltType: pick(r, 'ltType'),
    users: Array.isArray(users) ? users.map(obj).filter(Boolean).map((u) => ({ uid: String(pick(u, 'userId', 'uid', 'id') || ''), name: String(pick(u, 'nickname', 'nickName', 'name') || ''), avatar: String(pick(u, 'avatarUrl', 'avatar') || '') })) : null,
  };
}
function readList(d) {
  const p = obj(pick(d, 'playlist', 'playList', 'playListInfo')) || d || {};
  let l = pick(p, 'displayList', 'list', 'songIds');
  if (l && !Array.isArray(l)) l = pick(obj(l), 'result', 'list', 'songIds', 'ids');
  return (Array.isArray(l) ? l : []).map((x) => String(x && typeof x === 'object' ? pick(x, 'songId', 'id') : x)).filter((x) => /^\d+$/.test(x) && x !== '0');
}
function readCommand(d, now) {
  const p = obj(pick(d, 'playlist', 'playList')) || {};
  const c = obj(pick(d, 'playCommand', 'playCommandInfo', 'command', 'commandInfo')) || obj(pick(p, 'playCommand', 'commandInfo'));
  if (!c) return null;
  const i = obj(pick(c, 'commandInfo', 'playCommand')) || c;
  const get = (...k) => { const v = pick(i, ...k); return v === undefined ? pick(c, ...k) : v; };
  const songId = String(get('targetSongId', 'songId', 'currentSongId') || '');
  if (!/^\d+$/.test(songId) || songId === '0') return null;
  const type = String(get('commandType', 'type') || '').toUpperCase();
  const status = String(get('playStatus', 'status') || '').toUpperCase();
  // 指令发出的时间：serverSeq 看起来就是毫秒时间戳；都不像时间戳时按第一次看到的时间算
  const stamps = ['serverSeq', 'serverTime', 'timestamp', 'time', 'updateTime'].map((k) => num(get(k)));
  const at = stamps.find((t) => t > now - 86400000 && t < now + 60000) || 0;
  const uid = String(get('userId', 'uid', 'operatorId', 'fromUserId') || '');
  const c1 = { songId, playing: status ? status !== 'PAUSE' && status !== 'STOP' : type !== 'PAUSE', progress: Math.max(0, num(get('progress', 'position'))), at, uid };
  c1.key = [songId, type, status, c1.progress, get('serverSeq'), get('clientSeq'), uid].join('|');
  return c1;
}

/** 邀请：官方分享链接、带文案的整段文字、短链接，或者手打「房间号 邀请人号」 */
async function readInvite(text) {
  const raw = String(text || '').trim();
  if (!raw) throw new Error('先粘贴邀请链接');
  const parse = (s) => {
    let t = s;
    for (let i = 0; i < 3 && /%[0-9a-f]{2}/i.test(t); i++) { try { t = decodeURIComponent(t); } catch (e) { break; } }
    const r = /[?&#"']room_?id["']?[=:]\s*["']?([\w-]+)/i.exec(t), u = /[?&#"']inviter_?(?:id|uid)["']?[=:]\s*["']?(\d+)/i.exec(t);
    return r && u ? { roomId: r[1], inviterId: u[1] } : null;
  };
  const hit = parse(raw); if (hit) return hit;
  const pair = /^([\w-]{6,})[\s,，]+(\d{4,})$/.exec(raw); if (pair) return { roomId: pair[1], inviterId: pair[2] };
  const url = (/https?:\/\/(?:[\w-]+\.)*(?:163cn\.tv|music\.163\.com)[^\s"'<>，。）)]*/i.exec(raw) || [])[0];
  if (url) { const to = parse(String(await nk.bus.send(via, 'link', { url }) || '')); if (to) return to; }
  throw new Error('这段文字里没有认出一起听的邀请');
}
const inviteUrl = () => 'https://st.music.163.com/listen-together/share/?songId=' + encodeURIComponent((room.last && room.last.id) || (room.cmd && room.cmd.songId) || '')
  + '&roomId=' + encodeURIComponent(room.roomId) + '&inviterId=' + encodeURIComponent(room.me);

// ---------- 房间开始 / 结束 ----------
const saveRoom = () => nk.store.set('room', room ? { via, role: room.role, roomId: room.roomId, inviterId: room.inviterId, me: room.me, seq: room.seq } : null);
const friendOn = () => nk.store.get('friend') !== false;

function openRoom(role, roomId, inviterId, me, seq) {
  room = {
    role, roomId: String(roomId), inviterId: String(inviterId || ''), me: String(me), seq: seq || 1, users: [], skew: 0,
    last: null,                       // 房主：上次报给网易云的状态 { id, playing, pos, at }
    sent: null, sentRev: -1,          // 房主：上次发的列表
    list: '', cmd: null, key: '',     // 房间里的列表和最近一条播放指令
    want: null, held: '', fail: '',   // 跟听：应该放什么、为什么没在跟、哪首放不了
    noCmd: 0, seekAt: 0, quiet: 0,
    pullAt: 0, beatAt: 0, retryAt: 0, fails: 0, refused: 0, verify: false, warn: '',
    link: 'busy', why: '', okAt: 0, blocked: false,   // 状态灯：busy 连接中 / ok 在线 / bad 掉线，why 是掉线的原因
  };
  note = ''; leftover = ''; saveRoom(); jot('进房 ' + role);
  nk.off('onPlayerChange', onChange); nk.on('onPlayerChange', onChange);
  if (timer == null) timer = setInterval(tick, 1000);
}
/** [keep]：正在听房间时别停，列表留着接着放，等用户自己切回去 */
function closeRoom(why, keep) {
  const s = lite();
  leftover = keep && s.active && (s.playing || s.loading) ? room.role : '';
  room = null; saveRoom(); jot('离开房间 ' + (why || ''));
  note = why ? why + (leftover ? '，这份列表接着放' : '') : '';
  if (leftover) { run({ op: 'openQueue', locked: false }).catch(() => {}); if (LIGHT) run({ op: 'queueStatus' }).catch(() => {}); }
  else { run({ op: 'closeQueue' }).catch(() => {}); nk.off('onPlayerChange', onChange); }   // 正在听房间的话，宿主会换回用户自己的列表
  if (timer != null) { clearInterval(timer); timer = null; }
  repaint();
}
const ended = () => closeRoom('房间已经结束', true);
/** 房间关了以后留着的那份：用户切回自己的列表就收掉 */
function tidy() {
  if (room || !leftover || lite().active) return;
  leftover = ''; note = ''; nk.off('onPlayerChange', onChange); run({ op: 'closeQueue' }).catch(() => {}); repaint();
}
async function goMine() {
  const from = leftover;
  // 房主的那份是照着自己的列表开的：直接关，这首在自己的列表里就接着放
  if (from !== 'host') await run({ op: 'leaveQueue', play: true });
  if (from) { leftover = ''; note = ''; nk.off('onPlayerChange', onChange); await run({ op: 'closeQueue' }); }
  return {};
}
function onChange() { if (!room) return tidy(); again = true; setTimeout(tick, 200); }

async function guard(what, fn) {
  if (busy) return { toast: '正在' + busy + '，稍等一下' };
  busy = what; nk.ui.refresh();
  try { return (await fn()) || {}; } catch (e) { jot(what + '没成功 ' + (e.message || e)); return { toast: what + '没成功：' + plain(e) }; } finally { busy = ''; nk.ui.refresh(); }
}
/** 挑一个登录着的音源插件，返回登录的账号 */
async function whoami(prefer) {
  const all = peers(); if (!all.length) throw new Error(NEED);
  const now = heard().track, first = prefer || (now && now.source);
  for (const id of all.sort((a, b) => (b === first) - (a === first))) {
    const a = await nk.bus.send(id, 'me', {});
    if (a && a.uid) { via = id; return a; }
  }
  throw new Error('先在「网易云音乐」插件里登录');
}

async function create() {
  const me = await whoami();
  if (!songKey(heard().track)) throw new Error('先放一首网易云的歌');
  const cur = readRoom(await call('status'));
  if (cur.inRoom && cur.roomId) {
    if (!(await nk.ui.confirm('你已经在一个房间里', '要结束那个房间，再开一个新的吗？', { ok: '结束并新开' }))) return {};
    await call('end', { roomId: cur.roomId });
  }
  const r = readRoom(await call('create'));
  if (!r.roomId) throw new Error('网易云没有给出房间号');
  openRoom('host', r.roomId, me.uid, me.uid);
  room.ltType = r.ltType;
  room.users = r.users || [];
  await run({ op: 'openQueue', from: 'current' });   // 照着现在的列表开，声音不断
  await tick();
  return { toast: '房间开好了，把邀请发给朋友' };
}
async function join(text) {
  // 从私信里点进来时可能已经在别的房间
  if (room) {
    const to = await readInvite(text);
    if (room && to.inviterId === room.me) return { toast: '这是你自己的邀请，要让朋友来打开' };
    if (room && to.roomId === room.roomId) return { toast: '已经在这个房间里了' };
    if (room && !(await nk.ui.confirm('你已经在一个房间里', room.role === 'host' ? '要结束现在的房间，进朋友的房间吗？' : '要退出现在的房间，换到这个房间吗？', { ok: '换过去' }))) return {};
    if (room) await leave();
  }
  const me = await whoami();
  const inv = await readInvite(text);
  if (inv.inviterId === me.uid) throw new Error('这是你自己的邀请，要让朋友来打开');
  try { await call('accept', inv); } catch (e) {
    // 没登录、风控、网络的错照原话说；别的多半是房间没了
    if (!e.api || [301, -460, -462].includes(e.api) || e.api >= 500) throw e;
    throw new Error('进不去，这个房间可能已经结束了，让朋友重新邀请你。网易云说：' + e.message);
  }
  openRoom('guest', inv.roomId, inv.inviterId, me.uid);
  await run({ op: 'openQueue', locked: true });
  await tick();
  return { toast: '已经进房' };
}
/** 私信邀请：好友名单、确认和发送都在宿主的弹窗里，这里只给出要发的文字；用户挑好人点了发送才会发 */
let inviting = false;
async function invite() {
  if (!room || inviting) return {};
  inviting = true;
  try {
    const now = room;
    // 官方邀请要带房间类型：开房时给过就用那个，重开应用后没有就再问一次，问不到就不带
    if (now.ltType === undefined) { try { const s = readRoom(await call('status')); if (s.roomId === now.roomId) now.ltType = s.ltType; } catch (e) { /* 不影响邀请 */ } }
    if (room !== now) return { toast: '房间已经结束了' };
    const r = await nk.messages.compose({ source: via, title: '私信邀请', text: '来和我一起听歌，点开就能进房：' + inviteUrl(),
      card: Object.assign({ type: 'together', roomId: now.roomId }, now.ltType === undefined ? {} : { ltType: now.ltType }), cardTitle: '加入一起听', cardText: '我的耳机分你一半，和我一起听歌吧~' });
    if (r.ok) return { toast: '邀请已经发给' + (r.name ? ' ' + r.name : '对方') };
    return r.reason === 'cancelled' ? {} : { toast: r.message || '邀请没有发出去' };
  } finally { inviting = false; }
}
async function leave() {
  const r = room; if (!r) return {};
  let told = true;
  try { await call('end', { roomId: r.roomId }); } catch (e) { told = false; }
  if (room === r) closeRoom(told ? '' : '本机已经退出，但没能通知网易云，过一会儿房间会自己结束');
  return { toast: r.role === 'host' ? '房间已结束' : '已退出房间' };
}
/** 重开应用后：上次的房间还在就接着用 */
async function resume() {
  const old = nk.store.get('room'); if (!old) return {};
  const me = await whoami(old.via);
  const s = readRoom(await call('status'));
  if (me.uid !== old.me || s.inRoom === false || (s.roomId && s.roomId !== old.roomId)) { nk.store.set('room', null); return { toast: '上次的房间已经结束了' }; }
  openRoom(old.role, old.roomId, old.inviterId, old.me, old.seq);
  if (s.users) room.users = s.users;
  if (old.role === 'guest') await run({ op: 'openQueue', locked: true }); else await reopen(room);
  await tick();
  return { toast: '已经回到房间' };
}

/** 房主重开应用：列表和进度照房间里现在的接上；读不到就照着本机正在放的列表 */
async function reopen(r) {
  const d = await call('pull', { roomId: r.roomId }), cmd = readCommand(d, Date.now() + r.skew), tracks = await songs(readList(d));
  if (room !== r) return;
  if (!tracks.length) { await run({ op: 'openQueue', from: 'current' }); return; }
  const i = cmd ? tracks.findIndex((t) => songKey(t) === cmd.songId) : -1;
  await run({ op: 'openQueue' });
  await run({ op: 'replace', tracks, index: Math.max(0, i), position: i >= 0 ? Math.round(Math.max(0, targetPos(cmd.at ? cmd : Object.assign(cmd, { playing: false }), tracks[i].duration))) : 0, mode: 'loop_all', play: i >= 0 && cmd.playing });
}

// ---------- 主循环 ----------
/** 每秒一次，播放状态一变也来一次；同时只跑一个，跑的时候又变了就紧接着再跑一次 */
async function tick() {
  if (!room) return;
  if (ticking) { again = true; return; }
  ticking = true;
  try {
    do { again = false; await step(); } while (again && room && Date.now() >= room.retryAt);
  } finally { ticking = false; if (room) repaint(); }
}
async function step() {
  const r = room, now = Date.now();
  if (r && r.fails && r.role === 'guest') offline(r);
  if (!r || now < r.retryAt) return;
  try {
    if (r.verify) {
      // 上次出过错：先问清楚房间还在不在，在的话房主把列表和进度重发一遍
      const s = readRoom(await call('status')); if (room !== r) return;
      if (s.inRoom === false || (s.roomId && s.roomId !== r.roomId) || (r.refused >= 3 && !s.inRoom && !s.roomId)) return ended();
      r.verify = false; r.beatAt = now;
      // 掉线时歌照常往下放，现在放到的可能和对方不一样：不当成用户自己切的，重新对一次
      if (r.role === 'host') { r.last = null; r.sent = null; } else { r.key = ''; r.list = ''; if (!r.held) r.want = null; }
    }
    if (r.role === 'host') await hostPush(r); else guestWatch(r);
    if (room !== r) return;
    if (lite().playing) r.playAt = now;
    const slow = now - (r.playAt || (r.playAt = now)) < IDLE_AFTER ? 1 : IDLE_X;
    if (now - r.pullAt >= (r.role === 'host' ? PULL_HOST : PULL_GUEST) * slow) { r.gap = Math.min(now - (r.pulled || now), 20000); r.pullAt = r.pulled = now; await pull(r); if (room !== r) return; }
    if (now - r.beatAt >= BEAT) { r.beatAt = now; await beat(r); if (room !== r) return; }
    r.fails = r.refused = 0; r.blocked = false; r.okAt = Date.now(); light(r, 'ok');
  } catch (e) {
    if (room !== r) return;
    r.verify = true;
    if (e.kicked) { again = true; return; }
    // 只断连接，不动播放：歌接着放，连上以后再对齐
    r.fails++; if (e.api && e.api !== 301) r.refused++;
    r.retryAt = Date.now() + (e.api === 301 ? RETRY_MAX * 2 : Math.min(RETRY_MAX, 1000 * Math.pow(2, r.fails - 1)));
    light(r, e.api === 301 || r.fails >= BAD_AFTER ? 'bad' : 'busy',
      e.api === 301 ? '网易云登录失效了，重新登录后会自动接上' : r.blocked ? BLOCKED : (e.api ? '网易云报错：' : '') + plain(e), e.message || e);
    nk.log('一起听', String(e.message || e));
  }
}
const BLOCKED = '系统在后台断开了网络，回到应用会自动重连';
function light(r, link, why, raw) {
  if (r.link !== link || (raw && r.why !== why)) jot({ ok: '在线', busy: '连接中', bad: '掉线' }[link] + (raw ? ' ' + raw : ''));
  r.link = link; r.why = why || '';
}
/** 掉线时跟听的一方：歌自己往下放，只记住用户有没有按暂停，免得连上以后又给他放起来 */
function offline(r) {
  const s = lite();
  if (r.away || Date.now() < r.quiet || s.loading || !s.ready || !s.active) return;
  if (!r.held && r.want && r.want.playing && !s.playing) r.held = 'pause';
  else if (r.held === 'pause' && s.playing) r.held = '';
}
/** 网络或前后台变了 */
async function wake(r, e) {
  jot(e.type === 'network' ? '网络 ' + (e.online ? e.kind : e.blocked ? '被系统断开' : '断开') : e.type === 'foreground' ? '回到前台' : '进后台');
  if (e.type === 'background') return;
  if (e.type === 'network' && !e.online) {
    r.blocked = !!e.blocked; r.verify = true; r.fails = Math.max(r.fails, BAD_AFTER); r.retryAt = Date.now() + 5000;
    light(r, 'bad', r.blocked ? BLOCKED : '设备没有连上网络'); return repaint();
  }
  r.pullAt = r.retryAt = 0;
  // 一直好好的就只是马上看一眼；断过或者太久没消息，不等退避，立刻重连
  if (r.link !== 'ok' || Date.now() - r.okAt > WAIT * 2) { r.fails = 0; r.blocked = false; r.verify = true; light(r, 'busy'); if (kick) kick(); repaint(); }
  await tick();
}
async function beat(r) {
  const s = lite(), id = songKey(s.track);
  if (id) await call('heartbeat', { roomId: r.roomId, songId: id, playStatus: s.playing ? 'PLAY' : 'PAUSE', progress: Math.round(s.position) });
  const st = readRoom(await call('status')); if (room !== r) return;
  if (st.inRoom === false || (st.roomId && st.roomId !== r.roomId)) return ended();
  if (st.users) r.users = st.users;
}
async function pull(r) {
  const d = await call('pull', { roomId: r.roomId }); if (room !== r) return;
  const ids = readList(d), cmd = readCommand(d, Date.now() + r.skew);
  if (r.role === 'guest') await follow(r, ids, cmd); else if (friendOn()) await obey(r, cmd);
}

// ---------- 房主 ----------
/** 发给房间的列表：只有网易云的歌；太长时取当前这首前后的一段 */
function windowOf(s) {
  const all = []; let at = 0;
  s.queue.forEach((t, i) => { const id = songKey(t); if (!id) return; if (i <= s.index) at = all.length; all.push(id); });
  if (all.length <= LIST_MAX) return all;
  const from = Math.min(Math.max(0, at - LIST_BEFORE), all.length - LIST_MAX);
  return all.slice(from, from + LIST_MAX);
}
const expected = (x) => (x.playing ? x.pos + (Date.now() - x.at) : x.pos);

/** 本机状态和上次报的一比，差什么报什么：列表 → 换歌 → 播放 / 暂停 → 进度 */
async function hostPush(r) {
  const s = lite(), id = songKey(s.track), last = r.last;
  if (!id) {
    r.warn = s.track ? '正在放的不是网易云的歌，对方听不到' : '';
    if (last && last.playing) await command(r, 'PAUSE', { id: last.id, playing: false, pos: last.pos, at: Date.now() });
    return;
  }
  // 刚切的歌还在缓冲：等它出声再报，对方才对得上；太久没好就不等了
  const fresh = !last || last.id !== id;
  if (s.loading) { r.loadAt = r.loadAt || Date.now(); if (Date.now() - r.loadAt < 4000) return; } else r.loadAt = 0;
  if (s.queueRev !== r.sentRev || !r.sent || !r.sent.has(id)) {
    const all = full(), ids = windowOf(all);
    if (ids.length && (!r.sent || ids.join() !== r.list)) {
      await call('list', { roomId: r.roomId, userId: num(r.me), version: r.seq++, ids }); if (room !== r) return;
      r.list = ids.join(); r.sent = new Set(ids);
    }
    r.sentRev = all.queueRev;
  }
  const now = { id, playing: !!(s.playing || s.loading), pos: Math.round(s.position), at: s.at };
  if (fresh) await command(r, 'GOTO', now);
  else if (last.playing !== now.playing) await command(r, now.playing ? 'PLAY' : 'PAUSE', now);
  else if (Math.abs(expected(now) - expected(last)) > DRIFT_HOST) await command(r, 'seek', now);
  if (room === r && /不是网易云/.test(r.warn)) r.warn = '';
}
async function command(r, type, st) {
  const seq = r.seq++;
  await call('command', { roomId: r.roomId, commandType: type, progress: Math.round(st.pos), playStatus: st.playing ? 'PLAY' : 'PAUSE', formerSongId: r.last && r.last.id !== st.id ? r.last.id : '-1', targetSongId: num(st.id), clientSeq: seq });
  if (room !== r) return;
  r.last = st; saveRoom();
  if (r.role === 'host' && type === 'GOTO') r.fail = '';
}
/** 朋友在他那边操作了：只认写明是别人发的、没处理过的指令，照做之后当成「已经报过」，不再发回去 */
async function obey(r, cmd) {
  // 第一次读到的可能是上一轮留下的旧指令，只记下来
  const first = !r.primed; r.primed = true;
  if (!cmd || cmd.key === r.key) return;
  r.key = cmd.key;
  if (first) return;
  if (!cmd.uid || cmd.uid === r.me || (cmd.at && r.last && cmd.at < r.last.at + r.skew)) return;
  await apply(r, cmd);
  if (room !== r) return;
  const s = lite();
  if (songKey(s.track) === cmd.songId) r.last = { id: cmd.songId, playing: !!s.playing, pos: s.position, at: s.at };
}

// ---------- 跟听 ----------
/** 指令里的歌现在应该放到哪（毫秒） */
function targetPos(cmd, dur) {
  if (!cmd.playing) return cmd.progress;
  const p = cmd.progress + Math.max(0, Date.now() + (room ? room.skew : 0) - cmd.at);
  return dur > 0 && p > dur - 1000 ? -1 : p;   // -1：按时间对方早就放完这首了，说不准放到哪
}
async function songs(ids) {
  const l = ids.length ? (await ask(via, 'songs', { ids })) || [] : [];
  return l.map((t) => Object.assign({}, t, { id: via === SOURCES[0] ? String(t.id) : '@' + via + ':' + t.id, source: via }));
}

/** 把本机带到指令说的状态：放哪首、放还是停、放到哪 */
async function apply(r, cmd) {
  if (!cmd.at) cmd.at = Date.now() + r.skew;
  r.quiet = Date.now() + 60000;   // 这段时间里播放器的变化是自己弄的
  try {
    let s = full();
    if (songKey(s.track) !== cmd.songId || (!s.ready && !s.loading)) {
      let i = s.queue.findIndex((t) => songKey(t) === cmd.songId);
      if (i < 0) {
        const [t] = await songs([cmd.songId]); if (room !== r) return;
        if (!t) return missing(r, cmd, '房间里正在放的歌在网易云找不到了');
        await run({ op: 'add', tracks: [t], after: 'current' });
        s = full(); i = s.queue.findIndex((x) => songKey(x) === cmd.songId);
        if (i < 0) return missing(r, cmd, '没能把' + title(t) + '加进播放列表');
      }
      const t = s.queue[i], pos = Math.max(0, targetPos(cmd, t.duration));
      const res = cmd.playing ? await run({ op: 'playItem', item: s.items[i], position: Math.round(pos), wait: true })
        : await run({ op: 'replace', tracks: s.queue, index: i, position: Math.round(pos), play: false, wait: true });
      if (room !== r) return;
      if (!res.ok && res.reason === 'superseded') return;
      if (!res.ok) return missing(r, cmd, title(t) + '本机放不了（可能要会员或没有版权），等对方换下一首');
      s = lite();
    }
    r.fail = ''; r.want = { id: cmd.songId, playing: cmd.playing };
    const pos = targetPos(cmd, s.duration);
    if (!cmd.playing && (s.playing || s.loading)) await run({ op: 'pause' });
    if (pos >= 0 && Math.abs(lite().position - pos) > DRIFT_CMD) { r.seekAt = Date.now(); await run({ op: 'seek', position: Math.round(targetPos(cmd, s.duration)) }); }
    if (cmd.playing && !s.playing && !s.loading) await run({ op: 'play' });
  } finally { r.quiet = Date.now() + 1200; }
}
/** 放不了：停在那里等下一首，不换别的音源，也不自己往后跳 */
async function missing(r, cmd, why) {
  r.fail = why; r.want = { id: cmd.songId, playing: false };
  if (lite().playing) await run({ op: 'pause' });
}

/** 列表变了就换掉后面的歌，正在放的不打断；第一次进房整个换掉 */
async function setList(r, ids, cmd) {
  const tracks = await songs(ids); if (room !== r) return;
  if (!tracks.length) { r.warn = '房间里的歌一首都没查到'; return; }
  r.lost = ids.length - tracks.length;
  const s = lite(), cur = songKey(s.track);
  r.quiet = Date.now() + 60000;
  try {
    const at = tracks.findIndex((t) => songKey(t) === cur);
    if (!r.joined || (at < 0 && !cmd)) {
      const i = cmd ? tracks.findIndex((t) => songKey(t) === cmd.songId) : 0;
      const go = !!cmd && i >= 0 && cmd.playing;
      const pos = go || (cmd && i >= 0) ? Math.max(0, targetPos(cmd, tracks[i].duration)) : 0;
      const res = await run({ op: 'replace', tracks, index: Math.max(0, i), position: Math.round(pos), mode: 'loop_all', play: go, wait: true });
      if (room !== r) return;
      r.joined = true;
      r.want = { id: songKey(tracks[Math.max(0, i)]), playing: go };
      if (cmd && i >= 0 && !res.ok && res.reason !== 'superseded') { await missing(r, cmd, title(tracks[i]) + '本机放不了（可能要会员或没有版权），等对方换下一首'); r.key = cmd.key; }
    } else {
      const rest = at < 0 ? tracks : tracks.slice(at + 1).concat(tracks.slice(0, at));
      await run({ op: 'clearUpcoming' });
      if (rest.length) await run({ op: 'add', tracks: rest, after: 'current' });
    }
  } finally { r.quiet = Date.now() + 1200; }
}

async function follow(r, ids, cmd) {
  // 指令没带时间：当作在上次读和这次读的正中间发出的
  if (cmd && !cmd.at) cmd.at = r.cmd && r.cmd.key === cmd.key ? r.cmd.at : Date.now() + r.skew - (r.cmd ? r.gap / 2 : 0);
  if (cmd) { r.cmd = cmd; r.noCmd = 0; } else r.noCmd++;
  if (r.held) return;
  const list = ids.join();
  if (list && list !== r.list) { await setList(r, ids, cmd); if (room !== r) return; r.list = list; }
  if (!cmd) { r.warn = r.noCmd >= 3 ? '读不到对方放到哪，现在只同步了列表' : ''; return; }
  r.warn = '';
  if (cmd.key !== r.key) { r.key = cmd.key; if (cmd.uid !== r.me) await apply(r, cmd); return; }
  // 没有新指令：同一首歌、都在放时，差得多才拉回来，太频繁会卡
  const s = lite(), pos = targetPos(cmd, s.duration);
  if (r.fail || !cmd.playing || !s.playing || pos < 0 || songKey(s.track) !== cmd.songId || Date.now() - r.seekAt < SEEK_GAP) return;
  if (Math.abs(s.position - pos) > DRIFT_IDLE) { r.seekAt = Date.now(); r.quiet = Date.now() + 1200; await run({ op: 'seek', position: Math.round(pos) }); }
}
/** 看看用户自己有没有动过播放器：动了就先不跟，免得和他抢 */
function guestWatch(r) {
  const s = lite(), id = songKey(s.track);
  // 用户在听自己的列表：房间这份照样跟着对方，切走、切回来时都按最新的指令重新对一次
  if (!s.active !== !!r.away) { r.away = !s.active; rejoin(r); return; }
  if (r.away || Date.now() < r.quiet || !r.want) return;
  if (s.loading) return;
  if (r.held) {
    // 自己按暂停之后又按了播放：接着跟
    if (r.held === 'pause' && s.playing && id === r.want.id) rejoin(r);
    return;
  }
  if (id !== r.want.id) {
    // 上一首自然放完进了列表里的下一首：对方的换歌指令马上就到，先放着
    const l = r.list.split(','), i = l.indexOf(r.want.id);
    if (r.want.playing && i >= 0 && id === l[(i + 1) % l.length] && s.position < 15000 && r.nearEnd) { r.want = { id, playing: true }; return; }
    r.held = 'other'; return;
  }
  r.nearEnd = s.duration > 0 && s.duration - s.position < 8000;
  if (s.playing === r.want.playing) return;
  if (!s.playing && !s.ready) { r.fail = title(s.track) + '本机放不了（可能要会员或没有版权），等对方换下一首'; r.want.playing = false; return; }
  r.held = s.playing ? 'other' : 'pause';
}
function rejoin(r) { r.held = ''; r.want = null; r.key = ''; r.fail = ''; r.pullAt = 0; if (r.role === 'guest' && r.list && !r.list.split(',').includes(songKey(lite().track))) r.list = ''; again = true; }

// ---------- 播放列表里的那一块 ----------
function view() {
  if (!room) return { state: 'idle', note, busy, leftover, old: !!nk.store.get('room') };
  const r = room, away = !lite().active;
  const state = r.role === 'host' ? '房间开着' : away ? '房间挂着' : r.held ? '暂时没在跟' : r.fail ? '等下一首' : '正在跟着听';
  return { state, link: r.link, why: r.why, role: r.role, users: r.users, warn: r.warn, fail: r.fail, held: r.held, lost: r.lost || 0, away, busy };
}
/** 内容真的变了才重画，不跟着每秒的检查闪 */
function repaint() { signal(); const v = JSON.stringify(view()); if (v !== shown) { shown = v; nk.ui.refresh(); } }

/** 状态灯：绿在线、黄连接中、红掉线，旁边都带字 */
const LINKS = { ok: '在线', busy: '连接中', bad: '掉线' };
const LIGHT = nk.host.has('player.queues@2');
/** 标签上也亮一个，在听自己的列表时也看得到；live 让宿主在后台时别断网 */
function signal() {
  const r = room; if (!r || !LIGHT || r.told === r.link) return;
  const link = r.link; r.told = link;
  run({ op: 'queueStatus', tone: link, text: LINKS[link], live: true }).then((x) => { if (!x.ok) r.told = ''; }, () => { r.told = ''; });
}
const lamp = (tone, t) => (nk.host.has('nodes.status') ? { type: 'status', tone, text: t } : text('● ' + t, { size: 13, weight: 700, tone: tone === 'bad' ? 'bad' : tone === 'ok' ? 'primary' : 'sub' }));

const text = (t, o) => Object.assign({ type: 'text', text: t, size: 14 }, o);
const button = (t, action, primary) => ({ type: 'button', text: t, action, primary: !!primary });

const row = (...children) => ({ type: 'row', gap: 8, children });

function page() {
  const v = view(), kids = [];
  if (v.state !== 'idle') kids.push({ type: 'row', wrap: false, gap: 12, children: [text(v.state, { size: 20, weight: 800 }), lamp(v.link, LINKS[v.link])] });
  if (v.busy) kids.push(room ? text('正在' + v.busy + '…', { tone: 'sub' }) : lamp('busy', '正在' + v.busy + '…'));
  if (!room) {
    if (v.note) kids.push(text(v.note, { tone: 'primary' }));
    if (v.leftover) kids.push(row(button('听自己的列表', 'mine')));
    if (!peers().length) return kids.concat(text(NEED, { tone: 'bad' }), button('插件中心', 'plugins'));
    if (v.old) kids.push(row(button('回到上次的房间', 'resume', true), button('不用了', 'forget')));
    kids.push(row(button('开房间', 'create', !v.old)), { type: 'input', label: '进朋友的房间', hint: '粘贴邀请链接', submit: '进房', action: 'join' });
    if (log.length) kids.push(button('复制排查信息', 'diag'));
    return kids;
  }
  if (v.link === 'bad') kids.push(text(v.why, { tone: 'bad' }), text('歌照常放，连上后自动对齐', { tone: 'sub' }));
  const others = v.users.filter((u) => u.uid !== room.me).map((u) => u.name || '听众');
  kids.push(text(others.length ? '和 ' + others.join('、') + ' 一起听' : '等朋友进来', { tone: 'sub' }));
  if (v.away) kids.push(text('你在听自己的列表，房间里继续放', { tone: 'sub' }));
  if (v.warn) kids.push(text(v.warn, { tone: 'bad' }));
  if (v.fail) kids.push(text(v.fail, { tone: 'bad' }));
  if (v.held) kids.push(text(v.held === 'pause' ? '你按了暂停' : '你在放别的', { tone: 'sub' }));
  if (v.lost) kids.push(text('有 ' + v.lost + ' 首查不到，已经跳过', { tone: 'sub' }));
  const host = room.role === 'host';
  if (host) kids.push(row(...(nk.host.has('messages.compose') ? [button('私信邀请', 'invite', true)] : []), button('复制邀请链接', 'copy', !nk.host.has('messages.compose')), button('二维码', 'qr')));
  if (v.held) kids.push(row(button('接着跟', 'follow', true)));
  kids.push(row(...(v.away ? [] : [button('听自己的列表', 'mine')]), button(host ? '结束房间' : '退出房间', 'leave'), button('复制排查信息', 'diag')));
  if (host) kids.push({ type: 'switch', label: '朋友也能控制', value: friendOn(), action: 'friend' });
  return kids;
}

nk.registerFeature({
  // 设置 → 尝鲜功能里的开关（宿主 settings.labs）；打开后播放列表顶上才有「一起听」，关掉时顺便退出房间
  settings: [{ section: 'labs', key: 'together', type: 'switch', title: '一起听', default: false, action: 'enable' }],
  queues: [{ id: SLOT, title: '一起听', visibleWhen: '$store.together' }],
  // 音源插件在私信里认出邀请时，宿主点了就调 onAction('join', { value: 链接 })
  opens: [{ id: 'join', visibleWhen: '$store.together' }],

  render() { shown = JSON.stringify(view()); return { type: 'column', gap: 12, children: page() }; },

  async onAction(a, p) {
    switch (a) {
      case 'enable': return p && p.value === false && room ? guard('退出', leave) : { refresh: false };
      case 'plugins': return { open: 'plugins', refresh: false };
      case 'create': return guard('开房', create);
      case 'join': return guard('进房', () => join(p && p.value));
      case 'resume': return guard('回到房间', resume);
      case 'forget': nk.store.set('room', null); return {};
      case 'leave': return guard(room && room.role === 'host' ? '结束房间' : '退出', leave);
      case 'invite': return invite().catch((e) => ({ toast: '邀请没有发出去：' + (e.message || e) }));
      case 'copy': if (room) nk.ui.copy(inviteUrl()); return { refresh: false };
      case 'qr': if (room) nk.ui.qr.show(inviteUrl(), { title: '让朋友扫码进房' }).catch((e) => nk.log(String(e.message || e))); return { refresh: false };
      case 'friend': nk.store.set('friend', !!(p && p.value)); return { refresh: false };
      case 'mine': return room || leftover ? goMine() : {};
      case 'follow': if (room) { rejoin(room); await tick(); } return {};
      case 'diag':
        nk.ui.copy(['一起听 ' + VERSION + ' · NEKOPLAY ' + nk.host.version + ' · ' + nk.host.platform, '状态 ' + JSON.stringify(Object.assign(view(), { users: room ? room.users.length : 0 }))].concat('经过（UTC）', trail, '接口', log.map((x) => x.at + ' ' + x.line)).join('\n'));
        return { refresh: false };
      default: return {};
    }
  },

  async onLifecycle(e) {
    if (!room) return;
    if (e.type === 'disable' || e.type === 'uninstall') { const r = room; closeRoom(''); await nk.bus.send(via, 'end', { roomId: r.roomId }); return; }
    if (['network', 'foreground', 'background'].includes(e.type)) await wake(room, e);
  },
});
