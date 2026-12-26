#!/usr/bin/env node
// 插件冒烟测试：在 Node 沙箱里加载每个插件（不联网），检查元信息、注册内容和 index.json；
// 画面插件的 layout(ctx) 会用多组 ctx 真正调用一遍，按本体的护栏检查返回的节点树（规范见本体仓库 docs/plugin-api-v4.md 第 5 节）。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const root = process.cwd();
const files = fs.readdirSync(root).filter((f) => f.endsWith('.js')).sort();
if (!files.length) throw new Error('No .js plugin files found');

const index = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'));
const byId = new Map((index.plugins || []).map((p) => [p.id, p]));

// 本体能力表：读本体仓库生成的 docs/plugin-features.json，不在这里手抄。
// 来源依次是：环境变量 NEKOPLAY_FEATURES（文件路径或网址）→ GitHub 上本体 main 分支 → 旁边目录里的本体仓库
const FEATURES_URL = 'https://raw.githubusercontent.com/acnekot/NEKOPLAY/main/docs/plugin-features.json';
async function loadHostFeatures() {
  const read = async (src) => /^https?:/.test(src)
    ? (await fetch(src, { signal: AbortSignal.timeout(15000) }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.text(); }))
    : fs.readFileSync(src, 'utf8');
  const env = process.env.NEKOPLAY_FEATURES;
  const tried = [];
  for (const src of env ? [env] : [FEATURES_URL, '../NEKOPLAY/docs/plugin-features.json', '../nekoplay/docs/plugin-features.json']) {
    try {
      const j = JSON.parse(await read(src));
      if (j.format !== 1 || !Array.isArray(j.base)) throw new Error('unknown format');
      return { j, src };
    } catch (e) { tried.push(`${src}: ${e.message}`); }
  }
  throw new Error(`Cannot load host features (set NEKOPLAY_FEATURES to a path or URL):\n  ${tried.join('\n  ')}`);
}
const { j: hostFeatures, src: featuresSrc } = await loadHostFeatures();
// 冒烟测试按桌面端跑：各平台都有的 + 桌面端会报出的
const HOST_FEATURES = [...hostFeatures.base, ...hostFeatures.conditional.filter((c) => c.platforms.includes('desktop')).map((c) => c.name)];
// v4 首版本体：只有声明式浮窗和静态节点树。用 nk.host.has() 探测的插件在这里要走得通，或者明确提示「需要更新」
const LEGACY_V4_FEATURES = hostFeatures.snapshots['v4-first'];
// 能力等级（features.levels）：没写的按 1 级；本体认得的全部能力名（含别的平台才有的）
const LEVELS = hostFeatures.levels || {};
const KNOWN = new Set([...hostFeatures.base, ...hostFeatures.conditional.map((c) => c.name)]);
const parseReq = (r) => { const m = /^(.+)@(\d+)$/.exec(String(r).trim()); return m ? [m[1], Number(m[2])] : [String(r).trim(), 1]; };
const levelOf = (features, name) => (features.includes(name) ? (LEVELS[name] ?? 1) : 0);
// 插件写的能力名（has 探测和 @requires）本体得认得、等级不能超过本体给的，否则是笔误或者要等本体更新
function checkFeatureName(file, what, req) {
  const [name, lv] = parseReq(req);
  if (!KNOWN.has(name)) throw new Error(`${file}: ${what} ${JSON.stringify(req)} is not a host feature`);
  if (lv > (LEVELS[name] ?? 1)) throw new Error(`${file}: ${what} ${req} is above host level ${LEVELS[name] ?? 1}`);
  return [name, lv];
}
console.log(`host features: ${HOST_FEATURES.length} from ${featuresSrc}`);

// ---------- 节点树护栏（与本体 PluginOverlayRuntime / 渲染器一致） ----------
const MAX_NODES = 200;
const MAX_DEPTH = 8;
const MAX_TEXT = 500;
const LAYOUT_BUDGET_MS = 50;
const NODE_TYPES = new Set(['column', 'row', 'box', 'text', 'rect', 'spacer', 'toolbar', 'lyricline']);
const THEME_TOKENS = new Set(['$accent', '$k', '$s', '$l1', '$l2', '$l3', '$bg', '$sheet', '$bad']);
const isColor = (c) => typeof c === 'string' && (THEME_TOKENS.has(c.trim()) || /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c.trim()));

