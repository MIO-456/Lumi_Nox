# 暗影行动：肃清协议 / Shadow Ops: Purge Protocol

一个自包含的浏览器回合制潜行战术原型。前端是纯 HTML/JS（Canvas 渲染），
配套一个只用标准库的静态服务器，**不依赖 requirements.txt、不需要任何密钥或外部服务**。

- 网格地图 45 × 31 格，镜头跟随
- 每回合 3 AP：移动 / 开门 / 翻找 / 破译终端 / 安放炸药
- 视线遮挡、寻路、警戒值四档（常态 / 戒备 / 增援 / 猎杀）
- 任务目标由地图生成器随机布置，需要按 AP 预算规划路线

## 运行

在仓库根目录执行：

```bash
python -m games.shadow_ops.server
```

然后打开 <http://localhost:8000/index.html> 单机游玩。

服务器写死了 8000 端口且带 `no-store` 头，方便边改边刷新；同一时间只能跑一份。

## 单机与联机

| 页面 | 模式 | 说明 |
|---|---|---|
| `index.html` | 单机 | 纯前端，无任何网络依赖 |
| `online.html` | 多人 | 房主持有权威状态，客户端只发意图 |

`online.html` 的传输层是可选的，按以下顺序降级：

1. `js/config.js` 里填了 Supabase 项目地址与 anon key → 走 Supabase Realtime（可跨网络）
2. 否则同源多开 → 走 `BroadcastChannel`
3. 都不可用则退回单机

`js/config.js` 中的凭据默认留空，**请勿提交真实密钥**。公开演示建议只用前两种模式。

## 文件

```
shadow_ops/
├── index.html      单机入口
├── online.html     联机入口
├── server.py       静态服务器（标准库，8000 端口）
└── js/
    ├── config.js   联机配置（默认空）
    ├── core.js     规则层：地图 / 视线 / 寻路 / 战斗数值
    ├── intro.js    开场与简报
    ├── net.js      传输层（BroadcastChannel / 本机服务 / Supabase）
    └── online.js   联机端主逻辑（房主权威 + 客户端意图）
```

## 边界

这里发布的是**可独立运行的原型**本身：没有打包后的二进制，不含构建脚本、
调试截图和开发期备份文件，也没有接入 `minigames/contracts.py` 的 AI 决策接口。
如果后续要让 AI 参与对局，需要先和维护者确认最小接口，再补 bridge 与回归测试。

## 许可

随本仓库以 MIT 发布。作者：Kiroto-Kirigaya。
