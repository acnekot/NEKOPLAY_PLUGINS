# 一起听的中转服务

NEKOPLAY「一起听」插件的自建房间用它同步列表和进度。每个房间只记歌名、歌手、专辑、时长、封面地址和音源里的编号；
没有登录信息、播放地址、本机路径，歌也不从这里过，每台设备用自己的音源放。房间没人 30 分钟后自动删掉，不记日志。
聊天只放内存，留最近 50 条，不存盘。

不部署也能用网易云房间；自建房间是可选的。

## 部署到 Cloudflare（免费版够用）

要有一个 Cloudflare 账号，免费版不用绑卡。电脑上装好 Node.js 22，在这个目录里：

```sh
npm ci
npx wrangler login               # 打开浏览器登录自己的账号
npx wrangler deploy              # 部署，最后一行是服务地址
npx wrangler secret put ROOM_KEY # 设开房口令，至少 12 位，自己随便编一串长的
```

然后在 NEKOPLAY 里：曲库（电脑在侧栏）→ 一起听 → 自建房间 → 中转服务，填地址和口令。口令只有开房间的人要填，朋友只要邀请链接。

- **地址**：默认是 `https://nekoplay-together.你的子域.workers.dev`。有人反映 `workers.dev` 在中国大陆连不上；要给大陆的朋友用，稳妥些就在 Cloudflare 的 Workers → 这个服务 → 设置 → 域和路由 里绑一个自己的域名。
- **换口令**：再执行一次 `npx wrangler secret put ROOM_KEY`。换了以后，正开着的房间和旧邀请一起失效。
- **停用**：`npx wrangler delete`。
- **额度**：免费版每天 10 万次请求，UTC 零点（北京时间早上 8 点）重置。一个房间四个人听一整天大约用几千次。用完以后当天开不了房、连不上，插件会写明原因和恢复时间，不会扣费。

## 不用 Cloudflare

`room.js`、`timeline.js` 是全部规则，不依赖 Cloudflare；`worker.js` 只是把连接、存储、定时接进来。
换别的服务器时照着 `worker.js` 写一个外壳：连接、断开、收到消息分别调 `room.message`、`room.gone`，定时调 `room.sweep`，心跳收到 `ping` 回 `pong`。

## 协议（版本 1）

| 请求 | 作用 |
|---|---|
| `GET /v1/health` | `{ ok, v, can, ready }`，`ready` 是口令设了没有 |
| `POST /v1/rooms`，头 `Authorization: Bearer 口令` | 开房间，返回 `{ code, token }`；拿着 `token` 进房的是房主 |
| `GET /v1/rooms/房间号` | 房间还在不在 |
| 同一地址走 WebSocket | 进房 |

进房后先发 `{ t: 'hello', v: 1, name, token? }`，收到 `welcome`（自己是谁、令牌、列表、状态、成员、服务器时间）。之后：

- `{ t: 'time', c }` → `{ t: 'time', c, s }`：对时，取来回最快的一次。
- `{ t: 'do', id, op, … }`：`play`、`pause`、`seek { pos }`、`go { k, pos }`、`mode { mode }`、`add { items, after? }`、`del { ks }`、`set { base, items }`、`dur { k, ms }`、`name { name }`、`end`；
  `perm { perm: 'all' | 'role' }`、`role { who, role: 'admin' | 'member' }`（只有房主）、`vote { what: 'next' | 'pause' | 'play' }`、`say { text }`。`from` 写明是对着哪首歌操作的，房间已经换歌就不算。
- 做成了广播 `state` 或 `list`，没做成只回给自己 `{ t: 'no', re, why, message }`。
- 权限：`perm` 是 `role` 时，普通成员只能加歌、投票、聊天。能管的人都不在线时，来得最早的在线成员临时顶上（成员里带 `acting`），他们回来就还回去。
- 投票：在线人数过半就照做，45 秒没过、换了歌就作废。状态里的 `vote` 是 `{ what, by, need, until }`。
- 随机（`mode` 是 `shuffle`）：服务器把列表打乱一次，所有人同一个顺序；关掉时排回去。
- 聊天：`{ t: 'chat', m: { id, at, who, name, text } }`，系统消息带 `sys`（`join`、`left`、`acting`、`perm`、`role`、`vote`、`passed`）。
- 房间放到哪由 `timeline.js` 按时间算，自然放完换歌不发消息。

`can` 写着这版服务器会什么，插件照着它决定显示哪些功能；不认识的操作回 `unknown`，新插件配旧服务器也能用。
关闭码 `4000`–`4999` 表示别自动重连：`4001` 房间结束，`4004` 没有这个房间，`4008` 满了，`4009` 版本太旧。

## 测试

```sh
npm test   # 房间规则 + 本地模拟的 Cloudflare 环境，不用账号
```