function checkFill(where, v) {
  if (v == null) return;
  if (typeof v === 'string') { if (!isColor(v)) throw new Error(`${where}: invalid color ${JSON.stringify(v)}`); return; }
  if (typeof v !== 'object' || !Array.isArray(v.colors) || !v.colors.length) throw new Error(`${where}: fill must be a color or { colors: [...] }`);
  v.colors.forEach((c, i) => { if (!isColor(c)) throw new Error(`${where}.colors[${i}]: invalid color ${JSON.stringify(c)}`); });
  if (v.colors.length > 5) throw new Error(`${where}: at most 5 gradient colors`);
  if (v.gradient && !['vertical', 'horizontal'].includes(v.gradient)) throw new Error(`${where}: gradient must be vertical | horizontal`);
}

/** 返回节点数；不合法时抛错（本体会把这一帧作废，连续 3 次进入降级） */
function validateTree(where, rootNode) {
  if (!rootNode || typeof rootNode !== 'object' || Array.isArray(rootNode)) throw new Error(`${where}: layout must return a node object`);
  let count = 0;
  const walk = (node, depth, at) => {
    if (depth > MAX_DEPTH) throw new Error(`${at}: nesting deeper than ${MAX_DEPTH}`);
    if (++count > MAX_NODES) throw new Error(`${where}: more than ${MAX_NODES} nodes`);
    const type = String(node.type || '').toLowerCase();
    if (!NODE_TYPES.has(type)) throw new Error(`${at}: unknown node type ${JSON.stringify(node.type)}`);
    const t = node.text;
    if (typeof t === 'string' && t.length > MAX_TEXT) throw new Error(`${at}: text longer than ${MAX_TEXT}`);
    if (t != null && typeof t === 'object' && !['interlude', 'position'].includes(t.live)) throw new Error(`${at}: text object must be { live: 'interlude' | 'position' }`);
    for (const k of ['fill', 'color', 'bg']) if (type !== 'lyricline') checkFill(`${at}.${k}`, node[k]);
    if (node.bgWhen && type !== 'lyricline' && node.bgWhen.color) checkFill(`${at}.bgWhen.color`, node.bgWhen.color);
    if (node.stroke && typeof node.stroke === 'object') checkFill(`${at}.stroke.color`, node.stroke.color);
    if (node.shadow) checkFill(`${at}.shadow.color`, node.shadow.color);
    if (node.sweep) {
      const ln = node.sweep.line;
      if (!(ln === 'current' || Number.isInteger(ln))) throw new Error(`${at}.sweep.line must be a line index or 'current'`);
      checkFill(`${at}.sweep.fill`, node.sweep.fill);
      if (node.sweep.mode && !['auto', 'words', 'line'].includes(node.sweep.mode)) throw new Error(`${at}.sweep.mode must be auto | words | line`);
    }
    if (node.key != null && typeof node.key !== 'string') throw new Error(`${at}.key must be a string`);
    if (node.transition) {
      const kind = typeof node.transition === 'string' ? node.transition : node.transition.type;
      if (!['none', 'fade', 'slideUp'].includes(kind)) throw new Error(`${at}.transition must be none | fade | slideUp`);
      const ms = node.transition.ms;
      if (ms != null && !(ms >= 0 && ms <= 600)) throw new Error(`${at}.transition.ms must be 0–600`);
    }
    // 本体把字号夹在 10–72、字重夹在 100–900；插件自己按这个范围算行高，排出来才和画出来一致
    const size = node.font && node.font.size;
    if (size != null && !(size >= 10 && size <= 72)) throw new Error(`${at}.font.size ${size} is outside 10–72`);
    const weight = node.font && node.font.weight;
    if (weight != null && !(weight >= 100 && weight <= 900)) throw new Error(`${at}.font.weight ${weight} is outside 100–900`);
    if (node.children != null) {
      if (!Array.isArray(node.children)) throw new Error(`${at}.children must be an array`);
      node.children.forEach((c, i) => {
        if (c == null || typeof c !== 'object') throw new Error(`${at}.children[${i}] is not a node (filter out null / false before returning)`);
        walk(c, depth + 1, `${at}.children[${i}]`);
      });
    }
    if (type === 'toolbar') {
      (node.items || []).forEach((it, i) => {
        if (!it || typeof it.label !== 'string' || typeof it.action !== 'string') throw new Error(`${at}.items[${i}] needs label and action`);
        checkFill(`${at}.items[${i}].color`, it.color);
      });
    }
  };
  walk(rootNode, 1, where);
  return count;
}

