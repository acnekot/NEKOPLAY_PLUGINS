// @id listen_together
// @name 一起听
// @name:en Listen Together
// @name:ja 一緒に聴く
// @type feature
// @version 0.8.2
// @api 4
// @minHost 0.8.0
// @requires bus, player.execute, player.snapshot@2, player.queues@4, player.matchTrack, events.on, settings.labs, net.session, messages.compose, nodes.page, nodes.queue, nodes.bubble, ui.float
// @permissions storage, player.control, network
// @labs true
// @author NEKOPLAY
// @desc 和朋友同步听歌：用网易云的「一起听」，或者自建房间、每人用自己的音源
// @desc:en Listen in sync with friends: through NetEase's Listen Together, or a self-hosted room where everyone uses their own sources
// @desc:ja 友だちと同期再生：NetEase の「一緒に聴く」、または自前の部屋で各自の音源を使用
// @details 尝鲜功能。网易云房间用的是非官方接口，还没有大范围试过，可能不稳定，也可能触发网易云风控，建议先用小号试
// @details 开房间后把邀请链接或二维码发给朋友；网易云房间里双方同级，都可以播放、暂停、切歌、拖进度和改列表
// @details 也能直接私信邀请：挑一个好友，点发送就把邀请发过去，能发成官方那种「加入一起听」卡片，也能发文字加链接；私信里收到的邀请点一下就进房
// @details 进朋友的房间：粘贴邀请链接就能同步听歌，双方都可以直接控制播放、暂停、进度和列表
// @details 离开房间页以后有个悬浮窗，写着状态、几个人、在放什么；能拖、能收起，点了回房间。只浮在 NEKOPLAY 里，不是系统悬浮窗
// @details 房间的列表和你自己的分开：随时切回自己的列表单独听，房间照样挂着，切回来接上当前进度
// @details 状态灯：绿的在线，黄的连接中，红的掉线并写明原因；掉线时歌照常放，连上后自动对齐，锁屏和切到别的应用也保持同步
// @details 网易云房间只有网易云的歌能同步；本机放不了的歌（要会员、没有版权）会说明并跳过，不会绕过会员限制
// @details 自建房间：不用网易云账号，列表和进度放在自己部署的中转服务上，每人用自己装的音源放同一首歌；找不到同一版的就不出声、等下一首，不拿伴奏或 Live 顶替。默认谁都能控制，房主可以改成只有管理员能控制、其他人投票；能在房间里聊天。要先填中转服务的地址（部署方法见插件仓库的 relay 目录），朋友只要邀请链接
// @details 自建房间发出去的只有歌名、歌手、专辑、时长、封面和音源里的编号，不含登录信息、播放地址和本机文件路径
// @details 装好后在「设置 → 尝鲜功能」打开，曲库（电脑在侧栏）里就多一个「一起听」，进去分「自建房间」和「网易云房间」两栏，互不影响
// @details 网易云房间需要「网易云音乐」1.10.0 或「网易云音乐 Beta」2.3.0 以上并登录（私信邀请要 1.11.0 或 2.4.0）；登录信息只留在那个插件里，这个插件拿不到。联网权限只用来连你填的（或邀请里的）中转服务

if (!nk.host.has || !['bus', 'player.queues@4', 'player.matchTrack', 'nodes.page', 'ui.float'].every((f) => nk.host.has(f))) throw new Error('需要更新 NEKOPLAY 才能用这一版一起听');

// 两种房间各写一段，互不引用：「网易云房间」只管 room，「自建房间」只管 self。
// 同时只会在一个房间里，共用一份播放队列；换房间、离开、画界面这些两边都要经过的放在「两种房间共用」和「界面」两段。

const VERSION = '0.8.2';
/** 能转发一起听接口的音源插件；都登录了时用正在放的歌所属的那个 */
const SOURCES = ['netease', 'netease_beta'];
/** 房间列表最多同步多少首：自建中转服务上限 500，网易云房间放宽到 2000 */
const LIST_MAX = 500;
const LIST_BEFORE = 100;
const LIST_MAX_NCM = 2000;
const LIST_BEFORE_NCM = 200;
/** 多久做一次（毫秒）：双方同级，拉房间状态、报平安；停了一分钟以上就放慢 */
const PULL = 3000, BEAT = 15000, IDLE_X = 3, IDLE_AFTER = 60000;
/** 一次请求最多等多久；掉线后最多隔多久再试一次；连着失败几次才算掉线（前面只算连接中） */
const WAIT = 10000, RETRY_MAX = 15000, BAD_AFTER = 2;
/** 进度差多少才重新对齐：本机上报（播放中 / 暂停时）、收到新指令时、平时跟听 */
const DRIFT_PUSH = 2500, DRIFT_PUSH_PAUSED = 500, DRIFT_CMD = 1500, DRIFT_IDLE = 3000, SEEK_GAP = 8000;

let via = SOURCES[0];   // 现在通过哪个音源插件说话
let room = null;        // 正在的网易云房间
let busy = '';          // 正在做的事（开房、进房），按钮防连点
const notes = { ncm: '', self: '' };   // 房间结束、出错时留在各自那一栏的一句话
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
  + '&roomId=' + encodeURIComponent(room.roomId) + '&inviterId=' + encodeURIComponent(room.inviterId || room.me);

// ==================== 网易云房间（双方同级，都能控制播放、暂停、进度和列表） ====================
// ---------- 开始 / 结束 ----------
const saveRoom = () => nk.store.set('room', room ? { via, roomId: room.roomId, inviterId: room.inviterId, me: room.me, seq: room.seq, seeded: !!room.seeded } : null);

function openRoom(roomId, inviterId, me, seq, seeded) {
  room = {
    roomId: String(roomId), inviterId: String(inviterId || me), me: String(me), seq: seq || 1, seeded: !!seeded, users: [], skew: 0,
    joined: !!seeded,                 // 开房直接从本机列表起；进房先拉一次房间现状再允许上报，不拿空列表覆盖房间
    last: null,                       // 最近一次与房间对齐/上报的播放状态 { id, playing, pos, at }
    sent: null, sentRev: -1,          // 最近一次同步到/来自房间的列表
    list: '', cmd: null, key: '',     // 房间列表和最近一条播放指令
    cmdAt: 0, resync: false,          // 自己发指令的服务器时间；需要重对齐时强制应用最新指令
    held: '', fail: '', failId: '',   // 掉线暂停/系统打断；本机放不了的歌
    noCmd: 0, seekAt: 0, quiet: 0, away: false, loadAt: 0, offlineAct: false,
    pullAt: 0, beatAt: 0, retryAt: 0, fails: 0, refused: 0, verify: false, warn: '',
    link: 'busy', why: '', okAt: 0, blocked: false,   // 状态灯：busy 连接中 / ok 在线 / bad 掉线，why 是掉线的原因
  };
  notes.ncm = ''; leftover = ''; saveRoom(); jot('进房');
  nk.off('onPlayerChange', onChange); nk.on('onPlayerChange', onChange);
  beatOn();
}
/** [keep]：正在听房间时别停，列表留着接着放，等用户自己切回去 */
function closeRoom(why, keep) {
  const s = lite();
  leftover = keep && s.active && (s.playing || s.loading) ? (room.seeded ? 'seeded' : 'ncm') : '';
  room = null; saveRoom(); jot('离开房间 ' + (why || ''));
  notes.ncm = why ? why + (leftover ? '，这份列表接着放' : '') : '';
  if (leftover) { run({ op: 'openQueue', apart: true }).catch(() => {}); run({ op: 'queueStatus' }).catch(() => {}); }
  else { run({ op: 'closeQueue' }).catch(() => {}); nk.off('onPlayerChange', onChange); }   // 正在听房间的话，宿主会换回用户自己的列表
  beatOff();
  repaint();
}
const ended = () => closeRoom('房间已经结束', true);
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
  if (!(await askLeave('开一个新的'))) return {};
  await leaveAny();
  const cur = readRoom(await call('status'));
  if (cur.inRoom && cur.roomId) {
    if (!(await nk.ui.confirm('你已经在一个房间里', '要退出那个房间，再开一个新的吗？', { ok: '退出并新开' }))) return {};
    await call('end', { roomId: cur.roomId });
  }
  const r = readRoom(await call('create'));
  if (!r.roomId) throw new Error('网易云没有给出房间号');
  openRoom(r.roomId, me.uid, me.uid, 1, true);
  room.ltType = r.ltType;
  room.users = r.users || [];
  await run({ op: 'openQueue', from: 'current', apart: true });   // 照着现在的列表开，声音不断；别处点列表不破坏房间队列
  await tick();
  return { toast: '房间开好了，把邀请发给朋友', open: ROOM };
}
/** 粘贴的是网易云的邀请 */
async function joinNcm(text) {
  const me = await whoami(room ? via : ''), inv = await readInvite(text);
  if (inv.inviterId === me.uid) throw new Error('这是你自己的邀请，要让朋友来打开');
  if (room && inv.roomId === room.roomId) return { toast: '已经在这个房间里了' };
  if (!(await askLeave('换到这个房间'))) return {};
  await leaveAny();
  let joinedRoom = null;
  try { joinedRoom = readRoom(await call('accept', inv)); } catch (e) {
    // 没登录、风控、网络的错照原话说；别的多半是房间没了
    if (!e.api || [301, -460, -462].includes(e.api) || e.api >= 500) throw e;
    throw new Error('进不去，这个房间可能已经结束了，让朋友重新邀请你。网易云说：' + e.message);
  }
  openRoom(inv.roomId, inv.inviterId, me.uid, 1, false);
  if (joinedRoom && joinedRoom.users) room.users = joinedRoom.users;
  if (joinedRoom && joinedRoom.ltType !== undefined) room.ltType = joinedRoom.ltType;
  await run({ op: 'openQueue', apart: true });   // 双方同级：队列不锁定，双方都可以增删排序、切歌、拖进度、暂停
  await tick();
  return { toast: '已经进房', open: ROOM };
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
  return { toast: '已退出房间' };
}
/** 重开应用后：上次的房间还在就接着用 */
async function resume() {
  const old = nk.store.get('room'); if (!old) return {};
  const me = await whoami(old.via);
  const s = readRoom(await call('status'));
  if (me.uid !== old.me || s.inRoom === false || (s.roomId && s.roomId !== old.roomId)) { nk.store.set('room', null); return { toast: '上次的房间已经结束了' }; }
  const seeded = old.seeded !== undefined ? !!old.seeded : old.role === 'host';
  openRoom(old.roomId, old.inviterId || s.creator || old.me, old.me, old.seq, false);
  room.seeded = seeded;
  if (s.users) room.users = s.users;
  if (s.ltType !== undefined) room.ltType = s.ltType;
  await run({ op: 'openQueue', apart: true });
  await tick();
  // 如果房间里还没有列表且本机正在放网易云的歌，照着当前列表补上
  if (room && !room.joined && songKey(heard().track)) {
    room.joined = true;
    await run({ op: 'openQueue', from: 'current', apart: true });
    await tick();
  }
  return { toast: '已经回到房间', open: ROOM };
}

