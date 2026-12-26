#!/usr/bin/env node
// 核对 smoke-test.mjs 里手抄的节点树护栏（节点数、嵌套深度、文字长度、layout 耗时）和本体 PluginOverlayRuntime.kt 是否一致。
// 能力列表不用核对：smoke-test.mjs 直接读本体的 docs/plugin-features.json。
// 本体源码来源：设置了 NEKOPLAY_DIR 就读本地仓库（按文件名找，挪了文件夹也找得到），否则从 GitHub main 分支拉取。
import fs from 'node:fs';
import path from 'node:path';

const HOST_RAW = 'https://raw.githubusercontent.com/acnekot/NEKOPLAY/main/';
const SRC = 'shared/src/cc/catsuki/nekoplay/';
const FILE = 'PluginOverlayRuntime.kt';

async function hostFile() {
  const dir = process.env.NEKOPLAY_DIR;
  if (dir) {
    const root = path.join(dir, SRC);
    const found = fs.readdirSync(root, { recursive: true }).filter((f) => path.basename(f) === FILE);
    if (found.length !== 1) throw new Error(`${root} 里应该正好有一个 ${FILE}，找到 ${found.length} 个`);
    return fs.readFileSync(path.join(root, found[0]), 'utf8');
  }
  // 插件相关的文件可能直接在根目录，也可能在 plugin/ 里
  for (const p of [FILE, `plugin/${FILE}`]) {
    const res = await fetch(HOST_RAW + SRC + p);
    if (res.ok) return res.text();
    if (res.status !== 404) throw new Error(`fetch ${p}: HTTP ${res.status}`);
  }
  throw new Error(`本体 main 分支里没找到 ${FILE}，可以设置 NEKOPLAY_DIR 改读本地仓库`);
}

function pick(text, re, what) {
  const m = text.match(re);
  if (!m) throw new Error(`cannot find ${what}`);
  return Number(m[1]);
}

const smoke = fs.readFileSync(new URL('./smoke-test.mjs', import.meta.url), 'utf8');
const runtime = await hostFile();

const limits = [
  ['MAX_NODES', /const val MAX_NODES = (\d+)/],
  ['MAX_DEPTH', /const val MAX_DEPTH = (\d+)/],
  ['MAX_TEXT', /const val MAX_TEXT_LEN = (\d+)/],
  ['LAYOUT_BUDGET_MS', /var timeoutMs: Long = (\d+)L/],
];
const errors = [];
for (const [name, re] of limits) {
  const host = pick(runtime, re, `${name} in ${FILE}`);
  const ours = pick(smoke, new RegExp(`const ${name} = (\\d+);`), `${name} in smoke-test.mjs`);
  if (host !== ours) errors.push(`${name}: smoke-test.mjs = ${ours}, 本体 = ${host}`);
}

if (errors.length) {
  console.error('smoke-test.mjs 和本体不一致，请同步：\n  ' + errors.join('\n  '));
  process.exit(1);
}
console.log(`HOST LIMITS IN SYNC (${limits.length} limits)`);
