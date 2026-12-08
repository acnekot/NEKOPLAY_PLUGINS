#!/usr/bin/env node
// 核对 smoke-test.mjs 里手抄的宿主常量和本体源码是否一致：能力列表（PluginBridge.FEATURES）和节点树护栏（PluginOverlayRuntime）。
// 本体源码来源：设置了 NEKOPLAY_DIR 就读本地仓库，否则从 GitHub main 分支拉取。
import fs from 'node:fs';
import path from 'node:path';

const HOST_RAW = 'https://raw.githubusercontent.com/acnekot/NEKOPLAY/main/';
const SRC = 'shared/src/cc/catsuki/nekoplay/';

async function hostFile(rel) {
  const dir = process.env.NEKOPLAY_DIR;
  if (dir) return fs.readFileSync(path.join(dir, rel), 'utf8');
  const res = await fetch(HOST_RAW + rel);
  if (!res.ok) throw new Error(`fetch ${rel}: HTTP ${res.status}`);
  return res.text();
}

const strings = (block) => [...block.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]);
function pick(text, re, what) {
  const m = text.match(re);
  if (!m) throw new Error(`cannot find ${what}`);
  return m[1];
}

const smoke = fs.readFileSync(new URL('./smoke-test.mjs', import.meta.url), 'utf8');
const bridge = await hostFile(SRC + 'PluginBridge.kt');
const runtime = await hostFile(SRC + 'PluginOverlayRuntime.kt');

const errors = [];
const hostFeatures = strings(pick(bridge, /val FEATURES = listOf\(([\s\S]*?)\n\s*\)/, 'PluginBridge.FEATURES'));
const smokeFeatures = strings(pick(smoke, /const HOST_FEATURES = \[([\s\S]*?)\];/, 'HOST_FEATURES in smoke-test.mjs'));
const missing = hostFeatures.filter((f) => !smokeFeatures.includes(f));
const extra = smokeFeatures.filter((f) => !hostFeatures.includes(f));
if (missing.length) errors.push(`HOST_FEATURES 缺少本体已有的能力: ${missing.join(', ')}`);
if (extra.length) errors.push(`HOST_FEATURES 多出本体没有的能力: ${extra.join(', ')}`);

const pairs = [
  ['MAX_NODES', /const val MAX_NODES = (\d+)/],
  ['MAX_DEPTH', /const val MAX_DEPTH = (\d+)/],
  ['MAX_TEXT', /const val MAX_TEXT_LEN = (\d+)/],
  ['LAYOUT_BUDGET_MS', /var timeoutMs: Long = (\d+)L/],
];
for (const [name, re] of pairs) {
  const host = Number(pick(runtime, re, `${name} in PluginOverlayRuntime.kt`));
  const ours = Number(pick(smoke, new RegExp(`const ${name} = (\\d+);`), `${name} in smoke-test.mjs`));
  if (host !== ours) errors.push(`${name}: smoke-test.mjs = ${ours}, 本体 = ${host}`);
}

if (errors.length) {
  console.error('smoke-test.mjs 和本体不一致，请同步：\n  ' + errors.join('\n  '));
  process.exit(1);
}
console.log(`HOST CONTRACT IN SYNC (${hostFeatures.length} features, ${pairs.length} limits)`);