// ---------- 主循环（双方同级，统一收发逻辑） ----------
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
  if (r && r.fails) offline(r);
  if (!r || now < r.retryAt) return;
  try {
    if (r.verify) {
      // 上次出过错：先问清楚房间还在不在；掉线期间有主动操作过就上报，否则重拉一次对齐
      const s = readRoom(await call('status')); if (room !== r) return;
      if (s.inRoom === false || (s.roomId && s.roomId !== r.roomId) || (r.refused >= 3 && !s.inRoom && !s.roomId)) return ended();
      if (s.users) r.users = s.users;
      r.verify = false; r.beatAt = now;
      if (r.offlineAct) { r.offlineAct = false; r.sent = null; }
      else { r.key = ''; r.list = ''; r.pullAt = 0; }
    }
    if (!r.joined) {
      // 刚进房：先拉取房间现状（列表与当前进度），就绪后再参与上报
      r.gap = 0; r.pullAt = r.pulled = now;
      await pull(r); if (room !== r) return;
    } else {
      await peerPush(r); if (room !== r) return;
      if (lite().playing) r.playAt = now;
      const slow = now - (r.playAt || (r.playAt = now)) < IDLE_AFTER ? 1 : IDLE_X;
      if (now - r.pullAt >= PULL * slow) {
        r.gap = Math.min(now - (r.pulled || now), 20000);
        r.pullAt = r.pulled = now;
        await pull(r); if (room !== r) return;
      }
    }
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
/** 掉线期间观察本机：记住暂停（免得连上后突然出声），以及用户有没有主动换歌/改列表 */
function offline(r) {
  const s = lite();
  if (r.away || Date.now() < r.quiet || s.loading || !s.active) return;
  if (s.queueRev !== r.sentRev) r.offlineAct = true;
  const id = songKey(s.track);
  if (id && r.last && id !== r.last.id) {
    const l = r.list ? r.list.split(',') : [], i = l.indexOf(r.last.id);
    // 顺序自然播完进入下一首不算主动切歌，避免和对方掉线后的主动切歌冲突
    if (r.last.playing && i >= 0 && id === l[(i + 1) % l.length] && s.position < 15000) {
      r.last = { id, playing: !!s.playing, pos: Math.round(s.position), at: s.at };
    } else {
      r.offlineAct = true;
    }
  }
  if (!s.ready) return;
  if (!r.held && r.last && r.last.playing && !s.playing && !s.want) r.held = 'pause';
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

// ---------- 上报（双方同级：列表、换歌、播放/暂停、进度都上报） ----------
/** 发给房间的列表：只有网易云的歌；太长时取当前这首前后的一段 */
function windowOf(s) {
  const all = []; let at = 0;
  s.queue.forEach((t, i) => { const id = songKey(t); if (!id) return; if (i <= s.index) at = all.length; all.push(id); });
  if (all.length <= LIST_MAX_NCM) return all;
  const from = Math.min(Math.max(0, at - LIST_BEFORE_NCM), all.length - LIST_MAX_NCM);
  return all.slice(from, from + LIST_MAX_NCM);
}
const expected = (x) => (x.playing ? x.pos + (Date.now() - x.at) : x.pos);

/** 把当前播放器快照记成「已与房间同步」，避免把刚应用的远端状态再发回去 */
function syncLast(r, id, playing) {
  const s = lite();
  if (songKey(s.track) === id) r.last = { id, playing: playing !== undefined ? !!playing : !!s.playing, pos: Math.round(s.position), at: s.at };
}

/** 本机状态和上次同步的一比，差什么报什么：切走/切回 → 列表 → 换歌 → 播放/暂停 → 进度 */
async function peerPush(r) {
  const s = lite();
  // 切去听自己的列表 / 切回房间：不在房间时不干预对方，切回来立刻按房间最新进度对齐
  if (!s.active !== r.away) {
    r.away = !s.active;
    if (!r.away) { r.quiet = Date.now() + 600; r.resync = true; r.key = ''; r.pullAt = 0; again = true; }
    return;
  }
  if (r.away || Date.now() < r.quiet) return;
  const id = songKey(s.track), last = r.last;
  // 掉线暂停 / 来电打断期间：用户再按播放就立刻恢复同步
  if (r.held) {
    if (s.playing && s.want) { rejoin(r); return; }
    if (id && last && id !== last.id) r.held = '';   // 主动换歌了，恢复上报
    else return;
  }
  if (!id) {
    r.warn = s.track ? '正在放的不是网易云的歌，对方听不到' : '';
    if (last && last.playing) await command(r, 'PAUSE', { id: last.id, playing: false, pos: last.pos, at: Date.now() });
    return;
  }
  // 刚切的歌还在缓冲：等它出声再报，对方才对得上；太久没好就不等了
  if (s.loading) { r.loadAt = r.loadAt || Date.now(); if (Date.now() - r.loadAt < 4000) return; } else r.loadAt = 0;
  // 本机这首歌放不了（VIP / 无版权）时停在本地等下一首，不向对方发 PAUSE
  if (!s.playing && !s.ready && s.want) {
    if (!r.fail || r.failId !== id) {
      r.fail = title(s.track) + '本机放不了（可能要会员或没有版权），等对方换下一首';
      r.failId = id;
    }
    return;
  }
  // 来电、拔耳机等系统打断（s.want 仍是 true，但播放器停了）：只停自己，不暂停对方
  if (!s.playing && s.ready && s.want && last && last.playing && last.id === id) {
    r.held = 'system';
    return;
  }
  // 这首歌之前标记了本机放不了：如果还是这首且没放出来，允许改列表但不发 PAUSE
  const blockedHere = r.fail && r.failId === id && !s.playing;
  // 1. 列表有变化就同步给房间（加歌、删歌、调整顺序、替换列表）
  if (s.queueRev !== r.sentRev || !r.sent || (!blockedHere && !r.sent.has(id))) {
    const all = full(), ids = windowOf(all);
    if (ids.length && (!r.sent || ids.join() !== r.list)) {
      await call('list', { roomId: r.roomId, userId: num(r.me), version: r.seq++, ids }); if (room !== r) return;
      r.list = ids.join(); r.sent = new Set(ids);
    }
    r.sentRev = all.queueRev;
  }
  if (blockedHere) return;
  // 2. 换歌 / 播放暂停 / 拖进度
  const now = { id, playing: !!(s.playing || s.loading), pos: Math.round(s.position), at: s.at };
  const fresh = !last || last.id !== id;
  if (fresh) await command(r, 'GOTO', now);
  else if (last.playing !== now.playing) await command(r, now.playing ? 'PLAY' : 'PAUSE', now);
  else if (Math.abs(expected(now) - expected(last)) > (now.playing ? DRIFT_PUSH : DRIFT_PUSH_PAUSED)) await command(r, 'seek', now);
  if (room === r && /不是网易云/.test(r.warn)) r.warn = '';
}
async function command(r, type, st) {
  const seq = r.seq++;
  await call('command', { roomId: r.roomId, commandType: type, progress: Math.round(st.pos), playStatus: st.playing ? 'PLAY' : 'PAUSE', formerSongId: r.last && r.last.id !== st.id ? r.last.id : '-1', targetSongId: num(st.id), clientSeq: seq });
  if (room !== r) return;
  r.last = st; r.cmdAt = Date.now() + r.skew; saveRoom();
  if (type === 'GOTO') { r.fail = ''; r.failId = ''; }
}

// ---------- 拉取与应用（双方同级：同步列表与对方的播放/暂停/进度/换歌） ----------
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

/** 刚切歌不久时，在开头这段范围内从 0 开始放，避免轮询/缓冲延迟把开头吞掉 */
const INTRO_POS = 1000, INTRO_KEEP = 1200;
function startPos(cmd, dur) {
  const p = targetPos(cmd, dur);
  if (p < 0) return 0;
  return cmd.playing && cmd.progress < INTRO_POS && p < INTRO_KEEP ? 0 : p;
}

/** 把本机带到指令说的状态：放哪首、放还是停、放到哪 */
async function apply(r, cmd) {
  if (!cmd.at) cmd.at = Date.now() + r.skew;
  r.quiet = Infinity;   // 这段时间里播放器的变化是自己弄的
  try {
    let s = full(), reloaded = false;
    if (songKey(s.track) !== cmd.songId || (!s.ready && !s.loading && !s.playing)) {
      let i = s.queue.findIndex((t) => songKey(t) === cmd.songId);
      if (i < 0) {
        const [t] = await songs([cmd.songId]); if (room !== r) return;
        if (!t) return missing(r, cmd, '房间里正在放的歌在网易云找不到了');
        await run({ op: 'add', tracks: [t], after: 'current' });
        s = full(); i = s.queue.findIndex((x) => songKey(x) === cmd.songId);
        if (i < 0) return missing(r, cmd, '没能把' + title(t) + '加进播放列表');
      }
      const t = s.queue[i], pos = startPos(cmd, t.duration);
      const res = cmd.playing ? await run({ op: 'playItem', item: s.items[i], position: Math.round(pos), wait: true })
        : await run({ op: 'replace', tracks: s.queue, index: i, position: Math.round(pos), play: false, wait: true });
      if (room !== r) return;
      if (!res.ok && res.reason === 'superseded') return;
      if (!res.ok) return missing(r, cmd, title(t) + '本机放不了（可能要会员或没有版权），等对方换下一首');
      reloaded = true;
      r.seekAt = Date.now();
      r.sentRev = full().queueRev;
      s = lite();
    }
    r.fail = ''; r.failId = '';
    const pos = targetPos(cmd, s.duration);
    if (!cmd.playing && (s.playing || s.loading)) await run({ op: 'pause' });
    // 刚加载完的新歌不再立刻补一次 seek，避免刚出声就被拉走吞掉开头
    if (!reloaded && pos >= 0 && Math.abs(lite().position - pos) > DRIFT_CMD) { r.seekAt = Date.now(); await run({ op: 'seek', position: Math.round(targetPos(cmd, s.duration)) }); }
    if (cmd.playing && !s.playing && !s.loading) await run({ op: 'play' });
    syncLast(r, cmd.songId, cmd.playing);
  } finally { r.quiet = Date.now() + 400; }
}
/** 放不了：停在那里等下一首，不换别的音源，也不自己往后跳，也不暂停对方 */
async function missing(r, cmd, why) {
  r.fail = why; r.failId = cmd.songId;
  r.last = { id: cmd.songId, playing: false, pos: 0, at: Date.now() };
  if (lite().playing) await run({ op: 'pause' });
}

/** 列表变了就按房间顺序更新队列，正在放的不打断；第一次进房整个换掉 */
async function setList(r, ids, cmd) {
  const tracks = await songs(ids); if (room !== r) return;
  if (!tracks.length) { r.warn = '房间里的歌一首都没查到'; return; }
  r.lost = ids.length - tracks.length;
  const s = lite(), cur = songKey(s.track);
  r.quiet = Infinity;
  try {
    const at = tracks.findIndex((t) => songKey(t) === cur);
    if (!r.joined || (at < 0 && !cmd)) {
      const i = cmd ? tracks.findIndex((t) => songKey(t) === cmd.songId) : 0;
      const idx = Math.max(0, i);
      const go = !!cmd && i >= 0 && cmd.playing;
      const pos = cmd && i >= 0 ? startPos(cmd, tracks[i].duration) : 0;
      const res = await run({ op: 'replace', tracks, index: idx, position: Math.round(pos), mode: 'loop_all', play: go, wait: true });
      if (room !== r) return;
      r.joined = true;
      r.seekAt = Date.now();
      r.sentRev = full().queueRev;
      r.sent = new Set(ids);
      if (cmd && i >= 0 && !res.ok && res.reason !== 'superseded') {
        await missing(r, cmd, title(tracks[i]) + '本机放不了（可能要会员或没有版权），等对方换下一首');
        r.key = cmd.key;
      } else {
        if (cmd && i >= 0) r.key = cmd.key;
        syncLast(r, songKey(tracks[idx]), go);
      }
    } else if (at >= 0) {
      // 保留正在放的歌不断音，同时保持与房间完全一致的曲目顺序
      const swapped = await run({ op: 'swap', tracks, index: at });
      if (room !== r) return;
      if (!swapped.ok) {
        const rest = tracks.slice(at + 1).concat(tracks.slice(0, at));
        await run({ op: 'clearUpcoming' });
        if (rest.length) await run({ op: 'add', tracks: rest, after: 'current' });
      }
      r.sentRev = full().queueRev;
      r.sent = new Set(ids);
    } else {
      await run({ op: 'clearUpcoming' });
      if (tracks.length) await run({ op: 'add', tracks, after: 'current' });
      r.sentRev = full().queueRev;
      r.sent = new Set(ids);
    }
  } finally { r.quiet = Date.now() + 400; }
}

async function pull(r) {
  const d = await call('pull', { roomId: r.roomId }); if (room !== r) return;
  const ids = readList(d), cmd = readCommand(d, Date.now() + r.skew);
  // 指令没带时间：当作在上次读和这次读的正中间发出的
  if (cmd && !cmd.at) cmd.at = r.cmd && r.cmd.key === cmd.key ? r.cmd.at : Date.now() + r.skew - (r.cmd ? r.gap / 2 : 0);
  if (cmd) { r.cmd = cmd; r.noCmd = 0; } else r.noCmd++;
  if (r.held) return;
  const list = ids.join();
  if (list && list !== r.list) { await setList(r, ids, cmd); if (room !== r) return; r.list = list; }
  if (!cmd) {
    if (!r.joined && !ids.length) r.joined = true;
    r.warn = r.noCmd >= 3 ? '读不到对方的播放进度，现在只同步了列表' : '';
    return;
  }
  r.warn = '';
  if (cmd.key !== r.key) {
    const stale = cmd.at && r.cmdAt && cmd.at < r.cmdAt - 1000;
    const fromOther = !cmd.uid || cmd.uid !== r.me;
    r.key = cmd.key;
    const expiredSelf = !fromOther && cmd.playing && targetPos(cmd, lite().duration || 60000) < 0;
    if ((r.resync && !expiredSelf) || (fromOther && !stale)) {
      r.resync = false;
      await apply(r, cmd);
      if (room === r && !r.joined) r.joined = true;
    } else {
      r.resync = false;
    }
    return;
  }
  r.resync = false;
  // 没有新指令：同一首歌、都在放时，差得多才拉回来，太频繁会卡
  const s = lite(), pos = targetPos(cmd, s.duration);
  if (r.fail || r.away || !cmd.playing || !s.playing || pos < 0 || songKey(s.track) !== cmd.songId || Date.now() - r.seekAt < SEEK_GAP) return;
  if (Math.abs(s.position - pos) > DRIFT_IDLE) {
    r.seekAt = Date.now(); r.quiet = Date.now() + 400;
    await run({ op: 'seek', position: Math.round(pos) });
    if (room === r) syncLast(r, cmd.songId, true);
  }
}
function rejoin(r) { r.held = ''; r.key = ''; r.fail = ''; r.failId = ''; r.resync = true; r.pullAt = 0; again = true; }
/** 网易云房间：把用户自己列表里的网易云歌曲加进房间队列 */
async function addMineNcm() {
  const r = room; if (!r) return {};
  const own = nk.player.snapshot({ slot: '@own' }), cur = full();
  const have = new Set((cur.queue || []).map(songKey).filter(Boolean));
  const add = (own.queue || []).filter((t) => { const k = songKey(t); return k && !have.has(k); }).slice(0, Math.max(0, LIST_MAX - (cur.queue || []).length));
  if (!add.length) return { toast: (cur.queue || []).length >= LIST_MAX ? '列表满了，最多 ' + LIST_MAX + ' 首' : '你的列表里没有新的网易云歌曲' };
  await run({ op: 'add', tracks: add, after: 'end' });
  again = true; setTimeout(tick, 100);
  return { toast: '加了 ' + add.length + ' 首' };
}

// ==================== 自建房间 ====================
// 不经过网易云：房间的列表和进度放在自己部署的中转服务上（relay/ 目录），每台设备用自己装的音源放同一首歌。
// 发出去的只有歌名、歌手、专辑、时长、封面和音源里的编号，没有登录信息、播放地址、本机路径
let self = null;        // 正在的自建房间
/** 口令和房间令牌放系统密钥库；没有密钥库的设备（有的 Linux）只记在内存里，关掉应用要重填 */
const SAFE = nk.host.has('storage.secure'), short = {};
const vault = SAFE ? nk.secureStorage : { get: async (k) => short[k] || null, set: async (k, v) => { short[k] = v; }, remove: async (k) => { delete short[k]; } };
const PING = 25000, SILENT = 60000, TIME_EVERY = 300000, GIVE_UP = 45000, AGAIN = 15000;
/** 进度差多少才拉回来：刚开始放的那几秒、平时；两次之间最少隔多久 */
const TOL_FRESH = 400, TOL = 800, FIX_GAP = 8000, RESTART = 2000;
const MODES = { order: '顺序播放', one: '单曲循环', all: '列表循环', shuffle: '随机播放' };
const ROLES = { owner: '房主', admin: '管理员', member: '' }, VOTES = { next: '切歌', pause: '暂停', play: '继续放' };

/** 房间现在放到哪：和 relay/timeline.js 是同一套算法，relay 的测试会拿两份对着算 */
function locate(list, mode, cur, now, gap) {
  if (!cur || !list.length) return null;
  let i = list.findIndex((x) => x.k === cur.k); if (i < 0) return null;
  const at = (n, pos, more) => Object.assign({ i: n, k: list[n].k, pos, playing: true }, more);
  if (!cur.playing) return at(i, cur.pos, { playing: false });
  const gone = now - cur.at; if (gone < 0) return at(i, cur.pos, { wait: -gone });
  let p = cur.pos + gone;
  const span = (n) => list[n].dur + gap;
  if (mode === 'one' && list[i].dur > 0) p %= span(i);
  if (mode !== 'one' && mode !== 'order' && list.every((x) => x.dur > 0)) p %= list.reduce((s, x) => s + x.dur + gap, 0);
  while (list[i].dur > 0 && p >= list[i].dur) {
    if (mode === 'order' && i === list.length - 1) return at(i, list[i].dur, { playing: false, done: true });
    p -= span(i);
    if (mode !== 'one') i = (i + 1) % list.length;
    if (p < 0) return at(i, 0, { wait: -p });
  }
  return at(i, p);
}

/** 用户填的地址 → https://主机[:端口]；认不出来返回空 */
function baseOf(text) {
  let t = String(text || '').trim().replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:'); if (t && !/^https?:\/\//i.test(t)) t = 'https://' + t;
  const m = /^(https?):\/\/([\w.-]+|\[[\da-f:]+\])(:\d{1,5})?(?:[/?#]|$)/i.exec(t);
  return m && (/[.:]/.test(m[2]) || m[2] === 'localhost') ? (m[1] + '://' + m[2] + (m[3] || '')).toLowerCase() : '';
}
/** 邀请是「中转服务地址/r/房间号」，在一段话里也认得 */
function selfInvite(text) {
  const m = /(https?:\/\/[\w.:[\]-]+)\/r\/([2-9A-Za-z]{12})(?![0-9A-Za-z])/i.exec(String(text || ''));
  return m && baseOf(m[1]) ? { base: baseOf(m[1]), code: m[2].toUpperCase() } : null;
}
const selfUrl = () => self.base + '/r/' + self.code;
/** 免费额度每天 UTC 零点重置，换成本机时间说 */
function resetAt() { const d = new Date(Date.now()); d.setUTCHours(24, 0, 0, 0); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }

/** 问中转服务；连不上、口令不对、额度用完都换成看得懂的话。e.why 是原因代号 */
async function relay(base, path, o) {
  let r; const fail = (why, m) => { const e = new Error(m); e.why = why; throw e; };
  try { r = await nk.http(Object.assign({ url: base + path, timeoutMs: WAIT }, o)); } catch (e) {
    if (e && e.code === 'permission_denied') return fail('perm', '要先允许「一起听」联网：插件详情 → 权限');
    return fail('net', '连不上中转服务，检查地址和网络');
  }
  const j = obj(r.body);
  if (j && j.ok) return j;
  if (r.status === 429 || (j && j.why === 'quota') || /\b1027\b/.test(String(r.body).slice(0, 4000))) return fail('quota', '中转服务今天的免费额度用完了，' + resetAt() + ' 恢复');
  if (j && j.message) return fail(j.why, j.message);
  return fail('odd', '这个地址不像一起听的中转服务（' + r.status + '）');
}

// ---------- 歌：发出去的样子、在本机找能放的 ----------
const itemKey = (x) => (x.src ? x.src.p + ':' + x.src.id : [x.title, x.artist, x.dur].join('|'));
function toItem(t) {
  const ref = nk.player.refOf(t), src = ref && ref.kind === 'plugin' ? { p: ref.plugin, id: String(ref.id) } : null;
  // 封面只发公网上的，去掉参数：私人服务器的封面地址里可能带着登录信息
  const cover = src && /^https:\/\/(?!\d+\.|\[|localhost|[^/]*@)[^\s"'<>]+$/.test(t.cover || '') ? t.cover.split(/[?#]/)[0] : '';
  return { title: t.title || '未知歌曲', artist: t.artist || '', album: t.album || '', dur: Math.round(num(t.duration)), cover, src };
}
/** 房间里的一首在本机播放列表里的样子：找到了用找到的那首，没找到先占个位置 */
function trackOf(S, x) {
  const f = S.found.get(itemKey(x)); if (f && f.track) return f.track;
  const meta = { title: x.title, artist: x.artist, album: x.album, duration: x.dur, cover: x.cover };
  return x.src ? Object.assign({ kind: 'plugin', plugin: x.src.p, id: x.src.id }, meta) : Object.assign({ id: 'room:' + x.k }, meta);
}
/** 找这首在本机能放的：每首只找一次，结果记着 */
function lookup(S, x) {
  const key = itemKey(x), old = S.found.get(key);
  if (old && !(old.again && Date.now() - old.at > AGAIN)) return old;
  const f = { busy: true, n: old ? old.n : 0 }; S.found.set(key, f);
  let t; const late = new Promise((_, no) => { t = setTimeout(() => no(new Error('找了太久')), GIVE_UP); });
  const q = Object.assign(x.src ? { kind: 'plugin', plugin: x.src.p, id: x.src.id } : {}, { title: x.title, artist: x.artist, album: x.album, duration: x.dur });
  Promise.race([nk.player.matchTrack(q), late]).then((r) => {
    f.level = r && r.level;
    if (r && r.track && (r.level === 'same' || r.level === 'sure')) { f.track = r.track; f.via = r.via; }
    else f.why = r && r.level === 'maybe' ? '只找到别的版本' : (r && r.message ? r.message + '，别的音源里也没找到' : '装着的音源里都没有');
  }, (e) => { f.why = String((e && e.message) || e); }).then(() => {
    clearTimeout(t); f.busy = false; f.at = Date.now(); if (self !== S) return;
    S.marks++; jot('找歌 ' + title(x) + ' ' + (f.track ? f.level + ' ' + (f.via || '本地') : '没找到 ' + f.why));
    if (f.track) S.dirty = true; pulse();
  });
  return f;
}

/** 找到了却放不出来（多半是网络）：过一会儿重新找，最多两次 */
function broken(S, x, why) {
  const old = S.found.get(itemKey(x)), n = ((old && old.n) || 0) + 1;
  S.found.set(itemKey(x), { why, at: Date.now(), n, again: n < 3 }); S.marks++; jot(why + ' ' + title(x)); setTimeout(pulse, AGAIN + 50);
}

// ---------- 连接 ----------
const roomNow = (S) => Date.now() + S.skew;
const saveSelf = () => { nk.store.set('self', self ? { base: self.base, code: self.code } : null); vault.set('selfToken', self ? self.token || '' : null).catch(() => {}); };

function openSelf(o) {
  self = {
    base: o.base, code: o.code, token: o.token || '', me: '', role: '', can: [], members: [], chat: [], list: [], state: null, seeds: o.seeds || null,
    skew: 0, clocks: [], timeAt: 0, pingAt: 0, heardAt: Date.now(),
    link: 'busy', why: '', fails: 0, retryAt: 0, ws: null, blocked: false,
    found: new Map(),                                     // 歌 → 在本机找到的
    mirror: [], dirty: false, joined: false,              // 上次放进本机队列的 [{k, id}]；列表要不要重新放进去
    index: -1, at: '', run: false, seen: null, quiet: 0,  // 上次带到哪首、在不在出声、上次看到的进度
    hold: '', jump: null, again: null, pend: null, away: false, // 本机自己停下的原因、用户刚切的歌、刚让这首从头放、等回音的操作
    fixAt: 0, fixes: 0, startAt: 0, loadMs: 800, lag: 0, timer: null, shownMode: 'loop_all',
    marks: 0, draft: '', drafts: 0,                       // 找歌的结果变过几次；没发出去的那句话
  };
  notes.self = ''; leftover = ''; saveSelf(); jot('进自建房间');
  nk.off('onPlayerChange', onChange); nk.on('onPlayerChange', onChange);
  beatOn();
  connect(self);
}
function closeSelf(why, keep) {
  const S = self, s = lite(); if (!S) return;
  leftover = keep && s.active && (s.playing || s.loading) ? 'self' : '';
  self = null; saveSelf(); jot('离开自建房间 ' + (why || '')); hangup(S); clearTimeout(S.timer);
  notes.self = why ? why + (leftover ? '，这份列表接着放' : '') : '';
  if (leftover) { run({ op: 'openQueue', locked: false }).catch(() => {}); run({ op: 'queueStatus' }).catch(() => {}); }   // 变回普通队列：放完自己进下一首
  else { run({ op: 'closeQueue' }).catch(() => {}); nk.off('onPlayerChange', onChange); }
  beatOff();
  repaint();
}
function hangup(S) { const w = S.ws; S.ws = null; if (w) try { w.close(); } catch (e) { /* 已经断了 */ } }

function connect(S) {
  hangup(S); S.retryAt = Infinity; S.heardAt = Date.now();
  let w;
  try { w = nk.net.session(S.base.replace(/^http/, 'ws') + '/v1/rooms/' + S.code, { reconnect: false }); } catch (e) { return lost(S, 0, String((e && e.message) || e)); }
  S.ws = w;
  const mine = () => self === S && S.ws === w;
  w.onOpen = () => { if (mine()) { S.heardAt = Date.now(); w.send({ t: 'hello', v: 1, name: nk.store.get('nick') || '', token: S.token }); } };
  w.onMessage = (data) => { if (!mine()) return; S.heardAt = Date.now(); const m = obj(data); if (m) hear(S, m); };
  // willRetry：手机切到后台被宿主断开的，回来时宿主自己再连
  w.onClose = (c) => { if (!mine()) return; if (c.willRetry) { S.retryAt = Infinity; S.heardAt = Infinity; return light(S, 'busy', '', '后台断开'), repaint(); } S.ws = null; lost(S, c.code, c.reason); };
}
/** 断了：房间没了就收拾，别的等一会儿再连；歌照常按时间线放 */
function lost(S, code, reason) {
  S.pend = null;
  if (S.leaving) return closeSelf('');
  if (code === 4001 || code === 4004) return closeSelf('房间已经结束', true);
  if (code === 4000) return closeSelf('这个房间在别处连上了', true);
  if (code === 4008 || code === 4009) return closeSelf(code === 4008 ? '房间满了' : '插件版本太旧，更新「一起听」再试', true);
  S.fails++; S.retryAt = Date.now() + (code === 4010 ? RETRY_MAX : Math.min(RETRY_MAX, 1000 * Math.pow(2, S.fails - 1)));
  light(S, S.fails >= BAD_AFTER ? 'bad' : 'busy', S.blocked ? BLOCKED : S.why || '连不上中转服务，检查网络', code + ' ' + (reason || ''));
  repaint();
  // 连着断两次：问一下是额度用完、服务没了还是网络的事
  if (S.fails === BAD_AFTER) relay(S.base, '/v1/rooms/' + S.code).then(() => {}, (e) => {
    if (self !== S || S.link === 'ok') return;
    if (e.why === 'missing') return closeSelf('房间已经结束', true);
    S.why = e.message; if (e.why === 'quota') S.retryAt = Date.now() + 5 * 60000;
    jot('掉线原因 ' + e.message); repaint();
  });
}

function hear(S, m) {
  switch (m.t) {
    case 'welcome': {
      const first = !S.me;
      Object.assign(S, { me: m.me, role: m.role, token: m.token, can: m.can || [], members: m.members || [], fails: 0, blocked: false, pend: null, retryAt: Infinity, chat: (m.chat || []).slice(-50), sayAt: 0 });
      if (first || !S.clocks.length) S.skew = m.now - Date.now();
      S.clocks = []; S.timeAt = 0; S.burst = 5; S.pingAt = Date.now();
      if (S.hold === 'offline') S.hold = '';
      light(S, 'ok'); saveSelf(); take(S, m.state, m.list);
      if (S.seeds) { const seeds = S.seeds; S.seeds = null; if (!S.list.length) seed(S, seeds); }
      break;
    }
    case 'time': {
      const now = Date.now(); S.clocks.push({ rtt: now - m.c, off: m.s - (m.c + now) / 2 }); S.clocks = S.clocks.slice(-8);
      S.skew = S.clocks.reduce((a, b) => (b.rtt < a.rtt ? b : a)).off; break;
    }
    case 'members': S.members = m.members || []; break;
    case 'chat': if (m.m) { S.chat = S.chat.concat(m.m).slice(-50); if (!S.away || m.m.who === S.me) S.sayAt = Date.now(); } return repaint();
    case 'state': case 'list': {
      // 编号是各人自己从 1 数的，会撞上：还要是自己发的（投票通过时不写是谁）
      const p = S.pend, mine = p && m.re === p.id && (m.by === S.me || (!m.by && p.op === 'vote')) ? p : null; if (mine) S.pend = null;
      // 自己改的列表：本机队列已经是那样了，对上号就行，不用再换一遍
      if (mine && mine.ids && m.list && m.list.length === mine.ids.length) { S.mirror = m.list.map((x, i) => ({ k: x.k, id: mine.ids[i] })); S.joined = true; }
      if (mine && mine.then) mine.then(m);
      take(S, m.state, m.list); break;
    }
    case 'no': {
      if (S.pend && m.re === S.pend.id) { S.pend = null; S.dirty = true; S.at = ''; }
      if (S.saying && m.re === S.saying.id) unsaid(S, S.saying.words);
      jot('没做成 ' + m.why); if (m.message && !['stale', 'conflict'].includes(m.why)) nk.ui.toast(m.message); break;
    }
    default: return;
  }
  pulse();
}
function take(S, state, list) {
  if (list) { S.list = list; S.dirty = true; }
  if (state) { const old = S.state && S.state.cur; S.state = state; if (state.cur && (!old || old.k !== state.cur.k || old.playing !== state.cur.playing || Math.abs(state.cur.pos - state.cur.at - old.pos + old.at) > 1000)) S.fixAt = S.fixes = 0; }
}
const can = (S, what) => S.can.includes(what);
const meIn = (S) => S.members.find((m) => m.id === S.me) || {};
/** 能不能直接控制播放和改列表；不能的可以加歌、投票 */
const manages = (S) => !S.state || S.state.perm !== 'role' || meIn(S).acting || !!meIn(S).role && meIn(S).role !== 'member';
const DENIED = '房主设了只有管理员能控制，可以投票';
/** 没过期的投票；[who] 里有没有自己 */
function voteOf(S) { const v = S.state && S.state.vote; return v && v.until > roomNow(S) ? v : null; }
function castVote(S, what) {
  const v = voteOf(S), w = locate(S.list, S.state.mode, S.state.cur, roomNow(S), S.state.gap); if (!w) return { toast: '现在没有在放的歌' };
  if (v && v.what === what && v.by.includes(S.me)) return { toast: '已经投过了，' + v.by.length + '/' + v.need };
  return tell(S, 'vote', { what, from: w.k }) ? { toast: '已投票' + VOTES[what] } : { toast: '还没连上，等一下再投' };
}
let opSeq = 0;
/** 发一个操作；没连上返回 false。[more].ids / then 只留在本机，等回音时用 */
function tell(S, op, args, more) {
  const id = ++opSeq;
  if (S.link !== 'ok' || !S.ws || !S.ws.send(Object.assign({ t: 'do', id, op }, args))) return false;
  S.pend = Object.assign({ id, op, at: Date.now() }, more); jot('发 ' + op); return true;
}

/** 不影响播放的操作：发出去就行，不用等回音再接着跟 */
const post = (S, op, args) => S.link === 'ok' && !!S.ws && S.ws.send(Object.assign({ t: 'do', id: ++opSeq, op }, args));
/** 话没发出去：放回输入框 */
function unsaid(S, words) { S.draft = words; S.drafts++; S.saying = null; }
async function setAdmins() {
  const S = self; if (!S) return {};
  const l = S.members.filter((m) => m.role !== 'owner'); if (!l.length) return { toast: '房间里还没有别人' };
  const picked = await nk.ui.choose('谁来当管理员', l.map((m) => ({ id: m.id, label: m.name })), { multi: true, selected: l.filter((m) => m.role === 'admin').map((m) => m.id) });
  if (picked == null || self !== S) return {};
  l.forEach((m) => { const role = picked.includes(m.id) ? 'admin' : 'member'; if (role !== m.role) post(S, 'role', { who: m.id, role }); });
  return {};
}

// ---------- 开房、进房 ----------
async function askServer() {
  const text = await nk.ui.prompt('中转服务的地址', { value: nk.store.get('server') || '', hint: 'https://…' }); if (text == null) return {};
  if (!text.trim()) { nk.store.set('server', null); await vault.remove('roomKey'); return { toast: '已经清掉' }; }
  const base = baseOf(text); if (!base) return { toast: '地址认不出来，要像 https://listen.example.com 这样' };
  const key = await nk.ui.prompt('开房口令', { hint: '部署中转服务时设的那个', password: true }); if (key == null) return {};
  if (key.trim()) await vault.set('roomKey', key.trim());
  else if (!(await vault.get('roomKey'))) return { toast: '没有口令开不了房间' };
  nk.store.set('server', base);
  const h = await relay(base, '/v1/health');
  return { toast: h.ready === false ? '地址对了，但中转服务还没设置开房口令' : SAFE ? '填好了，能连上' : '能连上。这台设备没有系统密钥库，口令只记到关掉应用' };
}
async function pair(base) { if (!(await nk.net.pair(base.replace(/^http/, 'ws')))) { const e = new Error('没有允许连接这个服务器'); e.why = 'pair'; throw e; } }
async function createSelf() {
  const base = nk.store.get('server'); if (!base) throw new Error('还没填中转服务的地址');
  const key = await vault.get('roomKey'); if (!key) throw new Error('还没填开房口令');
  if (!(await askLeave('开一个新的'))) return {};
  await pair(base);
  const r = await relay(base, '/v1/rooms', { method: 'POST', headers: { Authorization: 'Bearer ' + key }, json: {} });
  await leaveAny();
  const now = heard();
  // 照着现在的列表开，声音不断
  await run({ op: 'openQueue', from: now.track ? 'current' : undefined, apart: true, advance: 'plugin' });
  if (now.mode === 'shuffle' || now.mode === 'heartbeat') await run({ op: 'mode', mode: 'loop_all' });
  openSelf({ base, code: r.code, token: r.token, seeds: now.track ? full() : null });
  self.shownMode = lite().mode;
  return { toast: '房间开好了，把邀请发给朋友', open: ROOM };
}
async function joinSelf(inv) {
  if (self && self.code === inv.code) return { toast: '已经在这个房间里了' };
  if (!(await askLeave('换到这个房间'))) return {};
  await pair(inv.base);
  await relay(inv.base, '/v1/rooms/' + inv.code);   // 房间没了、额度用完，先说清楚再动列表
  await leaveAny();
  await run({ op: 'openQueue', apart: true, advance: 'plugin' });
  openSelf(inv);
  return { toast: '已经进房', open: ROOM };
}
async function resumeSelf() {
  const old = nk.store.get('self'); if (!old) return {};
  const token = await vault.get('selfToken');
  try { await pair(old.base); await relay(old.base, '/v1/rooms/' + old.code); } catch (e) { if (e.why === 'missing') { nk.store.set('self', null); return { toast: '上次的房间已经结束了' }; } throw e; }
  await run({ op: 'openQueue', apart: true, advance: 'plugin' });
  openSelf({ base: old.base, code: old.code, token });
  return { toast: '已经回到房间', open: ROOM };
}
async function leaveSelf() {
  const S = self; if (!S) return {};
  const owner = S.role === 'owner'; S.leaving = true;
  if (owner && !tell(S, 'end', {})) { closeSelf('本机已经退出，但没连上中转服务，没人在的房间 30 分钟后自己结束'); return {}; }
  if (owner) await new Promise((r) => setTimeout(r, 300));
  if (self === S) closeSelf('');
  return { toast: owner ? '房间已结束' : '已退出房间' };
}

/** 太长时取当前这首前后的一段 */
function around(l, i) { if (l.length <= LIST_MAX) return { from: 0, l }; const from = Math.min(Math.max(0, i - LIST_BEFORE), l.length - LIST_MAX); return { from, l: l.slice(from, from + LIST_MAX) }; }
/** 本机已经能放的歌，不用再找 */
function own(S, t) { const x = toItem(t); if (!S.found.has(itemKey(x))) S.found.set(itemKey(x), { track: t, level: 'same', via: '', mine: true }); S.marks++; return x; }
/** 开房的人把自己正在放的列表交上去，再说放到哪 */
function seed(S, s) {
  const w = around(s.queue, s.index), items = w.l.map((t) => own(S, t)), n = s.index - w.from;
  if (!items.length) return;
  S.index = s.index; S.run = s.want && (s.playing || s.loading);
  const whole = w.l.length === s.queue.length;
  tell(S, 'add', { items }, { ids: whole ? s.queue.map((t) => t.id) : null, then: (m) => {
    const x = m.list && m.list[n], now = lite(); if (!x) return;
    // 加进空房间会从第一首开始放：马上改成现在这首、现在的进度
    S.at = x.k; tell(S, 'go', { k: x.k, pos: Math.round(now.position), playing: !!(now.want && (now.playing || now.loading)) });
    if (S.shownMode === 'loop_one') tell(S, 'mode', { mode: 'one' });
  } });
}
async function addMine() {
  const S = self; if (!S) return {};
  const s = nk.player.snapshot({ slot: '@own' }), have = new Set(S.list.map(itemKey));
  const add = (s.queue || []).filter((t) => !have.has(itemKey(toItem(t)))).slice(0, Math.max(0, LIST_MAX - S.list.length)).map((t) => own(S, t));
  if (!add.length) return { toast: S.list.length >= LIST_MAX ? '列表满了，最多 ' + LIST_MAX + ' 首' : '你的列表里没有新的歌' };
  return tell(S, 'add', { items: add }) ? { toast: '加了 ' + add.length + ' 首' } : { toast: '还没连上，等一下再加' };
}

// ---------- 主循环 ----------
let pulsing = false, repulse = false;
/** 每秒一次；收到消息、播放状态变了、到点开始时也来一次。同时只跑一个 */
async function pulse() {
  if (!self) return;
  if (pulsing) { repulse = true; return; }
  pulsing = true;
  try { do { repulse = false; await beatSelf(self); } while (repulse && self); }
  catch (e) { jot('出错 ' + (e.message || e)); nk.log('一起听', String((e && e.message) || e)); }
  finally { pulsing = false; if (self) repaint(); }
}
async function beatSelf(S) {
  const now = Date.now();
  if (now >= S.retryAt) connect(S);
  else if (S.ws && now - S.heardAt > SILENT) { hangup(S); lost(S, 1006, '太久没有消息'); }
  if (S.link === 'ok' && S.ws) {
    if (now - S.pingAt >= PING) { S.pingAt = now; S.ws.send('ping'); }
    if (S.burst > 0 ? now - S.timeAt >= 300 : now - S.timeAt >= TIME_EVERY) { S.timeAt = now; if (S.burst > 0) S.burst--; S.ws.send({ t: 'time', c: now }); if (S.burst > 0) setTimeout(pulse, 320); }
  }
  if (S.pend && now - S.pend.at > 5000) { S.pend = null; S.dirty = true; }
  if (!S.state) return;
  if (await watch(S) || self !== S) return;
  await align(S);
}

/** 用户自己动了播放器：换成操作发给房间。返回 true 表示这一轮先别动播放器 */
async function watch(S) {
  const s = lite(), now = Date.now();
  if (!s.open) { closeSelf(''); return true; }
  if (!s.active !== S.away) { S.away = !s.active; S.jump = S.again = null; S.hold = ''; S.seen = null; S.dirty = true; S.index = s.index; S.at = !S.away && S.mirror[s.index] ? S.mirror[s.index].k : ''; S.run = !S.away && s.want && (s.playing || s.loading); S.startAt = now; S.fixes = 0; }
  if (S.pend) return true;
  if (S.away || !S.joined) return false;
  // 改了列表（加歌、删歌、拖顺序）
  if (s.queueRev !== S.qrev) { const f = full(); S.qrev = f.queueRev; if (edited(S, f)) return !!S.pend; }
  // 切了歌：等它开始出声再告诉房间，别人从同一个地方接上
  if (s.index !== S.index && S.mirror[s.index] && s.track && S.mirror[s.index].id === s.track.id) {
    S.again = null; if (!S.jump || S.jump.i !== s.index) S.jump = { i: s.index, at: now };
    if (s.loading && now - S.jump.at < 2500) { setTimeout(pulse, 250); return true; }
    if (!manages(S)) {
      // 不能直接切：按的是下一首就当投票切歌，别的拉回房间那首
      const n = S.mirror.findIndex((y) => y.k === S.at), next = n >= 0 && s.index === (n + 1) % S.mirror.length;
      S.jump = null; S.index = s.index; S.at = ''; S.hold = ''; S.run = false; S.seen = null; nk.ui.toast(next ? castVote(S, 'next').toast : DENIED); return !!S.pend;
    }
    const x = S.mirror[s.index], from = S.at; S.jump = null; S.hold = ''; S.index = s.index; S.at = x.k; S.run = !!s.want; S.seen = null; S.startAt = now; S.fixes = 0;
    const item = S.list.find((y) => y.k === x.k), f = item && S.found.get(itemKey(item));
    // 点的那首还没找过，但本机直接放出来了：就用它
    if (item && item.src && s.ready && s.track && (!f || f.busy)) S.found.set(itemKey(item), { track: s.track, level: 'same', via: '' });
    if (!tell(S, 'go', { k: x.k, from: from || undefined, pos: s.playing ? Math.round(s.position) : 0, playing: !!s.want || !!s.failed })) S.hold = 'offline';
    return true;
  }
  S.jump = null;
  const w = locate(S.list, S.state.mode, S.state.cur, roomNow(S), S.state.gap), here = w && w.k === S.at;
  // 还是这首，但用户让它从头放：本机重新打开了一次。自己打开歌都不带出声，不会混。等它出声再告诉房间
  if (s.loading && s.want && here && !S.again && s.index === S.index && s.position < 500 && w.pos > RESTART) { S.again = { at: now, no: !manages(S) }; if (S.again.no) deny(S); }
  if (S.again && !S.again.no && s.loading && now - S.again.at < 2500) { setTimeout(pulse, 250); return true; }
  if (S.again && (!S.again.no || !s.loading)) {
    const no = S.again.no; S.again = null;
    if (!no && here && s.want && (s.playing || s.loading)) return restart(S, s);
  }
  if (now < S.quiet) return false;
  const mode = { loop_one: 'one', loop_all: 'all' }[s.mode];
  if (s.mode !== S.shownMode) {
    S.shownMode = s.mode;
    const to = mode || (s.mode === 'shuffle' && can(S, 'shuffle') ? 'shuffle' : '');
    if (!to) nk.ui.toast('房间里还不能随机播放'); else if (!manages(S)) nk.ui.toast(DENIED); else if (to !== S.state.mode && tell(S, 'mode', { mode: to })) return true;
  }
  if (S.hold && s.want && (s.playing || s.loading || s.ended)) { jot('接着跟'); S.hold = ''; S.run = true; S.seen = null; S.startAt = now; S.fixes = 0; if (w && !w.playing) { if (manages(S)) tell(S, 'play', { from: w.k }); else { S.run = false; nk.ui.toast(DENIED); } } return !!S.pend; }
  if (!S.hold && S.run && !s.playing && !s.loading && !s.ended) {
    S.run = false; S.seen = null;
    if (s.failed || (!s.ready && s.want)) { const x = S.list.find((y) => y.k === S.at); if (x) broken(S, x, '放到一半出错了'); return false; }
    // 用户按的暂停大家一起停；来电、拔耳机、定时关闭只停自己
    if (s.want || !manages(S)) { S.hold = 'system'; return true; }
    if (!tell(S, 'pause', here ? { from: S.at } : {})) S.hold = 'offline';
    return true;
  }
  if (!S.hold && !S.run && s.want && s.playing && here && !w.playing && !w.done) {
    if (!manages(S)) { deny(S); return false; }
    if (s.position < 1000 && w.pos > RESTART) return restart(S, s);   // 打开得快，没看到它在缓冲
    S.run = true; S.startAt = now; S.fixes = 0; tell(S, 'play', { from: w.k }); return true; }
  if (!S.hold && !S.run && s.want && s.playing && w && w.done && manages(S)) { S.run = true; S.at = ''; tell(S, 'play', {}); return true; }
  // 拖了进度：和按时间推算的差很多。隔太久没看、正在缓冲时说不准，不算
  const p = S.seen; S.seen = s.loading ? null : { k: S.at, pos: s.position, at: now, playing: s.playing };
  if (p && S.seen && p.k === S.at && p.playing === s.playing && now - p.at < 3000 && here && !w.wait) {
    const off = s.position - (p.pos + (s.playing ? now - p.at : 0));
    if (Math.abs(off) > (s.playing ? 2000 : 300) && Math.abs(s.position - w.pos) > (s.playing ? 1500 : 300)) { S.fixes = 0; if (!manages(S)) { deny(S); S.startAt = 0; return false; } tell(S, 'seek', { from: w.k, pos: Math.round(s.position) }); return true; }
  }
  return !!S.hold;
}
/** 正在放的这首从头放：房间也从头 */
function restart(S, s) {
  S.hold = ''; S.run = true; S.seen = null; S.startAt = Date.now(); S.fixes = 0;
  if (!tell(S, 'go', { k: S.at, from: S.at, pos: s.playing ? Math.round(s.position) : 0, playing: true })) S.hold = 'offline';
  return true;
}
/** 提示不能控制；同一次操作会看到好几回，只说一遍 */
function deny(S) { const now = Date.now(); if (now - (S.denied || 0) > 3000) nk.ui.toast(DENIED); S.denied = now; }
/** 本机队列和上次放进去的不一样了：是用户改的，发给房间。返回 true 表示发了（或者没连上，先不管） */
function edited(S, f) {
  const ids = f.queue.map((t) => t.id);
  if (ids.length === S.mirror.length && ids.every((id, i) => id === S.mirror[i].id)) return false;
  if (S.link !== 'ok') { S.dirty = true; if (S.mirror.length) nk.ui.toast('没连上，刚才改的列表没有同步，会恢复成房间里的'); return false; }
  const by = new Map(); S.mirror.forEach((x) => { if (!by.has(x.id)) by.set(x.id, []); by.get(x.id).push(x.k); });
  const now = f.queue.map((t) => { const l = by.get(t.id); return l && l.length ? { k: l.shift() } : { t }; });
  const kept = now.filter((x) => x.k).map((x) => x.k), order = S.mirror.map((x) => x.k), left = new Set(kept);
  const same = kept.join() === order.filter((k) => left.has(k)).join(), fresh = now.filter((x) => x.t);
  if (now.length > LIST_MAX) { nk.ui.toast('列表最多 ' + LIST_MAX + ' 首'); S.dirty = true; return false; }
  const adding = same && kept.length === order.length && fresh.length;
  if (!adding && !manages(S)) { nk.ui.toast(DENIED + '，也可以加歌'); S.dirty = true; return false; }
  let sent;
  const a = now.findIndex((x) => x.t), block = fresh.length && now.slice(a, a + fresh.length).every((x) => x.t);
  if (same && kept.length === order.length && block && (a > 0 || !order.length)) sent = tell(S, 'add', { items: fresh.map((x) => own(S, x.t)), after: a > 0 ? now[a - 1].k : undefined }, { ids });
  else if (same && !fresh.length) sent = tell(S, 'del', { ks: order.filter((k) => !left.has(k)) }, { ids });
  else if (!manages(S)) sent = tell(S, 'add', { items: fresh.map((x) => own(S, x.t)) });   // 分散着加的：普通成员只能接在后面
  else sent = tell(S, 'set', { base: S.state.lrev, items: now.map((x) => (x.k ? { k: x.k } : own(S, x.t))) }, { ids });
  // 正在放的可能被挪了位置；放的已经不是原来那首，就是改列表的同时还切了歌，等回音后再告诉房间
  if (sent) S.index = now[f.index] && now[f.index].k === S.at ? f.index : -2;
  return sent;
}

/** 自己动播放器：这期间的变化不算用户的 */
async function drive(S, cmd) { S.quiet = Infinity; try { return await run(cmd); } finally { S.quiet = Date.now() + 400; S.seen = null; } }
/** 命令做完以后，把本机队列里每一首和房间里的对上号 */
function remirror(S, list, r) {
  // 命令做完到现在，用户又改了列表：对不上号，重新放一遍
  const f = full(), ok = f.queue.length === list.length && !(r && r.snapshot && r.snapshot.queueRev !== f.queueRev);
  S.qrev = f.queueRev; S.mirror = ok ? list.map((x, i) => ({ k: x.k, id: f.queue[i].id })) : []; S.dirty = S.dirty || !ok; S.joined = true; S.shownMode = f.mode; return f;
}
const later = (S, ms) => { clearTimeout(S.timer); S.timer = setTimeout(pulse, Math.max(0, Math.round(ms))); };

/** 把本机带到房间现在的样子 */
async function align(S) {
  const w = locate(S.list, S.state.mode, S.state.cur, roomNow(S), S.state.gap), mode = S.state.mode === 'one' ? 'loop_one' : 'loop_all';
  S.now = w ? S.list[w.i] : null; S.done = !!(w && w.done);
  if (!w) { S.at = ''; if (!S.away && S.run) { S.run = false; await drive(S, { op: 'pause' }); } if (!S.list.length && S.dirty) { S.dirty = false; S.mirror = []; } return; }
  // 这首和后面两首先找好
  const x = S.list[w.i], f = lookup(S, x);
  if (!f.busy) for (const d of [1, 2]) { const y = S.list[(w.i + d) % S.list.length]; if (S.state.mode !== 'one' && lookup(S, y).busy) break; }
  const list = S.list, tracks = () => list.map((y) => trackOf(S, y));
  // 用户在听自己的列表：房间这份停着，换成最新的就行
  if (S.away) {
    if (S.dirty || S.at !== w.k) { S.dirty = false; const r = await drive(S, { op: 'replace', tracks: tracks(), index: w.i, position: Math.round(w.pos), mode, play: w.playing }); if (self !== S) return; remirror(S, list, r); S.at = w.k; S.index = w.i; }
    return;
  }
  const quiet = async () => { if (S.run || lite().playing) { S.run = false; await drive(S, { op: 'pause' }); } };
  if (f.busy) { S.fail = ''; S.finding = title(x); return quiet(); }
  S.finding = '';
  const s = lite();
  if (!f.track) {
    // 放不了：不出声，等下一首；播放列表照样指到这首
    S.fail = title(x) + '本机放不了' + (f.why ? '：' + f.why : '');
    if (S.at !== w.k || S.dirty) { S.dirty = false; S.run = false; const r = await drive(S, { op: 'replace', tracks: tracks(), index: w.i, position: 0, mode, play: false }); if (self !== S) return; remirror(S, list, r); S.at = w.k; S.index = w.i; return; }
    return quiet();
  }
  S.fail = ''; S.via = f.mine || f.level === 'same' ? '' : f.via || '本地音乐';
  const loaded = S.at === w.k && s.track && s.track.id === f.track.id && s.index >= 0 && (s.ready || s.loading);
  if (!loaded) {
    // 提前一点打开，准备好以后等到同一个时刻再出声
    const lead = w.playing ? Math.max(0, S.loadMs + 200 - (w.wait || 0)) : 0, t0 = Date.now();
    S.dirty = false; S.at = w.k; S.index = w.i; S.run = false;
    // 不让宿主等它打开：那期间用户改了列表会对不上号。自己等，用户一动就让开
    const r = await drive(S, { op: 'replace', tracks: tracks(), index: w.i, position: Math.round(w.pos + lead), mode, play: false }); if (self !== S) return;
    const g = remirror(S, list, r);
    while (lite().loading && Date.now() - t0 < 15000) { await new Promise((ok) => setTimeout(ok, 100)); if (self !== S || lite().index !== g.index) { repulse = true; return; } }
    if (!lite().ready) { broken(S, x, '在本机打不开'); repulse = true; return; }
    S.loadMs = Math.min(6000, Math.round(S.loadMs * .5 + (Date.now() - t0) * .5)); S.fixes = 0; S.quiet = Date.now() + 400; repulse = true; return;
  }
  if (S.dirty) {
    S.dirty = false;
    const r = await drive(S, { op: 'swap', tracks: list.map((y, i) => (i === w.i ? s.track : trackOf(S, y))), index: w.i }); if (self !== S) return;
    if (r.ok) { remirror(S, list, r); S.index = w.i; } else S.at = '';
  }
  if (mode !== s.mode && s.mode !== 'shuffle' && s.mode !== 'heartbeat') { await drive(S, { op: 'mode', mode }); S.shownMode = mode; }
  if (s.mode === 'shuffle' || s.mode === 'heartbeat') { await drive(S, { op: 'mode', mode }); S.shownMode = mode; }
  if (S.hold || s.loading) return;
  // 加歌的人不知道多长：打开以后就知道了，告诉房间，不然放完不会换下一首
  if (!x.dur && s.duration > 0 && !S.pend) { tell(S, 'dur', { k: x.k, ms: Math.round(s.duration) }); return; }
  const off = s.position - w.pos;
  if (!w.playing) {
    if (S.run || s.playing) await quiet();
    // 整张列表放完了：停在这首开头，用户再按播放才放得出来
    const to = w.done ? 0 : w.pos;
    if (Math.abs(s.position - to) > 500) await drive(S, { op: 'seek', position: Math.round(to) });
    return;
  }
  if (!s.playing) {
    S.run = false;
    if (s.ended && off < 5000) return;   // 本机这版短一点，先放完了，等下一首
    const ahead = off + (w.wait || 0);
    if (ahead > 40 && ahead < 8000) return later(S, ahead);
    // 刚从头开始放时不叠加 S.lag，避免把歌曲第一拍直接跳过
    const lag = w.wait || w.pos < 1000 ? 0 : S.lag;
    if (Math.abs(ahead) > TOL_FRESH) { await drive(S, { op: 'seek', position: Math.round(w.pos + lag) }); if (w.wait) return later(S, w.wait); }
    S.run = true; S.startAt = Date.now(); await drive(S, { op: 'play' }); S.quiet = Date.now() + 1200; return;
  }
  S.run = true;
  // 换歌的空档、说好一会儿再开始的：停下等。对时差了一点（房间那边的时刻看着像还没到）不算，接着放
  const early = w.wait || 0;
  if (early && (!w.pos || early > 1500)) { await quiet(); await drive(S, { op: 'seek', position: Math.round(w.pos) }); return later(S, early); }
  // 都在放：差得多才拉回来，太频繁会卡。快照里的进度平均旧 0.1 秒；起播前 2.5 秒不强拉，避免吞掉开头
  const now = Date.now(), drift = off + early + 100, fresh = S.fixes === 0 && now - S.startAt < 6000;
  S.drift = Math.round(drift);
  if (now - S.startAt < 2500 || now - S.fixAt < (fresh ? 0 : FIX_GAP) || Math.abs(drift) <= (fresh ? TOL_FRESH : S.fixes > 3 ? TOL * 2 : TOL)) return;
  // 每次拖进度都会慢一点：慢了多少记着，下次多拖一点
  if (S.fixes > 0 && Math.abs(drift) < 3000) S.lag = Math.max(0, Math.min(2500, S.lag - drift / 2));
  S.fixAt = now; S.fixes++; jot('对齐 ' + S.drift);
  const fixLag = w.pos < 1000 ? 0 : S.lag;
  await drive(S, { op: 'seek', position: Math.round(Math.max(0, w.pos - early + fixLag)) }); S.quiet = Date.now() + 1200;
}
async function wakeSelf(S, e) {
  jot(e.type === 'network' ? '网络 ' + (e.online ? e.kind : e.blocked ? '被系统断开' : '断开') : e.type === 'foreground' ? '回到前台' : '进后台');
  if (e.type === 'background') return;
  if (e.type === 'network' && !e.online) { S.blocked = !!e.blocked; S.fails = Math.max(S.fails, BAD_AFTER); hangup(S); S.retryAt = Date.now() + 5000; S.pend = null; light(S, 'bad', S.blocked ? BLOCKED : '设备没有连上网络'); return repaint(); }
  S.blocked = false; S.burst = Math.max(S.burst || 0, 3);
  // 断着就马上连；没断但很久没消息的也重新连
  if (S.link !== 'ok' || Date.now() - S.heardAt > PING * 2) { S.fails = 0; S.why = ''; light(S, 'busy'); connect(S); }
  await pulse();
}

// ==================== 两种房间共用 ====================
const HOME = 'plugin:listen_together', ROOM = HOME + '/room';
/** 每秒检查一次，播放状态一变也来一次 */
const beatAll = () => (self ? pulse() : tick());
function beatOn() { if (timer == null) timer = setInterval(beatAll, 1000); }
function beatOff() { if (timer != null) { clearInterval(timer); timer = null; } }
function onChange() { if (self) return void setTimeout(pulse, 60); if (!room) return tidy(); again = true; setTimeout(tick, 200); }
/** 房间关了以后留着的那份：用户切回自己的列表就收掉 */
function tidy() {
  if (room || self || !leftover || lite().active) return;
  forget(); run({ op: 'closeQueue' }).catch(() => {}); repaint();
}
function forget() { leftover = ''; notes.ncm = notes.self = ''; nk.off('onPlayerChange', onChange); }
/** 回到自己的列表；房间照样挂着 */
async function goMine() {
  const from = leftover;   // 'seeded'、'ncm' 或者 'self'
  // 照着自己列表开的那份：直接关，这首在自己的列表里就接着放
  if (from !== 'seeded') await run({ op: 'leaveQueue', play: true });
  if (from) { forget(); await run({ op: 'closeQueue' }); }
  return {};
}
async function guard(what, fn) {
  if (busy) return { toast: '正在' + busy + '，稍等一下' };
  busy = what; nk.ui.refresh();
  try { return (await fn()) || {}; } catch (e) { jot(what + '没成功 ' + (e.message || e)); return { toast: what + '没成功：' + plain(e) }; } finally { busy = ''; nk.ui.refresh(); }
}

const owner = () => (room ? false : !!self && self.role === 'owner');
/** 已经在房间里时先问一句；不在就直接过 */
async function askLeave(what) {
  if (!room && !self) return true;
  return !!(await nk.ui.confirm('你已经在一个房间里', '要' + (owner() ? '结束' : '退出') + '现在的房间，' + what + '吗？', { ok: owner() ? '结束并换过去' : '换过去' }));
}
async function leaveAny() { if (self) await leaveSelf(); if (self) closeSelf(''); if (room) await leave(); return {}; }
/** 粘贴的邀请自己认是哪一种 */
async function join(text) {
  const mine = selfInvite(text);
  if (mine) return joinSelf(mine);
  if (!peers().length) throw new Error(/163cn\.tv|music\.163\.com/i.test(String(text)) ? '这是网易云的邀请，' + NEED : '这段文字里没有认出一起听的邀请');
  return joinNcm(text);
}

// ==================== 界面 ====================
// 首页（route 空的）：自建房间、网易云房间两栏；房间页（route 'room'，后面可以带标签名）：头部钉住，下面是聊天、歌单、成员、更多。
const text = (t, o) => Object.assign({ type: 'text', text: t, size: 14 }, o);
const button = (t, action, primary, payload) => ({ type: 'button', text: t, action, primary: !!primary, payload });
const row = (...children) => ({ type: 'row', gap: 8, children });
/** 一句说明，右边带一个按钮 */
const tip = (t, tone, ...act) => ({ type: 'row', wrap: false, gap: 10, children: [Object.assign(text(t, { tone, size: 13, lines: 3 }), { grow: true }), ...act] });
/** 状态灯：绿在线、黄连接中、红掉线，旁边都带字 */
const LINKS = { ok: '在线', busy: '连接中', bad: '掉线' };
const lamp = (tone, t) => ({ type: 'status', tone, text: t || LINKS[tone] });
const TABS = { chat: '聊天', list: '歌单', people: '成员', more: '更多' };
let tab = '', side = '';

/** 现在这个房间的样子，两种房间说同一种话：界面只认这个 */
function view() {
  const s = room || self ? lite() : null;
  if (self) return selfView(s);
  if (room) return ncmView(s);
  return { idle: true, busy, leftover, notes: Object.assign({}, notes), oldNcm: !!nk.store.get('room'), oldSelf: !!nk.store.get('self'), server: nk.store.get('server') || '', side, peers: peers().length, log: !!(log.length || trail.length) };
}
const songOf = (t) => (t ? { title: t.title, artist: t.artist || '', cover: t.cover || '' } : null);
function ncmView(s) {
  const r = room, away = !s.active, other = r.users.find((u) => u.uid !== r.me);
  return {
    kind: 'ncm', name: other && other.name ? '和 ' + other.name + ' 一起听' : '网易云一起听', song: songOf(s.track), link: r.link, why: r.why, owner: false, away, busy, tab, side,
    state: away ? '房间挂着' : r.held ? '暂时没在同步' : r.fail ? '等下一首' : r.users.length >= 2 ? '正在一起听' : '等朋友进来',
    n: Math.max(1, r.users.length), people: r.users.map((u) => ({ id: u.uid, name: u.name || '听众', cover: u.avatar || '', me: u.uid === r.me, badge: '' })),
    tips: [r.warn && { t: r.warn, bad: true }, r.fail && { t: r.fail, bad: true },
      r.held && { t: r.held === 'pause' ? '你按了暂停' : '只停了你自己，房间里继续放', follow: true },
      r.lost && { t: '有 ' + r.lost + ' 首查不到，已经跳过' }].filter(Boolean),
  };
}
const badge = (m) => (m.role === 'owner' || m.role === 'admin' ? ROLES[m.role] : m.acting ? '临时管理' : '');
function selfView(s) {
  const S = self, me = meIn(S), w = S.now, chief = S.members.find((m) => m.role === 'owner'), vote = voteOf(S), from = vote && S.members.find((m) => m.id === vote.by[0]);
  const last = S.chat.length ? S.chat[S.chat.length - 1].id : 0;
  return {
    kind: 'self', name: S.role === 'owner' ? '我的房间' : chief ? chief.name + ' 的房间' : '一起听的房间', song: songOf(w), link: S.link, why: S.why, owner: S.role === 'owner', away: S.away, busy, tab, side,
    state: S.away ? '房间挂着' : S.hold ? '你停在这里' : !S.me ? '正在进房' : !S.list.length ? '等人加歌' : S.done ? '放完了' : S.fail ? '等下一首' : '正在一起听',
    n: Math.max(1, S.members.length), people: S.members.map((m) => ({ id: m.id, name: m.name, me: m.id === S.me, badge: badge(m) })),
    tips: S.away ? [] : [S.finding && { t: '正在找' + S.finding, wait: true }, S.fail && { t: S.fail + '，等下一首', bad: true, again: true },
      S.hold && { t: S.hold === 'offline' ? '没连上，连上后会接着跟' : '只停了你自己，房间里继续放', follow: true }, me.acting && { t: '管理的人不在，现在由你管理' }].filter(Boolean),
    vote: vote && VOTES[vote.what] ? { what: vote.what, by: vote.by.length, need: vote.need, from: from && from.id !== S.me ? from.name : '', voted: vote.by.includes(S.me) } : null,
    boss: manages(S), can: S.can, perm: (S.state && S.state.perm) || 'all', mode: S.state ? S.state.mode : '', playing: !!(S.state && S.state.cur && S.state.cur.playing), size: S.list.length,
    last, fresh: S.chat.filter((m) => !m.sys && m.who !== S.me && m.id > (S.readTo || 0)).length, draft: S.drafts, marks: S.marks, rev: S.state ? S.state.lrev : 0, index: s.index,
  };
}
/** 内容真的变了才重画，不跟着每秒的检查闪 */
let floating = '';
function repaint() { signal(); const v = view(), j = JSON.stringify(v); float(v); if (j !== shown) { shown = j; nk.ui.refresh(); } }
/** 播放列表的标签上也亮一个灯，在听自己的列表时也看得到；live 让宿主在后台时别断网 */
function signal() {
  const r = room || self; if (!r || r.told === r.link) return;
  const link = r.link; r.told = link;
  run({ op: 'queueStatus', tone: link, text: LINKS[link], live: true }).then((x) => { if (!x.ok) r.told = ''; }, () => { r.told = ''; });
}
/** 悬浮窗：离开房间页以后还看得到状态、几个人、在放什么，点了回来 */
function float(v) {
  const f = v.idle ? null : { title: v.song ? v.song.title : v.name, cover: v.song ? v.song.cover : '', tone: v.link, status: LINKS[v.link], sub: v.n + ' 人', open: ROOM }, j = JSON.stringify(f);
  if (j !== floating) { floating = j; nk.ui.float(f); }
}

// ---------- 首页 ----------
function home(v) {
  const now = v.idle ? null : v, at = side || (now ? now.kind : v.oldNcm && !v.oldSelf ? 'ncm' : 'self'), kids = [];
  kids.push({ type: 'column', gap: 4, children: [{ type: 'tag', text: 'TOGETHER' }, text('一起听', { size: 30, weight: 800 })] });
  kids.push({ type: 'select', options: [{ value: 'self', label: '自建房间' }, { value: 'ncm', label: '网易云房间' }], value: at, action: 'side' }, { type: 'divider' });
  if (busy) kids.push(lamp('busy', '正在' + busy + '…'));
  if (now && now.kind === at) {
    kids.push({ type: 'item', key: 'now', cover: (now.song && now.song.cover) || '', icon: 'queue', title: now.name, sub: now.n + ' 人 · ' + (now.song ? '正在放 ' + now.song.title : now.state), tone: now.link, trailing: LINKS[now.link], action: 'open' });
  } else if (now) kids.push(tip('你在' + (at === 'self' ? '网易云房间' : '自建房间') + '里，在这边开房或进房会先离开那边', 'sub'));
  if (v.idle && v.notes[at]) kids.push(tip(v.notes[at], 'primary', ...(leftover && (leftover === 'self') === (at === 'self') ? [button('听自己的列表', 'mine')] : [])));
  return kids.concat(at === 'self' ? homeSelf(now) : homeNcm(now));
}
function homeSelf(now) {
  const server = nk.store.get('server') || '', old = !now && !!nk.store.get('self'), here = now && now.kind === 'self', kids = [];
  if (old) kids.push(row(button('回到上次的房间', 'resume', true, { kind: 'self' }), button('不用了', 'forget', false, { kind: 'self' })));
  if (!here && server) kids.push(row(button('开房间', 'createSelf', !old)));
  if (!here) kids.push(JOIN);
  kids.push({ type: 'item', icon: 'cloud', title: '中转服务', sub: server ? server.replace(/^https?:\/\//, '') : '还没填地址和口令，填好才能开房间；只进朋友的房间不用填', action: 'server' });
  return kids.concat(DIAG());
}
function homeNcm(now) {
  if (!peers().length) return [text(NEED, { tone: 'sub' }), row(button('插件中心', 'plugins', true))];
  const old = !now && !!nk.store.get('room'), here = now && now.kind === 'ncm', kids = [];
  if (old) kids.push(row(button('回到上次的房间', 'resume', true, { kind: 'ncm' }), button('不用了', 'forget', false, { kind: 'ncm' })));
  if (!here) kids.push(row(button('开房间', 'create', !old)), JOIN);
  return kids.concat(DIAG());
}
const JOIN = { type: 'input', label: '进朋友的房间', hint: '粘贴邀请链接', submit: '进房', action: 'join' };
const DIAG = () => (log.length || trail.length ? [row(button('复制排查信息', 'diag'))] : []);

// ---------- 房间页 ----------
const tabsOf = (v) => ['chat', 'list', 'people', 'more'].filter((k) => k !== 'chat' || (v.can && v.can.includes('chat')));
function roomPage(v, want) {
  const tabs = tabsOf(v), at = tabs.includes(want) ? want : tabs.includes(tab) ? tab : tabs[0];
  if (at === 'chat' && self) { self.readTo = v.last; v.fresh = 0; }
  const label = { chat: v.fresh ? ' ' + v.fresh : '', list: v.kind === 'self' ? ' ' + v.size : '', people: ' ' + v.n, more: '' };
  const head = [{ type: 'row', wrap: false, gap: 12, children: [
    { type: 'cover', url: (v.song && v.song.cover) || '', title: (v.song && v.song.title) || v.name, size: 44 },
    { type: 'column', grow: true, gap: 3, children: [text(v.name, { size: 18, weight: 800, lines: 1 }), { type: 'row', wrap: false, gap: 8, children: [lamp(v.link), text(v.n + ' 人 · ' + v.state, { size: 13, tone: 'sub', lines: 1 })] }] },
    ...(at === 'people' ? [] : [button('邀请', 'tab', true, { value: 'people' })]),
  ] }];
  if (busy) head.push(lamp('busy', '正在' + busy + '…'));
  if (v.link === 'bad') head.push(tip(v.why + '。歌照常放，连上后自动对齐', 'bad'));
  if (v.away) head.push(tip('你在听自己的列表，房间里继续放', 'sub', button('接着听房间', 'back', true)));
  for (const x of v.tips) head.push(x.wait ? lamp('busy', x.t) : tip(x.t, x.bad ? 'bad' : 'sub', ...(x.follow && !v.away ? [button('接着跟', 'follow', true)] : []), ...(x.again ? [button('再找一次', 'again')] : [])));
  if (v.vote) head.push(tip('投票' + VOTES[v.vote.what] + '：' + v.vote.by + '/' + v.vote.need + (v.vote.from ? '，' + v.vote.from + ' 发起' : ''), 'primary', ...(v.vote.voted ? [] : [button('同意' + VOTES[v.vote.what], 'vote', true, { what: v.vote.what })])));
  head.push({ type: 'select', options: tabs.map((k) => ({ value: k, label: TABS[k] + label[k] })), value: at, action: 'tab' });
  const body = { chat: chatTab, list: listTab, people: peopleTab, more: moreTab }[at](v);
  return Object.assign({ type: 'page', key: at, header: { type: 'column', gap: 10, children: head } }, body);
}
/** 聊天：只有自建房间有 */
function chatTab() {
  const lines = chatLines(self);
  return { stick: 'end', gap: 10, children: lines.length ? lines : [{ type: 'bubble', key: 'none', system: true, text: '还没有人说话' }], footer: { type: 'input', hint: '说点什么', max: 200, value: self.draft, rev: self.drafts, action: 'say' } };
}
const clock = (at) => { const d = new Date(at); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
/** 系统消息怎么说 */
function sysText(m) {
  const n = m.name || '有人';
  switch (m.sys) {
    case 'join': return n + ' 进来了'; case 'left': return n + ' 离开了';
    case 'acting': return '管理的人都不在，先由 ' + n + ' 管理';
    case 'perm': return n + (m.perm === 'role' ? ' 设成只有房主和管理员能控制' : ' 设成所有人都能控制');
    case 'role': return n + (m.role === 'admin' ? ' 成为管理员' : ' 不再是管理员');
    case 'vote': return n + ' 发起投票：' + (VOTES[m.what] || ''); case 'passed': return '投票通过：' + (VOTES[m.what] || '');
    default: return '';
  }
}
/** 同一个人断了又马上连上的不显示；隔了五分钟以上写一行时间 */
function chatLines(S) {
  const l = [], out = [];
  for (const m of S.chat) {
    const last = l[l.length - 1];
    if (m.sys === 'join' && last && last.sys === 'left' && last.who === m.who && m.at - last.at < 60000) { l.pop(); continue; }
    if (!m.sys || sysText(m)) l.push(m);
  }
  l.forEach((m, i) => {
    if (i === 0 || m.at - l[i - 1].at > 300000) out.push({ type: 'bubble', key: 't' + m.id, system: true, text: clock(m.at - S.skew) });
    out.push(m.sys ? { type: 'bubble', key: 'm' + m.id, system: true, text: sysText(m) } : { type: 'bubble', key: 'm' + m.id, name: m.name, mine: m.who === S.me, text: m.text });
  });
  return out;
}
/** 歌单：点歌、排序、移除都是宿主的那一套，行尾写着本机用哪个音源放 */
function listTab(v) {
  const kids = [], list = { type: 'queue', id: SLOT, source: true };
  if (v.kind === 'self') {
    const S = self, bad = {};
    S.list.forEach((x) => { const f = S.found.get(itemKey(x)); if (!f || !f.track) bad[S.mirror.length ? idIn(S, x) : trackOf(S, x).id] = !f || f.busy ? '待匹配' : '放不了'; });
    list.notes = bad;
    if (v.boss && v.mode) kids.push({ type: 'select', key: 'mode', options: Object.keys(MODES).filter((k) => k !== 'shuffle' || can(S, 'shuffle')).map((k) => ({ value: k, label: MODES[k] })), value: v.mode, action: 'mode' });
    if (!v.boss && can(S, 'vote')) kids.push(row(...['next', v.playing ? 'pause' : 'play'].filter((w) => !v.vote || v.vote.what !== w).map((w) => button('投票' + VOTES[w], 'vote', false, { what: w }))));
    kids.push(row(button('把我的列表加进来', 'addMine')));
    if (!v.size) kids.push(text('还没有歌，把你的列表加进来，或者在别处长按一首歌点「加入播放队列」', { tone: 'sub', size: 13 }));
  }
  if (v.kind === 'ncm') {
    kids.push(row(button('把我的列表加进来', 'addMine')));
  }
  return { children: kids.concat(list) };
}
const idIn = (S, x) => { const m = S.mirror.find((y) => y.k === x.k); return m ? m.id : trackOf(S, x).id; };
function peopleTab(v) {
  const kids = [row(button('复制邀请链接', 'copy', true), button('二维码', 'qr'), ...(v.kind === 'ncm' ? [button('私信邀请', 'invite')] : []))];
  v.people.forEach((p) => kids.push({ type: 'item', key: 'p' + p.id, cover: p.cover || '', icon: 'user', title: p.name + (p.me ? '（我）' : ''), trailing: p.badge }));
  if (v.n < 2) kids.push(text('等朋友进来', { tone: 'sub' }));
  if (v.kind === 'ncm') kids.push(text('双方同级，都可以控制播放、暂停、进度和列表', { tone: 'sub', size: 13 }));
  if (v.kind === 'self' && v.owner && v.can.includes('roles')) {
    kids.push({ type: 'select', label: '谁能控制', options: [{ value: 'all', label: '所有人' }, { value: 'role', label: '房主和管理员' }], value: v.perm, action: 'perm' });
    if (v.n > 1) kids.push(row(button('设管理员', 'admins')));
  }
  return { children: kids };
}
function moreTab(v) {
  const kids = [];
  if (!v.away) kids.push({ type: 'item', icon: 'queue', title: '听自己的列表', sub: '房间照样挂着，随时能回来', action: 'mine' });
  if (v.kind === 'self') kids.push(row({ type: 'button', text: '改名字', action: 'nick', input: { title: '在房间里叫什么', hint: meIn(self).name || '' } }));
  kids.push(row(button(v.owner ? '结束房间' : '退出房间', 'leave'), button('复制排查信息', 'diag')));
  return { children: kids };
}
function render(route) {
  const v = view(), [page, want] = String(route || '').split('/'); shown = JSON.stringify(v);
  if (page !== 'room') return { type: 'page', children: home(v) };
  if (!v.idle) return roomPage(v, want);
  // 人还在房间页上，房间没了
  const why = notes.self || notes.ncm;
  return { type: 'page', children: [text(why || '现在没有在房间里', { size: 16, weight: 700 }), row(...(leftover ? [button('听自己的列表', 'mine')] : []), button('回到一起听', 'home', true))] };
}

nk.registerFeature({
  // 设置 → 尝鲜功能里的开关（宿主 settings.labs）；打开后曲库里才有「一起听」，关掉时顺便退出房间
  settings: [{ section: 'labs', key: 'together', type: 'switch', title: '一起听', default: false, action: 'enable' }],
  entries: [{ id: 'home', title: '一起听', sub: '自建房间、网易云房间', icon: 'radio', route: '', visibleWhen: '$store.together' }],
  // 播放列表里只在进了房间以后多一个标签，里面只有房间的歌单
  queues: [{ id: SLOT, title: '一起听', route: '', visibleWhen: 'false' }],
  // 音源插件在私信里认出邀请时，宿主点了就调 onAction('join', { value: 链接 })
  opens: [{ id: 'join', visibleWhen: '$store.together' }],

  render: (ctx) => render(ctx && ctx.route),

  async onAction(a, p) {
    const val = p ? p.value : undefined;
    switch (a) {
      case 'enable': return val === false && (room || self) ? guard('退出', leaveAny) : { refresh: false };
      case 'plugins': return { open: 'plugins', refresh: false };
      case 'open': return { open: ROOM, refresh: false };
      case 'home': return { open: HOME, replace: true };
      case 'side': side = val === 'ncm' ? 'ncm' : 'self'; return {};
      case 'tab': if (TABS[val]) tab = val; return {};
      case 'create': return guard('开房', create);
      case 'createSelf': return guard('开房', createSelf);
      case 'server': return guard('连接', askServer);
      case 'join': return guard('进房', () => join(val));
      case 'resume': return guard('回到房间', p && p.kind === 'self' ? resumeSelf : resume);
      case 'forget': nk.store.set(p && p.kind === 'self' ? 'self' : 'room', null); return {};
      case 'leave': { const out = await guard(owner() ? '结束房间' : '退出', self ? leaveSelf : leave); return Object.assign(out, room || self ? {} : { open: HOME, replace: true }); }
      case 'mine': return room || self || leftover ? goMine() : {};
      case 'back': if (room || self) await run({ op: 'useQueue' }); return {};
      case 'follow': if (self) { self.hold = ''; self.at = ''; await pulse(); } if (room) { rejoin(room); await tick(); } return {};
      case 'copy': if (room || self) nk.ui.copy(self ? selfUrl() : inviteUrl()); return { refresh: false };
      case 'qr': if (room || self) nk.ui.qr.show(self ? selfUrl() : inviteUrl(), { title: '让朋友扫码进房' }).catch((e) => nk.log(String(e.message || e))); return { refresh: false };
      // 网易云房间
      case 'invite': return invite().catch((e) => ({ toast: '邀请没有发出去：' + (e.message || e) }));
      // 自建房间 / 网易云房间共用加歌
      case 'again': if (self && self.now) { self.found.delete(itemKey(self.now)); self.at = ''; await pulse(); } return {};
      case 'addMine': return guard('加歌', self ? addMine : addMineNcm);
      case 'vote': return self && p && VOTES[p.what] ? castVote(self, p.what) : {};
      case 'perm': return self && self.state && val !== self.state.perm && !tell(self, 'perm', { perm: val }) ? { toast: '还没连上，等一下再改' } : { refresh: false };
      case 'mode': return self && self.state && MODES[val] && val !== self.state.mode && !tell(self, 'mode', { mode: val }) ? { toast: '还没连上，等一下再改' } : { refresh: false };
      case 'admins': return setAdmins().catch((e) => ({ toast: String(e.message || e) }));
      case 'nick': { const n = String(val || '').trim().slice(0, 20); nk.store.set('nick', n || null); if (self) post(self, 'name', { name: n }); return {}; }
      case 'say': {
        const words = String(val || '').trim().slice(0, 200); if (!self || !words) return {};
        if (post(self, 'say', { text: words })) { self.draft = ''; self.saying = { id: opSeq, words }; return {}; }
        unsaid(self, words); return { toast: '还没连上，没发出去' };
      }
      case 'diag': nk.ui.copy(diag()); return { refresh: false };
      default: return {};
    }
  },

  async onLifecycle(e) {
    const gone = e.type === 'disable' || e.type === 'uninstall', moved = ['network', 'foreground', 'background'].includes(e.type);
    if (self) { if (gone) closeSelf(''); else if (moved) await wakeSelf(self, e); return; }
    if (!room) return;
    if (gone) { const r = room; closeRoom(''); await nk.bus.send(via, 'end', { roomId: r.roomId }); return; }
    if (moved) await wake(room, e);
  },
});

/** 排查信息：不带名字、地址、房间号、聊天内容 */
function diag() {
  const S = self, r = room, v = view(), s = v.idle ? {} : lite();
  const now = v.idle ? { idle: true, leftover, notes } : {
    kind: v.kind, state: v.state, link: v.link, why: v.why, owner: v.owner, away: v.away, tips: v.tips, users: v.n, open: s.open, playing: s.playing, loading: s.loading, ready: s.ready, index: s.index, position: s.position,
    ...(r ? { held: r.held, fails: r.fails } : { mode: v.mode, perm: v.perm, boss: v.boss, songs: v.size, chat: S.chat.length, skew: Math.round(S.skew), drift: S.drift, lag: Math.round(S.lag), loadMs: S.loadMs }),
  };
  return ['一起听 ' + VERSION + ' · NEKOPLAY ' + nk.host.version + ' · ' + nk.host.platform, '状态 ' + JSON.stringify(now)].concat('经过（UTC）', trail, '接口', log.map((x) => x.at + ' ' + x.line)).join('\n');
}
