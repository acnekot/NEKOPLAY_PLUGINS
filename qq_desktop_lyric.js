// @id qq_desktop_lyric
// @name 类 QQ 桌面歌词
// @name:en QQ-style Desktop Lyrics
// @name:ja QQ 風デスクトップ歌詞
// @type feature
// @version 2.0.0
// @api 4
// @minHost 0.7.1
// @permissions storage, overlay, tray, hotkeys, player.read, player.control
// @author NEKOPLAY
// @desc 类 QQ 音乐风格的桌面歌词样式：奇偶双行交错、渐变扫色、换句淡入，和经典样式共用同一个桌面歌词窗口
// @desc:en QQ Music style desktop lyrics: alternating two lines, gradient sweep and fade-in on line change; shares the desktop lyric window with the classic style
// @desc:ja QQ 音楽風のデスクトップ歌詞：2 行を交互に表示、グラデーションのワイプ、行の切り替えでフェードイン。クラシックスタイルと同じデスクトップ歌詞ウィンドウを使います
// @details 用法：设置 → 歌词，打开「桌面歌词」，在「桌面歌词样式」里选「类 QQ 音乐样式」。窗口位置、大小、锁定和托盘开关与经典样式共用
// @details 双行交错：偶数句固定在上行靠左、奇数句固定在下行靠右，当前句还没唱完，下一句已经在另一行等着；也可以切成单行居中
// @details 四套配色（经典绿、冰蓝、樱粉、琥珀），或自定义未唱 / 已唱渐变和描边；字体、粗细、字号可调；有译文时可在下方显示译文
// @details 两行同组自适应字号：长句放不下时两行一起缩小（最小 80%），再长才省略；间奏时显示倒计时圆点
// @details 鼠标移上去显示播放控制、译文开关、歌词偏移和锁定按钮，移开后只留带描边的歌词
// @details 全局快捷键（Windows，需要授予「全局快捷键」权限）：Ctrl+Alt+D 开关这个样式，Ctrl+Alt+L 锁定 / 解锁
// @details 用 Plugin API v4 的 layout(ctx) 和画面节点实现，不需要修改软件本体；旧版本体上自动退回独立浮窗
// @screenshots screenshots/qq_desktop_lyric-1.jpg, screenshots/qq_desktop_lyric-2.jpg

const has = (f) => !!(nk.host.has && nk.host.has(f));
if (!has('overlay.window')) {
  throw new Error('需要更新 NEKOPLAY：这个插件用到 Plugin API v4 声明式浮窗');
}
// 新本体：作为桌面歌词样式（规范 5.1）并用 layout(ctx) 排版（5.2）；只有声明式浮窗的旧本体退回独立浮窗 + 静态节点树
const DYNAMIC = ['overlay.surface', 'overlay.layoutFn', 'view.box', 'view.style', 'view.fit', 'view.sweep', 'view.live', 'view.transition', 'settings.when', 'settings.color']
  .every(has);

const PALETTES = {
  green: { idle: ['#FFFFFF', '#E3F6EA'], sung: ['#7CFFB2', '#2BD47D'], stroke: '#0B2A1ACC' },
  ice: { idle: ['#FFFFFF', '#DFF3FF'], sung: ['#8FD8FF', '#3A9BFF'], stroke: '#0A1B33CC' },
  sakura: { idle: ['#FFFFFF', '#FFE8F0'], sung: ['#FFB8D2', '#FF5C8A'], stroke: '#33101CCC' },
  amber: { idle: ['#FFFFFF', '#FFF2D9'], sung: ['#FFD98A', '#FFA21F'], stroke: '#2E1A00CC' },
};

function paletteOf(s) {
  if (s.palette !== 'custom') return PALETTES[s.palette] || PALETTES.green;
  const two = (v, d) => (Array.isArray(v) && v.length >= 2 ? v.slice(0, 2) : d);
  return { idle: two(s.idleColors, PALETTES.green.idle), sung: two(s.sungColors, PALETTES.green.sung), stroke: s.strokeColor || PALETTES.green.stroke };
}

