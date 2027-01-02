// @id later
// @name 稍后再听
// @name:en Listen Later
// @name:ja あとで聴く
// @type feature
// @version 1.2.0
// @api 4
// @minHost 0.7.1
// @permissions storage, player.control
// @author NEKOPLAY
// @desc 把歌收进「稍后再听」，攒着一起播
// @desc:en Save songs to Listen Later and play them all together
// @desc:ja 曲を「あとで聴く」に入れて、まとめて再生
// @details 任意曲目的菜单（列表里长按、播放页「更多」）多出「稍后再听」，点一下就收进清单
// @details 侧栏（手机在曲库页）有「稍后再听」入口：点一首从这首开始播，或者全部播放、随机播放
// @details 可选「听完自动移出」：清单里的歌播完一首就从清单删掉一首
// @details 只用插件接口 v4 实现（入口、菜单动作、设置挂载、曲目列表、切歌监听），不需要更新本体

// 旧版本体没有插件接口 v3（入口、菜单动作、播放控制），直接报错，导入时会提示更新
if (!nk.host.has || !nk.host.has('actions.track')) throw new Error('需要更新 NEKOPLAY：这个插件用到插件接口 v3');

/* 清单里存的是宿主给的曲目（宿主 id），播放时原样交回 nk.player.playTracks */
const MAX = 500;
const PAGE = 50;
const load = () => nk.store.get('list') || [];
const save = (l) => nk.store.set('list', l.slice(0, MAX));
const opt = () => Object.assign({ autoRemove: false }, nk.store.get('opt') || {});
let editing = false;
let editLimit = PAGE;
let last = null; // 上一首正在放的歌 { id, dur, listenedMs, playing, since }（用于「听完自动移出」）

function add(t) {
  if (!t || !t.id) return { toast: '这首歌不能加入' };
  const l = load();
  if (l.some(x => x.id === t.id)) return { toast: '「' + t.title + '」已经在清单里了' };
  const item = { id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration, cover: t.cover };
  if (Array.isArray(t.artists) && t.artists.length) item.artists = t.artists;
  if (t.albumId) item.albumId = t.albumId;
  if (t.src) item.src = t.src;
  if (t.vip) item.vip = true;
  if (t.source) item.source = t.source;
  l.unshift(item);
  save(l);
  return { toast: '已加入「稍后再听」（共 ' + l.length + ' 首）' };
}

function header(l) {
  return { type: 'column', gap: 6, children: [
    { type: 'tag', text: 'LATER' },
    { type: 'text', text: '稍后再听', size: 28, weight: 800 },
    { type: 'text', text: l.length ? l.length + ' 首 · 在任意曲目的菜单里点「稍后再听」继续添加' : '还没有歌。在任意曲目的菜单里点「稍后再听」，歌就会出现在这里。', tone: 'sub', size: 13 },
  ] };
}

nk.registerFeature({
  entries: [{ id: 'later', title: '稍后再听', icon: 'clock', where: ['nav'] }],
  actions: [{ id: 'add', title: '稍后再听' }],
  settings: [
    { section: 'play', key: 'autoRemove', type: 'switch', title: '稍后再听 · 听完自动移出', desc: '清单里的歌放完一首自动从清单移除', default: false, action: 'autoRemove' },
  ],

  render() {
    const l = load();
    const o = opt();
    const kids = [header(l)];
    if (l.length) {
      kids.push({ type: 'row', gap: 8, children: [
        { type: 'button', text: '全部播放', primary: true, action: 'play' },
        { type: 'button', text: '随机播放', action: 'shuffle' },
        { type: 'button', text: editing ? '完成' : '整理', action: 'edit' },
      ] });
      if (editing) {
        const shown = l.slice(0, editLimit);
        kids.push({ type: 'column', gap: 0, children: shown.map(t => ({
          type: 'item', title: t.title, sub: t.artist, cover: t.cover, trailing: '移出', action: 'remove', payload: { id: t.id },
        })) });
        if (l.length > editLimit) {
          kids.push({ type: 'button', text: '显示更多（剩余 ' + (l.length - editLimit) + ' 首）', action: 'more' });
        }
        kids.push({ type: 'button', text: '清空清单', action: 'clear' });
      } else {
        kids.push({ type: 'tracks', tracks: l });
      }
    }
    kids.push({ type: 'divider' });
    kids.push({ type: 'switch', label: '听完自动移出', sub: '清单里的歌放完一首，就把它从清单里删掉', value: o.autoRemove, action: 'autoRemove' });
    return { type: 'column', gap: 16, children: kids };
  },

  async onAction(a, p) {
    p = p || {};
    if (a === 'add') return Object.assign(add(p.track), { refresh: false });
    const l = load();
    if (a === 'play' || a === 'shuffle') {
      if (!l.length) return { toast: '清单是空的' };
      nk.player.playTracks(l, 0, a === 'shuffle');
      return { toast: a === 'shuffle' ? '随机播放「稍后再听」' : '开始播放「稍后再听」', refresh: false };
    }
    if (a === 'edit') { editing = !editing; editLimit = PAGE; return {}; }
    if (a === 'more') { editLimit += PAGE; return {}; }
    if (a === 'remove') { save(l.filter(t => t.id !== p.id)); return {}; }
    if (a === 'clear') { save([]); editing = false; editLimit = PAGE; return { toast: '已清空' }; }
    if (a === 'autoRemove') {
      const v = !!p.value;
      nk.store.set('opt', Object.assign(opt(), { autoRemove: v }));
      nk.store.set('autoRemove', v);
      return { refresh: false };
    }
    return {};
  },

  onPlayState(playing) {
    if (!last) return;
    const now = Date.now();
    if (last.playing && last.since) last.listenedMs += Math.max(0, now - last.since);
    last.playing = !!playing;
    last.since = last.playing ? now : 0;
  },

  onTrackChange(t) {
    const prev = last;
    const now = Date.now();
    const st = (nk.player && typeof nk.player.state === 'function') ? nk.player.state() : null;
    const playing = st ? !!st.playing : true;
    last = t && t.id ? { id: t.id, dur: Number(t.duration) || 0, listenedMs: 0, playing, since: playing ? now : 0 } : null;
    if (!prev || prev.id === (last && last.id) || !opt().autoRemove) return;
    if (prev.playing && prev.since) prev.listenedMs += Math.max(0, now - prev.since);
    // 至少播放过 30 秒或达到曲长的一半（短曲目至少 3 秒），防止手动快速切歌误删
    const needMs = prev.dur > 0 ? Math.min(30000, Math.max(3000, Math.floor(prev.dur * 0.5))) : 30000;
    if (prev.listenedMs < needMs) return;
    const l = load();
    if (l.some(x => x.id === prev.id)) { save(l.filter(x => x.id !== prev.id)); nk.ui.refresh(); }
  },
});
