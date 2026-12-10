// @id now_playing_card
// @name 正在播放小卡片
// @name:en Now Playing Card
// @name:ja 再生中カード
// @type feature
// @version 1.0.1
// @api 4
// @minHost 0.7.1
// @permissions storage, overlay
// @author NEKOPLAY
// @desc 置顶的小卡片显示正在播放的歌名、歌手和进度，按窗口大小自动换排版；也是 layout(ctx) 独立浮窗的最小示例
// @desc:en A small always-on-top card with the current song, artist and progress that rearranges itself to fit the window; also the smallest example of a standalone layout(ctx) overlay
// @desc:ja 再生中の曲名・アーティスト・進行状況を表示する最前面の小さなカード。ウィンドウの大きさに合わせてレイアウトが変わります。layout(ctx) 単独オーバーレイの最小サンプルでもあります
// @details 用法：设置 → 桌面 →「正在播放小卡片」右边的显示 / 隐藏按钮（0.7.1 上是「开关正在播放小卡片」一行）。解锁时可以拖动、八向缩放，鼠标移上去出现切歌按钮
// @details 窗口宽时横排（色条 + 歌名歌手 + 进度和按钮），窄时竖排；卡片和纯文字两种外观，强调色可跟随主题或自定义
// @details 不需要「读取播放状态」权限：歌名、歌手、进度都写成绑定，由本体直接绘制，插件脚本拿不到你在听什么
// @details 用 Plugin API v4 的 layout(ctx)、主题变量、实时值和设置项条件（when）实现，代码不到 150 行，可以当模板改
// @screenshots screenshots/now_playing_card-1.jpg

const has = (f) => !!(nk.host.has && nk.host.has(f));
if (!['overlay.window', 'overlay.layoutFn', 'view.box', 'view.style', 'view.live', 'settings.when', 'settings.color', 'settings.text'].every(has)) {
  throw new Error('需要更新 NEKOPLAY：这个插件用到 Plugin API v4 的 layout(ctx) 和画面节点');
}

const shadow = { color: '#000000AA', dx: 0, dy: 1, blur: 3 };
const CONTROLS_W = 120; // 三个按钮的宽度，横排时右侧一列也用这个宽度

function layout(ctx) {
  const s = ctx.settings || {};
  const accent = s.accentMode === 'custom' ? s.accent : '$accent';
  const card = s.look !== 'bare';
  const ink = card ? '$k' : '#FFFFFF';
  const sub = card ? '$s' : '#FFFFFFCC';
  const wide = ctx.w >= 300 && ctx.h <= 140;
  const text = (t, size, fill, extra) => Object.assign(
    { type: 'text', text: t, font: { size, weight: 700 }, fill, maxLines: 1, overflow: 'ellipsis' },
    card ? {} : { shadow }, extra || {},
  );

  const caption = s.label ? text(s.label, 10, accent, { font: { size: 10, weight: 800, family: 'mono' } }) : null;
  const title = text('{{$track.title}}', wide ? 16 : 14, ink, { font: { size: wide ? 16 : 14, weight: 800 } });
  const artist = text('{{$track.artist}}', 12, sub);
  const position = s.showPosition
    ? text({ live: 'position' }, 12, accent, { font: { size: 12, weight: 700, family: 'mono' }, align: wide ? 'end' : 'start' })
    : null;
  // 按钮字是白色（本体统一画法），垫一条深色圆角底，浅色主题的卡片上也看得清。
  // 播放 / 暂停用两个按钮各带 visibleWhen：$player.playing 由本体直接判断，不需要读取播放状态的权限
  const buttons = {
    type: 'box', h: 26, visibleWhen: '$window.hovered && !$window.locked',
    children: [
      { type: 'rect', w: CONTROLS_W, h: 26, radius: 13, fill: '#000000', alpha: 0.4 },
      {
        type: 'toolbar',
        items: [
          { label: '◀', action: 'player.prev' },
          { label: 'Ⅱ', action: 'player.toggle', visibleWhen: '$player.playing' },
          { label: '▶', action: 'player.toggle', visibleWhen: '!$player.playing' },
          { label: '▶|', action: 'player.next' },
        ],
      },
    ],
  };

  const info = { type: 'column', weight: 1, gap: 2, justify: 'center', children: [caption, title, artist].filter(Boolean) };
  const content = wide
    ? {
      type: 'row', w: ctx.w, h: ctx.h, padding: 12, gap: 12,
      children: [
        { type: 'rect', w: 4, h: Math.max(24, ctx.h - 36), radius: 2, fill: accent },
        info,
        // 列里的子节点默认占满列宽，所以横排里不加权重的列要给定宽度，否则会挤掉中间的歌名
        { type: 'column', w: CONTROLS_W, gap: 4, justify: 'center', children: [position, buttons].filter(Boolean) },
      ],
    }
    : {
      type: 'column', w: ctx.w, h: ctx.h, padding: 10, gap: 2, justify: 'center',
      children: [caption, title, artist, position, buttons].filter(Boolean),
    };

  if (!card) return content;
  // 卡片：底下垫一块圆角底板（跟随皮肤的面板色），内容叠在上面
  return {
    type: 'box', align: 'center',
    children: [
      { type: 'rect', w: ctx.w, h: ctx.h, radius: 12, fill: '$sheet', alpha: s.opacity == null ? 0.92 : s.opacity },
      content,
    ],
  };
}

nk.registerFeature({
  overlays: [{
    id: 'card', title: '正在播放小卡片',
    defaultSize: [360, 92], minSize: [200, 72], resizable: true,
    clickThroughWhenLocked: true, autoShowOnPlay: false,
    layout,
  }],

  settings: [
    // 新本体把 action 显示成按钮，文字按浮窗真实状态显示「显示 / 隐藏」（settings.button）；旧本体还是整行，标题里写明是开关
    { section: 'desktop', key: 'toggle', type: 'action', title: has('settings.button') ? '正在播放小卡片' : '开关正在播放小卡片', desc: '置顶显示歌名、歌手和进度；解锁时可以拖动和缩放', action: 'overlay.toggle:card' },
    { section: 'desktop', key: 'look', type: 'select', title: '小卡片外观',
      options: [{ value: 'card', label: '卡片' }, { value: 'bare', label: '只显示文字' }], default: 'card' },
    { section: 'desktop', key: 'opacity', type: 'slider', title: '卡片不透明度', min: 0.4, max: 1, step: 0.05, default: 0.92, when: { look: 'card' } },
    { section: 'desktop', key: 'accentMode', type: 'select', title: '小卡片强调色',
      options: [{ value: 'theme', label: '跟随主题' }, { value: 'custom', label: '自定义' }], default: 'theme' },
    { section: 'desktop', key: 'accent', type: 'color', title: '自定义强调色', desc: '#RRGGBB 或 #RRGGBBAA', default: '#FF5C8AFF', when: { accentMode: 'custom' } },
    { section: 'desktop', key: 'label', type: 'text', title: '小卡片标题', desc: '显示在歌名上方，留空不显示', maxLength: 24, default: 'NOW PLAYING' },
    { section: 'desktop', key: 'showPosition', type: 'switch', title: '小卡片显示播放进度', default: true },
    { section: 'desktop', key: 'lock', type: 'action', title: '锁定 / 解锁小卡片', desc: '锁定后鼠标点击会穿透到下面的窗口', action: 'overlay.toggleLock:card' },
    { section: 'desktop', key: 'reset', type: 'action', title: '回正小卡片位置', action: 'overlay.reset:card' },
  ],
});