// ---------- 设置项（规范 5.7） ----------
const SETTING_TYPES = new Set(['switch', 'slider', 'select', 'action', 'color', 'colors', 'text']);
const optValue = (o) => (o && typeof o === 'object' ? o.value : o);

function checkSettings(file, settings, features) {
  const keys = new Set(settings.map((st) => st.key || st.id));
  for (const st of settings) {
    const key = st.key || st.id;
    const at = `${file}: setting ${key}`;
    if (!st.section || !key || !st.title) throw new Error(`${file}: invalid setting entry`);
    const type = (st.type || 'switch').toLowerCase();
    if (!SETTING_TYPES.has(type)) throw new Error(`${at}: unknown type ${st.type}`);
    if (['color', 'colors', 'text'].includes(type) && !features.includes(type === 'text' ? 'settings.text' : 'settings.color')) {
      throw new Error(`${at}: type ${type} needs nk.host.has('${type === 'text' ? 'settings.text' : 'settings.color'}')`);
    }
    if (type === 'select') {
      if (!Array.isArray(st.options) || !st.options.length) throw new Error(`${at}: select needs options`);
      const values = st.options.map(optValue);
      if (values.some((v) => typeof v !== 'string' && typeof v !== 'number')) throw new Error(`${at}: option values must be strings or numbers`);
      if (st.default != null && !values.includes(st.default)) throw new Error(`${at}: default ${JSON.stringify(st.default)} is not one of the options`);
    }
    if (type === 'slider' && !((st.min ?? 0) < (st.max ?? 100))) throw new Error(`${at}: min must be less than max`);
    if (type === 'slider' && st.default != null && (st.default < (st.min ?? 0) || st.default > (st.max ?? 100))) throw new Error(`${at}: default out of range`);
    if (type === 'color' && st.default != null && !/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(st.default)) throw new Error(`${at}: default must be #RRGGBB or #RRGGBBAA`);
    if (type === 'colors') {
      const n = st.count ?? 5;
      if (n < 2 || n > 6) throw new Error(`${at}: count must be 2–6`);
      if (st.default != null && (!Array.isArray(st.default) || st.default.some((c) => !/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(c)))) throw new Error(`${at}: default must be an array of #RRGGBB(AA)`);
    }
    if (type === 'text' && (st.maxLength ?? 200) > 200) throw new Error(`${at}: maxLength is at most 200`);
    if (type === 'action' && !(st.action || key)) throw new Error(`${at}: action needs an action`);
    if (st.when != null) {
      if (!features.includes('settings.when')) throw new Error(`${at}: when needs nk.host.has('settings.when')`);
      if (typeof st.when !== 'object' || Array.isArray(st.when)) throw new Error(`${at}: when must be { key: value }`);
      for (const k of Object.keys(st.when)) if (!keys.has(k)) throw new Error(`${at}: when refers to unknown setting ${k}`);
    }
  }
}

