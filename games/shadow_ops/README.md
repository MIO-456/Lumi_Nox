# 暗影行动：肃清协议 / Shadow Ops: Purge Protocol

一个自包含的浏览器回合制潜行战术原型。前端是纯 HTML/JS（Canvas 渲染），
配套一个只用标准库的静态服务器，**不依赖 requirements.txt、不需要任何密钥或外部服务**。

- 网格地图 45 × 31 格，镜头跟随
- 每回合 3 AP：移动 / 开门 / 翻找 / 破译终端 / 安放炸药
- 视线遮挡、寻路、警戒值四档（常态 / 戒备 / 增援 / 猎杀）
- 任务目标由地图生成器随机布置，需要按 AP 预算规划路线
- **撤离规则：幸存者撤离** —— 活着的特工全都在撤离点上就算撤出来

## 运行

在仓库根目录执行：

```bash
python -m games.shadow_ops.server
```

然后打开 <http://localhost:8000/online.html> 游玩 —— 这是推荐的默认入口。
一个人建房也能直接开局，两个人（同一浏览器双标签，或用 Supabase 跨网络）才是完整玩法。

服务器写死了 8000 端口且带 `no-store` 头，方便边改边刷新；同一时间只能跑一份。

## 单机与联机

| 页面 | 模式 | 说明 |
|---|---|---|
| `online.html` | **默认入口** | 房主持有权威状态，客户端只发意图；单人可建房自娱 |
| `index.html` | 单机实验版 | 21×13 的早期小图，纯前端无网络依赖，只用来看地形与视线效果 |

`online.html` 的传输层按以下顺序选择：

1. `js/config.js` 里填了 Supabase 项目地址与 anon key → 此时才会去 CDN 拉 Supabase SDK，
   走 Supabase Realtime（可跨网络）
2. 没填（默认）→ 同源多开走 `BroadcastChannel`，即同一浏览器两个标签页
3. 浏览器不支持 `BroadcastChannel` → 联机入口当场报错并提示换浏览器，**不会**自动退回单机。
   单人房走的是同一条通道，所以这个条件下 `online.html` 建不了房；
   只想看地形与视线效果的话，打开 `index.html` 的单机实验版

因为 SDK 是按需加载的，`config.js` 空配置时即使屏蔽外网也能正常开同机局。

`js/config.js` 中的凭据默认留空，**请勿提交真实密钥**。公开演示建议用第 2 种模式。

### 席位与掉线

- 客端点「离开」或关页面时，会先给房主补一条离开消息，房主侧栏的席位立刻标成「掉线」，
  不用等心跳超时
- 结算时房主可以「托管卡住的席位」，按「行动完毕」处理并写进日志。
  托管**只对当前回合生效**，下一回合他正常行动就自动解除，不会被一直挂在掉线里
- 撤离要求活着的人全都在撤离点上。万一座位上有人确认回不来，剩下的人就永远撤不出去了，
  这种情况下房主可以点「结束本局」中止对局，再开一局；
  被确认离席的席位会在「再来一局」时释放，不会又挂回名单里让人接着等
- 用**原来的代号**重新加入即可拿回自己的席位（这一局内有效；已经被房主确认离席的席位，
  人真回来了也会自动撤回释放，不会在重开时被踢掉）

## 文件

```
shadow_ops/
├── online.html     联机入口（默认）
├── index.html      单机实验版入口
├── server.py       静态服务器（标准库，8000 端口）
└── js/
    ├── config.js   联机配置（默认空，填了才拉 SDK）
    ├── core.js     规则层：地图 / 视线 / 寻路 / 战斗数值
    ├── intro.js    开场与简报
    ├── net.js      传输层（BroadcastChannel / Supabase，按需加载）
    └── online.js   联机端主逻辑（房主权威 + 客户端意图）
```

## 接入游戏 Agent（插件）

`games/plugins/shadow_ops/` 是给通用游戏 Agent 宿主用的插件：有头浏览器里的规则继续由
`online.html` 房主权威结算，插件只用无头 Edge 起房，把 `start / status / observe / act /
receipt / stop` 的 JSON 协议翻译成页面操作。

- 两种玩法：`solo`（单人，一名 `lead`）和 `coop`（双人合作，`lead` + `partner`）
- 每个席位只能看到自己的位置、生命、行动点、任务进度、视野内的敌人和队友，以及当下合法动作
- 观众画面走回环 HTTP 地址（`view_url`），只显示公开局面和公开事件
- `act` 带 `revision` 和 `action_id`：过期版本和非法动作会被拒绝，同一 `action_id` 重发复用回执、不会重复扣 AP
- 验收默认用固定种子 31 的「破坏关键设备」关卡（单任务、目标明确）

观众画面展示可公开的地图、两名特工的位置与状态、任务、警戒和结算；未揭晓的敌人不会出现在页面上。

![暗影行动观众画面](docs/agent-viewer.png)

### 安装要求与启动检查

插件依赖：

- Python 3.11+ 与 `playwright` Python 包：`pip install playwright`
- Microsoft Edge（系统已安装的稳定版即可；插件会优先使用本机 Edge 路径，找不到时用 Playwright 的 `msedge` 通道；没有系统 Edge 时可执行 `python -m playwright install msedge`）
- 想先确认环境可用，在仓库根目录跑一次浏览器启动检查：

```bash
python -c "from playwright.sync_api import sync_playwright; p=sync_playwright().start(); b=p.chromium.launch(channel='msedge', headless=True); b.close(); p.stop(); print('playwright + msedge ok')"
```

启动检查通过后，再用下面的验收命令。插件起浏览器大约要几秒；如果 Playwright 或 Edge 缺失、
启动失败，`status` 会返回失败而不是一直卡在「浏览器启动中」，宿主会停止本局并释放已分配的
浏览器、驱动和监听端口。

在仓库根目录验收（真实模型需要 `LUMI_GAME_API_KEY` 或已在公开宿主里配置模型服务）：

```bash
python -m public_host.verify_game plugin_shadow_ops__solo --role Lumi --offline
python -m public_host.verify_game plugin_shadow_ops__coop --role Lumi --role Nox --offline
python -m public_host.verify_game plugin_shadow_ops__solo --role Lumi
python -m public_host.verify_game plugin_shadow_ops__coop --role Lumi --role Nox
```

## 边界

这里发布的是**可独立运行的原型**本身：没有打包后的二进制，不含构建脚本、
调试截图和开发期备份文件；AI 参与走上面的独立插件，不改动网页端接口。

## 许可

随本仓库以 MIT 发布。作者：Kiroto-Kirigaya。