const PAD = 6;   // 窗口内边距
const BAR = 28;  // 顶部一条：悬停时是工具栏，平时是间奏圆点；高度固定，歌词不会因为悬停上下跳
const LINE_H = 1.45;
const TR_RATIO = 0.58;
// 本体把字号夹在 10–72（规范 5.4），这里先夹好，行高按真实字号算
const fontSize = (n) => Math.max(10, Math.min(72, Math.round(n)));

/** 第 i 句只可能是当前句、下一句或上一句（双行交错里刚唱完的那句马上会被换掉） */
function lineAt(ctx, i) {
  if (i === ctx.index) return ctx.line;
  if (i === ctx.index + 1) return ctx.next;
  if (i === ctx.index - 1) return ctx.prev;
  return null;
}

function layout(ctx) {
  const s = ctx.settings || {};
  const pal = paletteOf(s);
  const rows = s.layoutMode === 'single' ? 1 : 2;
  const showTr = !!s.showTr && ctx.hasTranslation;
  // 高度按「歌词行 × 1.45 + 译文行 × 0.58 × 1.4」分给各行；宽窗口按宽度限制字号，字号滑块在放得下的范围内缩放
  const unit = rows * LINE_H + (showTr ? TR_RATIO * 1.4 : 0);
  const fitH = Math.max(12, (ctx.h - PAD * 2 - BAR) / unit);
  const size = fontSize(Math.min(fitH, Math.min(fitH, ctx.w / 16) * (s.scale || 1)));
  const slotH = Math.ceil(size * LINE_H);
  const weight = s.bold === false ? 600 : 800;

  const lyric = (i, align) => {
    const ln = lineAt(ctx, i);
    return {
      type: 'box', h: slotH, align: align === 'end' ? 'end' : align === 'center' ? 'center' : 'start',
      children: [{
        type: 'text', key: 'l' + i, transition: { type: 'fade', ms: 260 }, align,
        text: ln ? ln.text : '',
        font: { family: s.font || 'app', size, weight },
        fill: { gradient: 'vertical', colors: pal.idle },
        stroke: { color: pal.stroke, width: Math.max(1.5, Math.min(5, size * 0.09)) },
        sweep: { line: i, fill: { gradient: 'vertical', colors: pal.sung }, mode: s.sweepMode === 'auto' ? 'auto' : 'words' },
        fit: { group: 'main', min: 0.8 }, maxLines: 1, overflow: 'ellipsis',
      }],
    };
  };

  const toolbar = {
    type: 'toolbar', visibleWhen: '$window.hovered && !$window.locked',
    items: [
      { label: '◀', action: 'player.prev' },
      { label: ctx.playing ? 'Ⅱ' : '▶', action: 'player.toggle' },
      { label: '▶|', action: 'player.next' },
      { label: '译', action: 'toggleTr', activeWhen: s.showTr ? 'true' : 'false', enabledWhen: ctx.hasTranslation ? 'true' : 'false' },
      { label: '−.5', action: 'lyric.offset:-500' },
      { label: '+.5', action: 'lyric.offset:500' },
      { label: '锁', action: 'overlay.lock:qq' },
      { label: '×', action: 'overlay.hide:qq' },
    ],
  };
  const dots = {
    type: 'text', align: 'center', visibleWhen: '!$window.hovered || $window.locked',
    text: { live: 'interlude', format: 'dots', max: 3 }, font: { size: 11 }, fill: pal.sung[1],
  };
  const top = { type: 'box', h: BAR, align: 'center', children: [dots, toolbar] };

  let body;
  if (ctx.index < 0) {
    // 第一句之前、纯音乐或没有歌词：居中显示「歌名 - 歌手」
    body = [{
      type: 'box', h: slotH, align: 'center',
      children: [{
        type: 'text', key: 'fallback', transition: 'fade', align: 'center', text: ctx.fallback,
        font: { family: s.font || 'app', size: fontSize(size * 0.8), weight },
        fill: { gradient: 'vertical', colors: pal.idle }, stroke: { color: pal.stroke, width: 2 },
        fit: { group: 'main', min: 0.8 }, maxLines: 1, overflow: 'ellipsis',
      }],
    }];
  } else if (rows === 1) {
    body = [lyric(ctx.index, 'center')];
  } else {
    // 偶数句固定上行、奇数句固定下行：当前句和下一句交替占位
    const even = ctx.index % 2 === 0 ? ctx.index : ctx.index + 1;
    const odd = ctx.index % 2 === 1 ? ctx.index : ctx.index + 1;
    body = [lyric(even, 'start'), lyric(odd, 'end')];
  }
  if (showTr) {
    const trSize = fontSize(size * TR_RATIO);
    body.push({
      type: 'box', h: Math.ceil(trSize * 1.4), align: 'center',
      children: [{
        type: 'text', key: 't' + ctx.index, transition: 'fade', align: 'center',
        text: ctx.line ? ctx.line.tr : '',
        font: { family: s.font || 'app', size: trSize, weight: 600 },
        fill: pal.idle[0], alpha: 0.92, stroke: { color: pal.stroke, width: 1.5 },
        fit: { group: 'tr', min: 0.8 }, maxLines: 1, overflow: 'ellipsis',
      }],
    });
  }
  return {
    type: 'column', padding: PAD, gap: 0,
    bgWhen: { cond: '$window.hovered && !$window.locked', color: '#14181FAA' },
    children: [top, { type: 'column', weight: 1, justify: 'center', gap: 0, children: body }],
  };
}