/** 按本体 PluginExtV4.settingValue 的规则算出默认值，作为 ctx.settings */
function defaultSettings(settings) {
  const out = {};
  for (const st of settings) {
    const type = (st.type || 'switch').toLowerCase();
    const key = st.key || st.id;
    if (type === 'switch') out[key] = st.default === true;
    else if (type === 'slider') out[key] = Math.min(st.max ?? 100, Math.max(st.min ?? 0, st.default ?? st.min ?? 0));
    else if (type === 'select') out[key] = st.options.map(optValue).includes(st.default) ? st.default : optValue(st.options[0]);
    else if (type === 'color') out[key] = isColor(st.default) && !THEME_TOKENS.has(st.default) ? st.default : '#FFFFFFFF';
    else if (type === 'colors') out[key] = (st.default || []).filter((c) => isColor(c)).slice(0, st.count ?? 5);
    else if (type === 'text') out[key] = String(st.default ?? '').slice(0, st.maxLength ?? 200);
  }
  return out;
}

// ---------- layout(ctx) 用到的几组 ctx（规范 5.2） ----------
const LINES = [
  { text: '窗外的风吹过猫的耳朵', tr: "The wind outside brushes the cat's ears", t: 1200, hasWords: true },
  { text: '我们把夏天装进口袋', tr: 'We put the summer in our pockets', t: 5200, hasWords: true },
  { text: '路灯一盏一盏亮起来', tr: '', t: 9400, hasWords: false },
  { text: '回家的路不会太远', tr: "The way home won't be far", t: 13100, hasWords: false },
  { text: '', tr: '', t: 17800, hasWords: false },
  { text: 'La La La La La La La La La La La La La La La La 一直唱到天亮也不想停下来', tr: '', t: 24000, hasWords: true },
];
const TRACK = { id: 't1', title: '晚风与猫', artist: 'NEKOPLAY Demo', album: '示例专辑' };
function lineCtx(i) {
  const ln = LINES[i];
  if (!ln) return null;
  const next = LINES[i + 1];
  return { text: ln.text, tr: ln.tr, roma: '', t: ln.t, endT: next ? next.t : ln.t + 4000, hasWords: ln.hasWords };
}
const STATES = [
  { name: 'idle', playing: false, track: null, index: -1, total: 0, instrumental: true, fallback: 'NEKOPLAY' },
  { name: 'no-lyrics', playing: true, track: TRACK, index: -1, total: 0, instrumental: true },
  { name: 'before-first', playing: true, track: TRACK, index: -1, total: LINES.length, instrumental: true },
  ...LINES.map((_, i) => ({ name: `line-${i}`, playing: i % 2 === 0, track: TRACK, index: i, total: LINES.length, instrumental: !LINES[i].text })),
];
const SIZES = [[860, 170], [460, 132], [1600, 300], [2560, 600], [360, 92], [200, 72], [300, 220]];
const REASONS = ['init', 'line', 'track', 'settings', 'size', 'play', 'theme'];

function makeCtx(state, [w, h], settings, k) {
  const has = state.index >= 0;
  return {
    reason: REASONS[k % REASONS.length], w, h, platform: 'desktop', lang: 'zh-CN',
    theme: { dark: k % 2 === 0, accent: '#5580F7' },
    playing: state.playing, track: state.track, index: state.index, total: state.total,
    line: has ? lineCtx(state.index) : null, prev: has ? lineCtx(state.index - 1) : null, next: has ? lineCtx(state.index + 1) : null,
    hasTranslation: state.total > 0, instrumental: state.instrumental,
    settings, fallback: state.fallback || `${TRACK.title} - ${TRACK.artist}`,
  };
}

/** 把设置项的每个取值都试一遍（一次只改一项，其余用默认值），确保每种组合都能排版 */
function settingVariants(settings) {
  const base = defaultSettings(settings);
  const out = [base];
  for (const st of settings) {
    const key = st.key || st.id;
    const type = (st.type || 'switch').toLowerCase();
    const alts = type === 'switch' ? [!base[key]]
      : type === 'select' ? st.options.map(optValue)
        : type === 'slider' ? [st.min ?? 0, st.max ?? 100]
          : type === 'text' ? ['', 'x'.repeat(st.maxLength ?? 200)]
            : type === 'colors' ? [[]] : [];
    for (const v of alts) out.push({ ...base, [key]: v });
  }
  return out;
}

