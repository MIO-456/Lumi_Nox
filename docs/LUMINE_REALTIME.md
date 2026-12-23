# 把 Lumine 2 接进主播的游戏环节

> **何时读**　你想让一个角色边玩桌面游戏边接弹幕，手头有游戏画面和可用的输入接口。
>
> **复核**　上游客户端动作格式、公开宿主的节目切换或会话接口变化时。

节目单管开场和退场，Lumine 看画面、给动作，前台对话模型管说话。三者共享同一局游戏，讲话耗时不会拖住下一帧。

```text
节目单 ── 游戏、操作者、本场目标、存档用途 ──→ 本局会话
                                              │
    ┌── 游戏窗口或游戏内渲染帧 → Lumine 2 → 动作包 → 输入执行器 ──┐
    └──────────────────── 新画面 ← 游戏 ←─────────────────────┘
                               │
                     可用的玩家打算、可核实的变化
                               ↓
观众消息 ──────────→ 角色会话和最近对话 → 主播回应 → 语音
```

## 先看一个能跑的例子

在项目根目录运行 `python -m examples.lumine_realtime`，只用 Python 标准库。预期输出为

```text
simulated 门还关着。
simulated 我面前的门开了。
```

[示例](../examples/lumine_realtime.py)跑了两次相同的交互动作，一扇门锁着，另一扇能开。结果由模拟场景返回。即使输入执行成功，也得看门有没有开。把发出的按键直接写成主播的战果，就会出现画面和解说对不上的情况。

示例复用公开宿主的 `Session`、角色分配、请求回执与取消。画面、策略、按键、对话回复和播放均为离线模拟。它不会读取桌面、联网或发送系统按键。公开运行台尚未注册桌面游戏，下面给出接线方法。

## 把模拟策略换成官方客户端