const DYNAMIC_SETTINGS = [
  { section: 'lyric', key: 'layoutMode', type: 'select', title: '类 QQ 歌词排版', desc: '在「桌面歌词样式」里选中「类 QQ 音乐样式」后生效',
    options: [{ value: 'dual', label: '双行交错' }, { value: 'single', label: '单行居中' }], default: 'dual' },
  { section: 'lyric', key: 'showTr', type: 'switch', title: '类 QQ 歌词显示译文', desc: '有译文时在歌词下方居中显示', default: true },
  { section: 'lyric', key: 'palette', type: 'select', title: '类 QQ 歌词配色',
    options: [
      { value: 'green', label: '经典绿' }, { value: 'ice', label: '冰蓝' }, { value: 'sakura', label: '樱粉' },
      { value: 'amber', label: '琥珀' }, { value: 'custom', label: '自定义' },
    ], default: 'green' },
  { section: 'lyric', key: 'idleColors', type: 'colors', count: 2, title: '未唱部分（上 → 下渐变）', when: { palette: 'custom' }, default: ['#FFFFFF', '#E3F6EA'] },
  { section: 'lyric', key: 'sungColors', type: 'colors', count: 2, title: '已唱部分（上 → 下渐变）', when: { palette: 'custom' }, default: ['#7CFFB2', '#2BD47D'] },
  { section: 'lyric', key: 'strokeColor', type: 'color', title: '描边颜色', desc: '#RRGGBBAA，最后两位是不透明度', when: { palette: 'custom' }, default: '#0B2A1ACC' },
  { section: 'lyric', key: 'font', type: 'select', title: '类 QQ 歌词字体',
    options: [{ value: 'app', label: '跟随应用' }, { value: 'sans', label: '无衬线' }, { value: 'serif', label: '衬线' }, { value: 'mono', label: '等宽' }], default: 'app' },
  { section: 'lyric', key: 'bold', type: 'switch', title: '类 QQ 歌词粗体', default: true },
  { section: 'lyric', key: 'scale', type: 'slider', title: '类 QQ 歌词字号', desc: '在窗口放得下的范围内缩放', min: 0.8, max: 1.2, step: 0.05, default: 1 },
  { section: 'lyric', key: 'sweepMode', type: 'select', title: '没有逐字时间的歌词',
    options: [{ value: 'words', label: '整句高亮' }, { value: 'auto', label: '按时长匀速扫过' }], default: 'words' },
];