function checkLayoutFn(file, ov, settings) {
  let calls = 0; let maxMs = 0; let maxNodes = 0;
  for (const s of settingVariants(settings)) {
    for (const state of STATES) {
      for (const size of SIZES) {
        const ctx = makeCtx(state, size, JSON.parse(JSON.stringify(s)), calls);
        const where = `${file}: overlay ${ov.id} layout(ctx) [${state.name} ${size.join('x')}]`;
        const t0 = performance.now();
        let tree;
        try { tree = ov.layout(JSON.parse(JSON.stringify(ctx))); } catch (e) { throw new Error(`${where} threw: ${e.message}`); }
        if (tree && typeof tree.then === 'function') throw new Error(`${where}: layout(ctx) must return synchronously (no async)`);
        const ms = performance.now() - t0;
        // 本体按 JSON 传递节点树：函数、undefined 会被丢掉，先按同样方式序列化再检查
        const json = JSON.parse(JSON.stringify(tree ?? null));
        maxNodes = Math.max(maxNodes, validateTree(where, json));
        maxMs = Math.max(maxMs, ms);
        calls++;
      }
    }
  }
  if (maxMs > LAYOUT_BUDGET_MS) throw new Error(`${file}: overlay ${ov.id} layout(ctx) took ${maxMs.toFixed(1)}ms (> ${LAYOUT_BUDGET_MS}ms)`);
  return `${calls} layout calls, max ${maxNodes} nodes, max ${maxMs.toFixed(2)}ms`;
}

function checkOverlays(file, reg, features) {
  const notes = [];
  const settings = Array.isArray(reg.settings) ? reg.settings : [];
  for (const ov of reg.overlays) {
    if (!ov || !ov.id) throw new Error(`${file}: overlay without id`);
    if (ov.surface != null && !['', 'desklyric'].includes(ov.surface)) throw new Error(`${file}: overlay ${ov.id} has unknown surface ${ov.surface}`);
    if (ov.surface && !features.includes('overlay.surface')) throw new Error(`${file}: overlay ${ov.id} uses surface without nk.host.has('overlay.surface')`);
    for (const k of ['defaultSize', 'minSize']) {
      if (ov[k] != null && !(Array.isArray(ov[k]) && ov[k].length === 2 && ov[k].every((n) => Number.isFinite(n) && n > 0))) throw new Error(`${file}: overlay ${ov.id} ${k} must be [w, h]`);
    }
    if (typeof ov.layout === 'function') {
      if (!features.includes('overlay.layoutFn')) throw new Error(`${file}: overlay ${ov.id} uses layout(ctx) without nk.host.has('overlay.layoutFn')`);
      notes.push(`${ov.id}${ov.surface ? `@${ov.surface}` : ''}: ${checkLayoutFn(file, ov, settings)}`);
    } else if (ov.layout && typeof ov.layout === 'object') {
      notes.push(`${ov.id}: static ${validateTree(`${file}: overlay ${ov.id} layout`, ov.layout)} nodes`);
    } else {
      throw new Error(`${file}: overlay ${ov.id} needs layout (node object or function)`);
    }
  }
  return notes;
}

