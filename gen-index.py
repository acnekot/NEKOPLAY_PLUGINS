#!/usr/bin/env python3
"""按每个插件开头的 // @key value 生成 index.json（插件订阅列表）。改了插件版本号后跑一下。

详情页字段：
  // @details 一段介绍（可写多行，每行一段）
  // @screenshots screenshots/xxx-1.jpg, screenshots/xxx-2.jpg（相对本仓库根目录）
  // @name:en / @desc:ja / @details:zh-TW …（其它语言，写进 i18n）
"""
import hashlib, json, os, re
here = os.path.dirname(os.path.abspath(__file__))
items = []
for f in sorted(os.listdir(here)):
    if not f.endswith('.js'):
        continue
    meta, details, i18n = {}, [], {}
    for line in open(os.path.join(here, f), encoding='utf-8').read().splitlines()[:80]:
        m = re.match(r'^\s*//\s*@(\w+)(?::([A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})?))?\s+(.*?)\s*$', line)
        if not m:
            continue
        key, lang, val = m.group(1), m.group(2), m.group(3)
        if lang:
            # 多语言：@name:en / @desc:ja / @details:zh-TW（多行）→ index.json 的 i18n
            if key not in ('name', 'desc', 'details'):
                raise SystemExit(f'{f}: 只有 @name / @desc / @details 能带语言：@{key}:{lang}')
            d = i18n.setdefault(lang.lower(), {})
            d[key] = d[key] + '\n' + val if key == 'details' and key in d else d.get(key, val)
        elif key == 'details':
            details.append(val)
        else:
            meta.setdefault(key, val)
    if 'id' not in meta:
        continue
    meta.setdefault('type', 'source')
    it = {k: meta[k] for k in ('id', 'name', 'type', 'version', 'author', 'desc', 'minHost', 'permissions', 'requires') if k in meta} | {'url': f}
    # 脚本 SHA-256：客户端下载后核对，对不上拒绝安装（防镜像篡改 / 未同步）
    it['sha256'] = hashlib.sha256(open(os.path.join(here, f), 'rb').read()).hexdigest()
    if meta.get('api', '').isdigit():
        it['api'] = int(meta['api'])
    # @labs true：开关在 设置 → 尝鲜功能 里的插件，没装时那一页也列出来
    if meta.get('labs', '').lower() == 'true':
        it['labs'] = True
    # @replaces 旧插件：已经并进这个插件的，没装过的人在「发现」里看不到它们，装着的照样能更新
    old = [x.strip() for x in meta.get('replaces', '').split(',') if x.strip()]
    if old:
        it['replaces'] = old
    if details:
        it['details'] = '\n'.join(details)
    shots = [s.strip() for s in meta.get('screenshots', '').split(',') if s.strip()]
    for s in shots:
        if not s.startswith('http') and not os.path.exists(os.path.join(here, s)):
            raise SystemExit(f'{f}: 展示图不存在 {s}')
    if shots:
        it['screenshots'] = shots
    if i18n:
        it['i18n'] = dict(sorted(i18n.items()))
    items.append(it)
json.dump({'name': 'NEKOPLAY 官方插件', 'plugins': items}, open(os.path.join(here, 'index.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=2)
print(f'{len(items)} 个插件写入 index.json')