按 [Lumine 2 客户端文档](https://github.com/LumineResearch/Lumine2/blob/main/client/README.zh-CN.md)安装客户端，另行启动模型服务。先在能导入 `lumine2_client` 的环境中，从本仓库根目录试一张自己准备的游戏 JPEG。使用一份独占的测试服务，下段代码新建会话时会调用 `/reset` 清空该服务的历史。不要指向正在使用的会话。

```python
from pathlib import Path
from tempfile import TemporaryDirectory

from lumine2_client.cli import build_system_prompt, load_prompt
from lumine2_client.model.action_protocol import parse_output
from lumine2_client.model.client import ModelClient
from examples.lumine_realtime import LumineStream

jpeg = Path("frame.jpg").read_bytes()
url = "http://127.0.0.1:8000/v1/chat/completions"
with TemporaryDirectory() as logs, ModelClient(url, "Lumine2", timeout=12) as client:
    cfg = client.check_server_config(log_path=Path(logs) / "trial")
    template = load_prompt("cyberpunk_2077_cn", client.mode)
    system = build_system_prompt(template, "你沿着任务标记去下一个地点。",
                                 cfg.get("reasoning_history_rounds"))
    policy = LumineStream(client, system, parse_output)
    actions = policy.predict(jpeg)
    print("动作片数", len(actions))
```

这里仅请求动作。正式运行时让同一局反复调用 `policy.predict(新一帧JPEG)`，在离开 `with` 前完成游戏循环。每帧沿用同一个目标、客户端和递增的观察编号。上游服务管理上下文，不能每帧新建 `LumineStream`。单独观察、回复弹幕、播报进度都无需重置游戏模型。

游戏规则和本场目标分开。沿用[上游模板](https://github.com/LumineResearch/Lumine2/tree/main/client/prompts/games)，保留占位符、模式结尾与输出协议。规则写这款游戏的画面提示、移动、视角、交互、菜单和常用组合键。本场目标只写这局要做的事。新游戏需自行补齐手册并核对实机键位。

## 实机还要接哪些接口

| [示例](../examples/lumine_realtime.py)里的位置 | 接到桌面游戏时实际要做的事 |
|---|---|
| `input_token()` | 绑定渲染进程和窗口。失焦、最小化、接管或切场时立刻松键并作废旧编号。恢复后分配新编号，即使切回同一窗口也要丢弃旧回复。 |
| `capture()` | 只取目标窗口客户区的新帧，或使用游戏内渲染帧。检查尺寸、光标比例与采集时间。先在本地看一张送入模型的画面。 |
| `apply(actions, token)` | 每片再次检查焦点、编号和紧急停止。按上游 `ACTION_FPS` 调度相对位移、滚轮及按住的键，按前后差异按下或松开，限制系统组合键。 |
| `release()` | 只释放本会话按住的键和鼠标键。退出、断连、超时、失焦、交接和异常都要覆盖，不能等下一次网络请求返回。 |
| `observe_result()` | 用动作之后的新画面或游戏接口核实结果。只有动作记录时，保留打算，结果留空。 |

上游 [GeneralGameEnv](https://github.com/LumineResearch/Lumine2/blob/main/client/lumine2_client/env/game_env.py) 默认按显示器采集，指定进程用于定位和聚焦。直播时推荐按窗口取图，避免把其他应用送入模型。普通单机适合窗口采集和真实键鼠。带模组接口的游戏也可以直接取渲染帧、在游戏内交接输入。选一种输入来源，人工接管时立即暂停自动输入。

示例的 `play_one` 为了逐步检查，每包结束都松键。连续跑动、攀爬等需要跨包保持按键。实机可在执行当前包时取下一帧、并行请求下一包，最多保留一个待处理请求。当前[上游协议](https://github.com/LumineResearch/Lumine2/blob/main/client/lumine2_client/model/action_protocol.py)每包有 6 片，按 30 Hz 执行，覆盖约 200 毫秒。实际帧率取决于采集和推理速度。下一包没及时到就松键，禁止堆积旧动作。

## 接到节目单和解说

现有[游戏插件](GAME_PLUGINS.md)适合提供合法动作、局面版本和回执的游戏。桌面游戏在独立工作线程里连续操作，复用[节目切换](../core/program/transition.py)和[角色会话](../public_host/session.py)。扩展 [Program](../public_host/program.py) 时，先在 `activity_catalog` 和[配置校验](../public_host/config.py)登记活动，再给 `_transition` 增加对应构造分支。当前 `activity_factory` 仅用于五子棋，不能只在插件目录填一个 ID。

1. **准备**　检查游戏、资源、服务和存档。测试与直播用独立进度。静音预热，确认画面可用，准备期间不发操作。耗时预热放到后台，等待时保留聊天。
2. **开玩**　先提交本环节标识和时钟，再激活，切换背景音乐和游戏声音。把同一个角色和本环节的 `scope` 传给解说，之后才允许动作线程工作。
3. **解说**　观众优先。说完后安静满 6 秒，合并近几条素材，重点讲最新变化，之前的操作作背景。没有新素材时可以接着聊天。通过 `submit_text(..., speaker, scope=scope, source="activity")` 交给前台角色表达。由节目线程查询回执，动作线程不等待语音。示例为了快速演示省略了计时。
4. **分清来源**　`Cue.plan` 放可公开的玩家打算，`Cue.observed` 放已核实的变化。示例手写了打算，接入时由游戏适配器提供。有些模型模式只返回动作，缺少文字时允许留空。原始推理、协议标记、键鼠数值不直接送给观众。不要靠句首词表猜哪句话有价值。
5. **退场**　先撤销输入权、松键，再取消旧 `scope`，等待工作线程停止。对自启游戏按存档策略退出并核实进程，按拥有的资源返回真实关闭回执。附着到用户已开的游戏时只交还控制权，不能把它报告成已关闭。随后恢复节目音频。

## 怎样验收

先执行 `python -m unittest discover -s tests -p test_lumine_realtime.py -v`。再用独立服务试静态图，确认能解析动作。最后用测试档验证转视角、连续按住与松开、切出再切回、推理超时、人工接管、切场和续档。把画面时间、请求编号、拟执行动作、实际输入和后续画面分开对照。只有最后一步能检验游戏推进效果。

本仓库只提供接线示例。上游客户端、模型权重、游戏程序、存档和个人配置分别由使用者准备。许可说明见 [Lumine 2 项目](https://github.com/LumineResearch/Lumine2#license)。