// ---------- 沙箱 ----------
function load(file, src, features) {
  const store = new Map();
  let reg = null;
  let regKind = null;
  const noop = () => {};
  const overlayState = { visible: false, locked: false };
  const nk = {
    http: async () => { throw new Error('Network disabled in CI smoke test'); },
    md5: () => 'd41d8cd98f00b204e9800998ecf8427e',
    md5Base64: () => 'd41d8cd98f00b204e9800998ecf8427e',
    aes: () => '',
    crypto: { sha1: () => '0'.repeat(40), sha256: () => '0'.repeat(64), hmac: () => '0'.repeat(64) },
    base64: { encode: (s) => Buffer.from(String(s)).toString('base64'), decode: (s) => Buffer.from(String(s), 'base64').toString('utf8') },
    store: {
      get: (k) => (store.has(String(k)) ? JSON.parse(store.get(String(k))) : null),
      set: (k, v) => { if (v === undefined || v === null) store.delete(String(k)); else store.set(String(k), JSON.stringify(v)); },
    },
    perms: { has: () => true },
    player: { state: () => ({ playing: false, position: 0, queueSize: 0 }), snapshot: () => ({ rev: 0, queueRev: 0, playing: false, loading: false, ready: false, index: -1, track: null, position: 0, duration: 0, queueSize: 0, queue: [], items: [] }), execute: async () => ({ ok: false, reason: 'empty' }), queue: () => [], play: noop, pause: noop, toggle: noop, next: noop, prev: noop, seek: noop, playTracks: noop, enqueue: noop },
    library: { playlists: () => [], likedIds: () => [], recent: () => [] },
    ui: { toast: noop, open: noop, openUrl: noop, refresh: noop, copy: noop },
    overlay: {
      show: () => { overlayState.visible = true; }, hide: () => { overlayState.visible = false; },
      toggle: () => { overlayState.visible = !overlayState.visible; }, lock: (_, v) => { overlayState.locked = v == null ? !overlayState.locked : !!v; },
      reset: noop, state: () => ({ ...overlayState }),
    },
    command: { run: noop },
    bus: { peers: () => [], send: async () => null },
    on: () => noop, off: noop,
    log: noop,
    register: (o) => { reg = o; regKind = 'source'; },
    registerFeature: (o) => { reg = o; regKind = 'feature'; },
    registerPage: (o) => { reg = o; regKind = 'page'; },
    registerMotion: (o) => { reg = o; regKind = 'motion'; },
    registerMeters: (o) => { reg = o; regKind = 'meter'; },
    // 首版 v4 本体没有等级：has('x@2') 自然是 false，也没有 level()
    host: features === LEGACY_V4_FEATURES
      ? { version: '0.7.1', platform: 'desktop', lang: 'zh-CN', api: 4, features, has: (f) => features.includes(f) }
      : {
          version: '0.7.1', platform: 'desktop', lang: 'zh-CN', api: 4, features,
          level: (f) => levelOf(features, String(f)),
          has: (f) => { const [n, lv] = parseReq(f); return /@\d+$/.test(String(f)) ? levelOf(features, n) >= lv : features.includes(String(f)); },
        },
  };
  const ctx = vm.createContext({ nk, console: { log: noop, warn: noop, error: noop } });
  vm.runInContext(src, ctx, { filename: file, timeout: 3000 });
  return { reg, regKind };
}

async function checkFeature(file, reg, features) {
  const fns = Object.keys(reg).filter((k) => typeof reg[k] === 'function');
  const notes = [];
  if (fns.includes('config')) {
    const cfg = await reg.config();
    if (!cfg || typeof cfg !== 'object') throw new Error(`${file}: config() must return object`);
  }
  if (Array.isArray(reg.settings)) checkSettings(file, reg.settings, features);
  if (Array.isArray(reg.overlays)) notes.push(...checkOverlays(file, reg, features));
  if (fns.includes('render')) {
    const tree = await reg.render({ hostVersion: '0.7.1', platform: 'desktop', lang: 'zh-CN', wide: true, landscape: false, playing: false, playlistCount: 0, recentCount: 0 });
    if (!tree || typeof tree !== 'object') throw new Error(`${file}: render() must return declarative node object`);
  }
  return notes;
}