// ---------- 旧本体（只有声明式浮窗）：独立浮窗 + 静态节点树，和 1.x 一样 ----------

const STATIC_OVERLAY = {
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
      { type: 'lyricLine', bind: '$lyric.slot(even)', align: 'start', size: 30, bold: true, stroke: true, karaoke: true, karaokeWordsOnly: true, color: '#FFFFFF', activeColor: '#31C27C' },
      { type: 'lyricLine', bind: '$lyric.slot(odd)', align: 'end', size: 30, bold: true, stroke: true, karaoke: true, karaokeWordsOnly: true, color: '#FFFFFF', activeColor: '#31C27C' },
      {
        type: 'lyricLine', bind: '$lyric.translation', align: 'center', size: 22, bold: false, stroke: true, karaoke: false, color: '#E6FFFFFF',
        visibleWhen: '$store.showTr && $lyric.hasTranslation',
      },
    ],
  },
};

const STATIC_SETTINGS = [
  { section: 'lyric', key: 'toggle_overlay', type: 'action', title: '开关类 QQ 桌面歌词', desc: '置顶悬浮显示，解锁后支持八向缩放与拖动', action: 'overlay.toggle:qq' },
  { section: 'lyric', key: 'showTr', type: 'switch', title: '类 QQ 歌词显示译文', desc: '有译文时在双行下方显示翻译', default: true },
  { section: 'lyric', key: 'reset_overlay', type: 'action', title: '回正类 QQ 桌面歌词位置', desc: '恢复默认窗口大小并居中到屏幕下方', action: 'overlay.reset:qq' },
];

const STATIC_TRAY = [
  { id: 'toggle_qq', title: '开关类 QQ 桌面歌词', action: 'overlay.toggle:qq' },
  { id: 'unlock_qq', title: '解锁类 QQ 桌面歌词', action: 'overlay.unlock:qq' },
  { id: 'reset_qq', title: '回正类 QQ 桌面歌词', action: 'overlay.reset:qq' },
];

nk.registerFeature({
  overlays: [DYNAMIC
    ? { id: 'qq', surface: 'desklyric', title: '类 QQ 音乐样式', defaultSize: [860, 170], minSize: [460, 132], resizable: true, layout }
    : STATIC_OVERLAY],

  settings: DYNAMIC ? DYNAMIC_SETTINGS : STATIC_SETTINGS,

  // 新本体里桌面歌词的托盘开关由本体统一提供（规范 5.1），插件不再重复
  tray: DYNAMIC ? [] : STATIC_TRAY,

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
    const intro = DYNAMIC
      ? '桌面歌词样式：和经典样式共用同一个窗口。也可以在 设置 → 歌词 →「桌面歌词样式」里切换。'
      : '当前本体较旧，以独立浮窗显示；更新 NEKOPLAY 后会自动变成桌面歌词样式。';
    return {
      type: 'column', gap: 14, children: [
        { type: 'tag', text: 'QQ DESKTOP LYRIC · PLUGIN API V4' },
        { type: 'text', text: '类 QQ 桌面歌词', size: 22, weight: 800 },
        { type: 'text', text: intro, size: 12, tone: 'sub' },
        {
          type: 'row', gap: 8, children: [
            { type: 'button', text: st.visible ? '关闭' : (DYNAMIC ? '使用这个样式' : '打开浮窗'), primary: true, action: 'toggleOverlay' },
            { type: 'button', text: st.locked ? '解锁' : '锁定穿透', action: 'toggleLock' },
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
      return { toast: nk.overlay.state('qq').visible ? '已打开类 QQ 桌面歌词' : '已关闭类 QQ 桌面歌词' };
    }
    if (act === 'toggleLock') {
      nk.overlay.lock('qq');
      return { toast: nk.overlay.state('qq').locked ? '已锁定，鼠标可以穿透' : '已解锁' };
    }
    if (act === 'resetOverlay') {
      nk.overlay.reset('qq');
      return { toast: '已回正类 QQ 桌面歌词' };
    }
    return {};
  },
});
