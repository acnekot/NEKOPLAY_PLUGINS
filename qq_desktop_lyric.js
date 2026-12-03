// @id qq_desktop_lyric
// @name 类 QQ 桌面歌词
// @type feature
// @version 1.0.0
// @api 4
// @minHost 0.7.1
// @permissions storage, overlay, tray, player.read, player.control
// @author NEKOPLAY
// @desc 类 QQ 音乐风格的桌面悬浮歌词：奇偶双行交错、八向缩放、鼠标移开全透明
// @details 纯歌词模式：偶数句固定左上、奇数句固定右下，非演唱槽预载下一句，末句清空另一槽
// @details 双语译文模式：有译文且开启「译」时，原文下方同步显示译文
// @details 鼠标移开时不绘制任何底板或工具栏，仅显示带描边歌词；移回后可切歌、微调偏移、锁定或八向缩放
// @details 完全基于 Plugin API v4 声明式浮窗与原生 60fps 数据绑定实现，无需修改软件本体

if (!nk.host.has || !nk.host.has('overlay.window')) {
  throw new Error('需要更新 NEKOPLAY：这个插件用到 Plugin API v4 声明式浮窗');
}

nk.registerFeature({
  overlays: [{
    id: 'qq',
    title: '类 QQ 桌面歌词',
    defaultSize: [860, 170],
    minSize: [460, 132],
    resizable: true,
    clickThroughWhenLocked: true,
    autoShowOnPlay: false,
    layout: {
      type: 'column',
      padding: 8,
      gap: 4,
      bgWhen: { cond: '$window.hovered && !$window.locked', color: '#AA14181F' },
      children: [
        {
          type: 'toolbar',
          visibleWhen: '$window.hovered && !$window.locked',
          items: [
            { label: '◀', action: 'player.prev' },
            { label: '▶/Ⅱ', action: 'player.toggle' },
            { label: '▶|', action: 'player.next' },
            { label: '译', activeWhen: '$store.showTr && $lyric.hasTranslation', action: 'toggleTr' },
            { label: '−.5', action: 'lyric.offset:-500' },
            { label: '+.5', action: 'lyric.offset:500' },
            { label: '锁', action: 'overlay.lock:qq' },
            { label: '×', action: 'overlay.hide:qq' },
          ],
        },
        {
          type: 'lyricLine',
          bind: '$lyric.slot(even)',
          align: 'start',
          size: 30,
          bold: true,
          stroke: true,
          karaoke: true,
          karaokeWordsOnly: true,
          color: '#FFFFFF',
          activeColor: '#31C27C',
        },
        {
          type: 'lyricLine',
          bind: '$lyric.slot(odd)',
          align: 'end',
          size: 30,
          bold: true,
          stroke: true,
          karaoke: true,
          karaokeWordsOnly: true,
          color: '#FFFFFF',
          activeColor: '#31C27C',
        },
        {
          type: 'lyricLine',
          bind: '$lyric.translation',
          align: 'center',
          size: 22,
          bold: false,
          stroke: true,
          karaoke: false,
          color: '#E6FFFFFF',
          visibleWhen: '$store.showTr && $lyric.hasTranslation',
        },
      ],
    },
  }],

  settings: [
    { section: 'lyric', key: 'toggle_overlay', type: 'action', title: '开关类 QQ 桌面歌词', desc: '置顶悬浮显示，解锁后支持八向缩放与拖动', action: 'overlay.toggle:qq' },
    { section: 'lyric', key: 'showTr', type: 'switch', title: '类 QQ 歌词显示译文', desc: '有译文时在双行下方显示翻译', default: true },
    { section: 'lyric', key: 'reset_overlay', type: 'action', title: '回正类 QQ 桌面歌词位置', desc: '恢复默认窗口大小并居中到屏幕下方', action: 'overlay.reset:qq' },
  ],

  tray: [
    { id: 'toggle_qq', title: '开关类 QQ 桌面歌词', action: 'overlay.toggle:qq' },
    { id: 'unlock_qq', title: '解锁类 QQ 桌面歌词', action: 'overlay.unlock:qq' },
    { id: 'reset_qq', title: '回正类 QQ 桌面歌词', action: 'overlay.reset:qq' },
  ],

  commands: [
    { id: 'toggle_qq', title: '开关类 QQ 桌面歌词', defaultHotkey: 'Ctrl+Alt+D', action: 'overlay.toggle:qq' },
    { id: 'lock_qq', title: '锁定 / 解锁类 QQ 桌面歌词', defaultHotkey: 'Ctrl+Alt+L', action: 'overlay.toggleLock:qq' },
  ],

  manifest() {
    return { api: 4, type: 'feature', name: '类 QQ 桌面歌词' };
  },

  render() {
    const showTr = nk.store.get('showTr') !== false;
    const st = nk.overlay ? nk.overlay.state('qq') : {};
    return {
      type: 'column', gap: 14, children: [
        { type: 'tag', text: 'QQ DESKTOP LYRIC · PLUGIN API V4' },
        { type: 'text', text: '类 QQ 桌面歌词', size: 22, weight: 800 },
        { type: 'text', text: '使用 Plugin API v4 声明式浮窗与原生 60fps 歌词数据绑定实现：奇偶双行交错、八向缩放、鼠标移开全透明。', size: 12, tone: 'sub' },
        {
          type: 'row', gap: 8, children: [
            { type: 'button', text: st.visible ? '隐藏浮窗' : '打开浮窗', primary: true, action: 'toggleOverlay' },
            { type: 'button', text: st.locked ? '解锁浮窗' : '锁定穿透', action: 'toggleLock' },
            { type: 'button', text: '回正位置', action: 'resetOverlay' },
          ],
        },
        { type: 'switch', label: '显示双语译文', sub: '有译文时在下方居中显示', value: showTr, action: 'toggleTr' },
      ],
    };
  },

  onAction(act) {
    if (act === 'toggleTr') {
      const next = nk.store.get('showTr') === false;
      nk.store.set('showTr', next);
      return { toast: next ? '已开启译文显示' : '已关闭译文显示' };
    }
    if (act === 'toggleOverlay') {
      nk.overlay.toggle('qq');
      return { toast: '已切换类 QQ 桌面歌词' };
    }
    if (act === 'toggleLock') {
      nk.overlay.lock('qq');
      return { toast: '已切换锁定状态' };
    }
    if (act === 'resetOverlay') {
      nk.overlay.reset('qq');
      return { toast: '已回正类 QQ 桌面歌词' };
    }
    return {};
  },
});
