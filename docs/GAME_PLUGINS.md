# 新游戏接入 · 游戏插件 v1

> **何时读**：要让一个或两个主播角色自主操作新游戏，准备贡献或验收插件。
> **复核**：插件协议、公开宿主或验收命令变化时。

维护者提供通用游戏 Agent、公开运行台、统一验收命令，并负责正式中控、角色解说、语音和 OBS。贡献者决定游戏支持哪些玩法，接上真实的游戏状态和操作，最后用公开宿主让真实模型自己玩到结算。游戏较长时，可以选一个有明确结束条件的代表关卡，事前说明目标，由真实游戏状态确认达成并返回结果。

## 1. 声明游戏和席位

在 `games/plugins/<game_id>/plugin.json` 声明启动命令、游戏规则和玩法。每个玩法在宿主里是一个游戏环节。下面是运行时自带的参考游戏，它有原生规则、真实状态和观众画面。[值班信箱插件](../games/plugins/mail_relay/plugin.json)

```json
{
  "protocol": 1,
  "id": "mail_relay",
  "name": "值班信箱",
  "command": ["python", "game.py"],
  "rules": "到桌边拿自己的信，再回信箱投递。每回合 2 AP，双方准备后结算回合。",
  "modes": [
    {"id": "solo", "name": "单人", "kind": "solo", "seats": ["scout"]},
    {"id": "coop", "name": "双人合作", "kind": "coop", "seats": ["scout", "partner"]}
  ]
}
```

`solo` 有一个席位，`coop` 和 `duel` 各有两个。`id` 和席位使用最多 32 位的小写字母、数字和下划线，以字母开头。`rules` 给决策模型与玩法有关的目标、限制和操作说明。活动 ID 由宿主生成，例如 `plugin_mail_relay__coop`。宿主按本场角色顺序绑定席位，单人模式可以指定操作者。双人模式由游戏通过 `active_slots` 决定谁能动，包括轮流行动和同一回合两席各自行动。

宿主从插件目录执行 `command`。`python` 使用宿主的 Python，`node` 等解释器从系统 `PATH` 查找。命令会执行本机代码，请先审查插件源码及其依赖，再将其加入宿主目录。子进程收到启动所需的系统环境和插件 SDK 路径，模型密钥由宿主持有。

## 2. 把 Agent 接到真实游戏

插件进程在标准输入、标准输出间逐行交换 UTF-8 JSON。标准输出保留给协议。每条请求有 `protocol`、请求编号 `id`、本局 `session_id`、操作 `op` 和对象 `data`。响应回显 `id` 和 `session_id`，成功时带 `ok: true` 和对象 `data`，失败时带 `ok: false` 和简明 `error`。插件可直接实现该协议，也可用 [Python SDK](../minigames/plugins/sdk.py) 分发请求。已有网页游戏可以保留 UI 和规则，由 Node 或 Python 子进程桥接原有的权威房主或服务。

```json
{"protocol":1,"id":12,"session_id":"game-1","op":"act","data":{"slot":"scout","revision":4,"action":"deliver","action_id":"turn-12"}}
{"id":12,"session_id":"game-1","ok":true,"data":{"action_id":"turn-12","status":"applied","revision":5}}
```

| 操作 | `data` 入参 | `data` 返回 |
|---|---|---|
| `start` | `mode` 是玩法 ID，`seed` 可选 | `view_url` 是本局观众画面的回环 HTTP 地址，例如 `http://127.0.0.1:9123/`。 |
| `status` | `{}` | `revision` 是递增的非负整数。`active_slots` 列出当下能行动的席位。`public_state` 是公开局面，`facts` 是可公开的已确认事件。进行中 `result` 为 `null`。 |
| `observe` | `slot` | `revision`、该席位能看到的 `state`，以及 `actions`。每项有唯一 `id`（最多 160 字）和具体 `description`。 |
| `act` | `slot`、`revision`、动作 ID `action`、请求去重 ID `action_id` | 回显 `action_id`，返回 `status` 和 `revision`。`status` 支持 `applied`、`rejected`、`pending`。拒绝可附 `reason`。 |
| `receipt` | `action_id` | 与 `act` 一致。仍在等待时返回 `pending`，完成后能查到相同的最终回执。 |
| `stop` | `{}` | 游戏进程确认保存或清理完成后返回 `{"closed":true}`，随后退出。可重试的关闭需继续由同一局处理。 |

游戏执行动作前校验局、席位、状态版本和合法动作。生效后的版本必须高于请求版本。相同 `action_id` 和内容重发时复用回执，同一 ID 内容冲突时拒绝。变更合法动作、视野或结果的操作应更新 `revision`。单次操作要在 4 秒内回应，`stop` 要在 3 秒内回应。用 `pending` 表示「Lumi 已准备，等 Nox」之类的等待，宿主会继续服务其余已放行的席位。回执一直未确认时宿主停局并保留执行未知的结果。原生规则应在真正修改状态时再次检查版本，防止手动操作或后台线程抢先更新。

`facts` 每项写 `sequence`、`text`，可带公开的发起席 `slot`。每局按数字 `sequence` 递增，单次最多返回 32 条。`text` 写观众能知道的已确认事实，例如「拿到了自己的信。」。结算时清空 `active_slots`，并返回 `result`，包含 `outcome`（`win`、`loss`、`draw` 或 `aborted`）和公开的 `summary`。`win` 也可表示约定的验收目标达成。未揭晓的信息只放进有权看到它的席位观察中，同时检查观众画面和公开事件。解说从公开事实取材，游戏 Agent 可独立继续行动。

## 3. 用同一套命令交付

从仓库根目录运行。可先用固定决策检查插件通信和生命周期，再用真实模型验收实际操作。可以复用公开宿主已保存的模型服务配置，或传入 `--base-url`、`--model` 并在运行环境提供 `LUMI_GAME_API_KEY`。自部署免认证端点可以省略密钥。

```bash
python -m public_host.verify_game plugin_mail_relay__solo --offline
python -m public_host.verify_game plugin_mail_relay__coop --role Lumi --role Nox
python -m public_host.verify_game plugin_mail_relay__coop --role Lumi --role Nox --base-url http://127.0.0.1:8000/v1 --model my-model
```

参考游戏也可在公开运行台的「设置与连接 → 节目编辑」里选作节目环节。为自己的插件把示例活动 ID 换成实际 ID，按玩法提供席位和宿主运行说明。游戏支持固定种子时，用 `--seed` 复现。提交 PR 时附上玩法和操作说明、公开画面截图、各交付玩法的真实模型验收命令与结果。输出中应能看到每个席位至少一次实际生效的动作、动作前后的版本、有效终局及关闭确认。还需复测拒绝非法和重复动作、退场后重开，以及双席玩法中约定的交替或同回合行动。验收输出请保留回执并省略密钥。
