# NEKOPLAY Plugins

NEKOPLAY 官方插件订阅仓库（包含音源 `source`、功能扩展 `feature`、声明式页面 `page`、动效引擎 `motion` 与音频仪表 `meter` 插件），本仓库采用 **MIT License** 开源（详见 [LICENSE](LICENSE)）。

## 订阅地址

在 NEKOPLAY 的「插件中心 → 订阅管理」中已默认内置官方订阅；如需手动添加，可使用以下地址：

```text
https://raw.githubusercontent.com/acnekot/NEKOPLAY_PLUGINS/main/index.json
```

如直连不稳定，客户端会自动回退至 jsDelivr 镜像：

```text
https://cdn.jsdelivr.net/gh/acnekot/NEKOPLAY_PLUGINS@main/index.json
```

## 插件开发与更新规范

用 AI 写插件时，先让它读 [AGENTS.md](AGENTS.md)。

1. 每个插件为根目录下的单个 `.js` 文件，文件头需包含元信息注释：
   - `// @id <唯一标识>`
   - `// @name <显示名称>`
   - `// @type source | feature | page | motion | meter`（省略默认 `source`）
   - `// @feature <槽位名>`（`feature` 类型必填）
   - `// @version <语义化版本号>`
   - `// @minHost <最低宿主版本>`（可选，如 `0.6.8`）
   - `// @requires <能力列表>`（可选，如 `lan.serve, nk.bus@2`；没有就不能用的能力才写，本体缺了会拒绝安装。能力名和等级见本体 `docs/plugin-features.json`，「能力等级与 `@requires`」一节讲怎么用；能用 `nk.host.has()` 探测后退的就别写）
   - `// @permissions <权限列表>`（如 `network, storage, player.control, lyric`；只声明真正用到的，中 / 高风险权限安装时要用户确认，见本体仓库 `docs/plugin-api.md`「安全模型」）
   - `// @hosts <域名列表>`（可选，只访问这些域名时写上，安装确认框会显示，用户更放心）
   - `// @author <作者>`
   - `// @desc <简介>`
   - `// @name:en <英文名>`、`// @desc:ja <日文简介>`、`// @details:zh-TW <繁体详情>`（可选，其它语言的名字 / 简介 / 详情；本体按界面语言显示，没有就用原文，旧版本体会忽略这些行；`gen-index.py` 会写进 `index.json` 的 `i18n`）
   - `// @details <详情段落>`（可写多行，插件详情页逐段显示）
   - `// @screenshots screenshots/xxx-1.jpg, screenshots/xxx-2.jpg`（可选，相对本仓库根目录，建议 1600×1000）
   - `// @api 1 | 2 | 3 | 4`（新插件请用 4，接口说明见本体仓库 `docs/plugin-api.md`；浮窗、桌面歌词样式这类画面插件见 `docs/plugin-api-v4.md`）
   - `// @background true`（可选，常驻插件：App 启动时就运行，用于定时任务）
   - `// @replaces <旧插件 id>`（可选，旧插件已经并进这一个：没装过的人在「发现」里看不到旧的；旧的停用或删掉后，用它存过的歌改由这个插件播放）
   - `// @labs true`（可选，还在试的功能：开关写在 `labs` 设置分区，用户没装时「设置 → 尝鲜功能」里也会列出来）
2. 注册入口：音源插件使用 `nk.register({...})`，功能插件使用 `nk.registerFeature({...})`，页面插件使用 `nk.registerPage({...})`，动效插件使用 `nk.registerMotion({...})`，仪表插件使用 `nk.registerMeters({...})`。新能力先用 `nk.host.has('能力名')` 探测，旧版本体上退回旧写法或提示更新。
   - 画面插件可以参考 `now_playing_card.js`（独立浮窗的最小示例，不需要读取播放状态的权限）和 `qq_desktop_lyric.js`（桌面歌词样式）。
3. 修改脚本或版本号后，务必执行以下命令刷新订阅索引（会写入每个脚本的 SHA-256，客户端下载后核对）：

```bash
python3 gen-index.py
```

4. 提交前跑一遍冒烟测试（CI 也会跑）：在沙箱里加载每个插件，检查元信息、注册内容和 index.json；画面插件的 `layout(ctx)` 会按多种窗口大小、播放状态和设置组合真正调用，检查节点数、嵌套深度、颜色写法、字号范围和耗时，并模拟一遍 v4 首版本体，确认插件能退回旧写法或提示更新。

```bash
node smoke-test.mjs
```

   改了 `listen_together.js` 或 `netease.js` 里的一起听部分，再跑一遍两端联调（假的网易云服务加两台假播放器，不联网）：

```bash
node listen-together-test.mjs
node self-room-test.mjs              # 自建房间；SEEDS=200 多跑几轮随机操作
(cd relay && npm ci && npm test)     # 自建房间的中转服务，用法见 relay/README.md
```

   改了 `netease.js` 再跑下面两个（假服务，不联网）。新加的功能要放进 `netease-route-test.mjs` 开头的读 / 改两张表：改数据的只能发一次，不能换接口重发。

```bash
node netease-test.mjs
node netease-route-test.mjs
```

   改了 `qqmusic.js` 再跑这个（假服务，不联网，样本按公开资料写，没有真账号数据）：

```bash
node qqmusic-test.mjs
```

5. CI 还会拉本体仓库，把每个插件装进本体真实的插件运行环境（QuickJS + 本体接口）跑一遍：装得上、跑得起来、浮窗在播放中和空闲两种状态下都算得出合法节点树、`nk.host.has()` 探测的能力名和声明的权限名本体认得。本地跑法（本体仓库放在旁边）：

```bash
cd ../NEKOPLAY/desktop && NEKOPLAY_PLUGINS_DIR=../../NEKOPLAY_PLUGINS ./gradlew test --tests '*PluginRepoTest*'
```

6. `smoke-test.mjs` 里的节点数、嵌套深度等上限是从本体抄过来的，用下面的命令核对是否和本体一致（默认拉取本体 main 分支；设置 `NEKOPLAY_DIR` 可以改读本地本体仓库）：

```bash
node check-host-sync.mjs
NEKOPLAY_DIR=../NEKOPLAY node check-host-sync.mjs
```

以上检查 CI 每次提交和每天定时都会跑，也可以在 Actions 里手动运行。

## 许可与免责声明

本仓库内的插件脚本按 MIT 协议开源，与 NEKOPLAY 主程序相互独立；脚本仅用于演示 NEKOPLAY 插件接口规范，不隶属于任何第三方服务，亦不提供任何音频文件的托管或分发。