let checked = 0;
for (const file of files) {
  const src = fs.readFileSync(path.join(root, file), 'utf8');
  const meta = {};
  for (const line of src.split(/\r?\n/).slice(0, 40)) {
    const m = line.match(/^\s*\/\/\s*@(\w+)\s+(.*?)\s*$/);
    if (m && !(m[1] in meta)) meta[m[1]] = m[2];
  }
  const stem = file.replace(/\.js$/, '');
  if (!meta.id || meta.id !== stem) throw new Error(`${file}: @id (${meta.id}) must match filename (${stem})`);
  if (!meta.name) throw new Error(`${file}: missing @name`);
  if (!/^\d+\.\d+\.\d+$/.test(meta.version || '')) throw new Error(`${file}: invalid semver @version (${meta.version})`);
  const api = Number(meta.api || 1);
  if (!Number.isInteger(api) || api < 1 || api > 4) throw new Error(`${file}: invalid @api (${meta.api})`);
  const type = (meta.type || 'source').toLowerCase();

  const entry = byId.get(meta.id);
  if (!entry) throw new Error(`${file}: missing from index.json`);
  if (entry.version !== meta.version) throw new Error(`${file}: index.json version mismatch (${entry.version} != ${meta.version})`);

  for (const m of src.matchAll(/nk\.host\.(?:has|level)\(\s*['"]([^'"]+)['"]/g)) checkFeatureName(file, 'nk.host probe', m[1]);
  const requires = (meta.requires || '').split(',').map((r) => r.trim()).filter(Boolean);
  if ((entry.requires || '') !== (meta.requires || '')) throw new Error(`${file}: index.json requires out of date (run gen-index.py)`);
  const unmet = requires.map((r) => checkFeatureName(file, '@requires', r)).filter(([n, lv]) => levelOf(HOST_FEATURES, n) < lv);
  if (unmet.length) {
    // 只在别的平台有的能力：桌面端本体会拒绝安装，这里没法跑
    console.log(`SKIP ${file.padEnd(21)} desktop lacks @requires ${unmet.map(([n, lv]) => (lv > 1 ? `${n}@${lv}` : n)).join(', ')}`);
    checked++;
    continue;
  }

  const { reg, regKind } = load(file, src, HOST_FEATURES);
  if (!reg || typeof reg !== 'object') throw new Error(`${file}: did not call nk.register*`);
  const fns = Object.keys(reg).filter((k) => typeof reg[k] === 'function');
  const notes = [];

  if (type === 'source') {
    if (!fns.includes('search') || !fns.includes('stream')) {
      throw new Error(`${file}: @type source must export search() and stream()`);
    }
  } else if (type === 'meter') {
    if (!Array.isArray(reg.meters) || !reg.meters.length || !Array.isArray(reg.presets) || !reg.presets.length) {
      throw new Error(`${file}: @type meter must declare non-empty meters[] and presets[]`);
    }
  } else if (type === 'motion') {
    if (!fns.includes('profile')) throw new Error(`${file}: @type motion must export profile()`);
    const prof = await reg.profile();
    if (!prof || typeof prof !== 'object' || !prof.name) throw new Error(`${file}: profile() must return object with name`);
  } else if (type === 'page') {
    if (!fns.includes('render')) throw new Error(`${file}: @type page must export render()`);
    const tree = await reg.render({ hostVersion: '0.7.1', platform: 'desktop', lang: 'zh-CN', wide: true, landscape: false, playing: false, playlistCount: 0, recentCount: 0 });
    if (!tree || typeof tree !== 'object') throw new Error(`${file}: render() must return declarative node object`);
  } else if (type === 'feature') {
    notes.push(...await checkFeature(file, reg, HOST_FEATURES));
    // v4 首版本体：探测不到新能力时要退回静态写法，或者明确提示需要更新
    if (Array.isArray(reg.overlays) && reg.overlays.length) {
      let legacy = null;
      try { legacy = load(file, src, LEGACY_V4_FEATURES).reg; } catch (e) {
        if (!/需要更新/.test(e.message)) throw new Error(`${file}: on a v4-first host it must fall back or say 需要更新, got: ${e.message}`);
        notes.push('first-v4 host: asks to update');
      }
      if (legacy) notes.push(...(await checkFeature(file, legacy, LEGACY_V4_FEATURES)).map((n) => `first-v4 host: ${n}`));
    }
  }
  console.log(`OK  ${file.padEnd(22)} api=${api} type=${type.padEnd(8)} reg=${regKind.padEnd(8)} v${meta.version} (${fns.length} exports)`);
  for (const n of notes) console.log(`      ${n}`);
  checked++;
}

if (checked !== (index.plugins || []).length) {
  throw new Error(`Plugin count mismatch: ${checked} files vs ${(index.plugins || []).length} in index.json`);
}
console.log(`ALL ${checked} PLUGINS PASSED SMOKE TEST`);
