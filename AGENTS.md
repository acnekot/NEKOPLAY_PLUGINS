# AGENTS.md：给接手 NEKOPLAY_PLUGINS 的 AI 看的规范

Claude、Gemini、Codex 等写代码的 AI 都按这份来。`CLAUDE.md` 和 `GEMINI.md` 只是指向这里，**规则只改这一份**。
插件头注释、注册入口和每个测试的用法以 [README.md](README.md) 为准；插件接口以本体仓库 [acnekot/NEKOPLAY](https://github.com/acnekot/NEKOPLAY) 的 `docs/plugin-api.md`、`docs/plugin-api-v4.md`、`docs/plugin-features.json` 为准。本体自己的规范在本体仓库的 `AGENTS.md`。

## 这是什么

- NEKOPLAY 官方插件的订阅仓库，MIT 协议。插件类型有音源 `source`、功能 `feature`、页面 `page`、动效 `motion`、仪表 `meter`
- 每个插件是根目录下的一个 `.js` 文件；`index.json` 是订阅列表，由 `gen-index.py` 生成
- 应用订阅的地址是 `main` 分支上的 `index.json`（直连失败退回 jsDelivr 镜像），**合进 `main` 就会推给所有订阅的用户**
- 和维护者沟通、提交说明、PR 标题和描述都用**简体中文**

## 目录

```
*.js                     插件本体（netease.js、qqmusic.js、listen_together.js …）
index.json               订阅列表（生成的，别手改）
gen-index.py             按插件头注释生成 index.json，带每个脚本的 SHA-256
smoke-test.mjs           沙箱冒烟测试：元信息、注册内容、index.json、画面插件的 layout(ctx)
*-test.mjs               各插件的假服务测试（不联网）
check-host-sync.mjs      核对 smoke-test.mjs 里的上限和本体一致
relay/                   自建一起听房间的中转服务（Cloudflare Worker），有自己的 npm 测试
screenshots/             插件详情页截图（@screenshots 引用）
```

## 改插件的规矩

- 头注释的写法见 README「插件开发与更新规范」。新插件用 `// @api 4`
- **改了脚本就升 `@version`**（语义化版本），然后跑 `python3 gen-index.py`，把更新后的 `index.json` 一起提交。CI 会重新生成并 `git diff --exit-code index.json`，没同步就红
- 用到本体新能力时：能用 `nk.host.has('能力名')` 探测、旧本体上能退回旧写法的就探测；没有它根本不能用的才写进 `@requires`。能力名和等级查本体的 `docs/plugin-features.json`。需要更新本体才能用时，同时写好 `@minHost`
- `@permissions` 只写真正用到的；访问固定的几个域名时写上 `@hosts`
- 插件里不要放账号、密钥；登录信息用 `nk.store` 存在用户本机
- 名字、简介、详情的英文、日文译文用 `@name:en`、`@desc:ja` 这类行写
- 加了新功能、改了已有功能，先在对应的假服务测试里补上。改了 `netease.js` 的，新功能要放进 `netease-route-test.mjs` 开头的读 / 改两张表：改数据的请求只能发一次，不能换接口重发

## 检查命令

CI（`.github/workflows/check.yml`）在每个 PR、推 `main`、每天定时都跑下面这些，**全过才算检查通过**：

```bash
for f in *.js; do node --check "$f"; done
node smoke-test.mjs
node listen-together-test.mjs
node self-room-test.mjs
node netease-test.mjs
node netease-route-test.mjs
node qqmusic-test.mjs
python3 gen-index.py && git diff --exit-code index.json
(cd relay && npm ci && npm test)
node check-host-sync.mjs                       # NEKOPLAY_DIR=../NEKOPLAY 读本地本体仓库
# 在本体真实的插件运行环境里装一遍（本体仓库放在旁边）
cd ../NEKOPLAY/desktop && NEKOPLAY_PLUGINS_DIR=../../NEKOPLAY_PLUGINS ./gradlew test --tests '*PluginRepoTest*'
```

本体仓库的检查也会拉这个仓库跑 `PluginRepoTest`：插件弄坏了，本体那边同样会红。

## 分支、提交和 PR

- 从 `main` 拉分支，**一个改动一个 PR**，检查全过才合，用 squash 合并；不要直接推 `main`
- PR 标题（也就是合并后的提交标题）：`插件名 版本号：用户能感觉到的变化`，一个 PR 改了几个插件就都列上，比如「网易云 2.6.0、QQ 音乐 1.13.1：私信看过的告诉网易云，官方号收进文件夹」
- PR 描述写清楚改了什么、为什么；没用真账号试过的要写明
- 本体要配合改接口时，本体和插件各开各的 PR，插件这边用 `nk.host.has()` 或 `@requires` / `@minHost` 保证旧本体上不出错

## Issue 和公开评论

- 看完 issue 先起草回复给维护者看，**维护者同意后才发**；草稿给出后，代码可以同时开工
- 在 GitHub 上发的任何评论、review 都要维护者先点头。草稿里不用感叹号

## 不碰的东西

- 网易云的会员支付接口
- 用共享 Cookie 之类的办法解锁会员（VIP）内容。插件只按服务对用户本人账号开放的权限取内容，不破解、不绕过付费、会员和试听限制
- 参考 AGPL 等开源项目时只参考功能，不抄代码
- `relay/` 的部署和绑域名由维护者自己做，CI 只在本地模拟的环境里测
