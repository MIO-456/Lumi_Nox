"""Select a declared game action with a separate, stateless model call."""

from __future__ import annotations

import json
from urllib.error import URLError
from urllib.request import HTTPRedirectHandler, Request, build_opener


GAME_DECISION_TOKENS = 1024


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class CompatibleModel:
    def __init__(self, *, endpoint, model, api_key="", timeout=20, options=None):
        self.endpoint = endpoint.rstrip("/") + "/chat/completions"
        self.model, self.api_key, self.timeout = model, api_key, timeout
        self.options = {"max_tokens": GAME_DECISION_TOKENS, **(options or {})}

    def complete(self, messages, cancel):
        if cancel.is_set():
            raise RuntimeError("请求已停止")
        payload = {**self.options, "model": self.model, "messages": messages, "stream": False}
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = "Bearer " + self.api_key
        request = Request(self.endpoint, json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers)
        try:
            with build_opener(_NoRedirect).open(request, timeout=self.timeout) as response:
                data = json.loads(response.read(256 * 1024 + 1))
            return data["choices"][0]["message"]["content"]
        except (URLError, OSError, ValueError, KeyError, IndexError, TypeError):
            raise RuntimeError("游戏 Agent 的模型请求失败") from None


def choose_action(complete, *, role, slot, rules, view, actions, cancel):
    data = {"角色": role, "席位": slot, "局面": view, "可用动作": actions}
    messages = [
        {"role": "system", "content":
         "我正在玩这局游戏。根据游戏规则、当前看到的局面和目标，从我可用的动作里选一个。"
         '只输出 JSON，例如 {"action":"动作编号"}。\n游戏规则\n' + rules},
        {"role": "user", "content": json.dumps(data, ensure_ascii=False)},
    ]
    raw = complete(messages, cancel)
    if not isinstance(raw, str):
        raise ValueError("模型未返回动作")
    raw = raw.strip()
    if raw.startswith("```") and raw.endswith("```") and "\n" in raw:
        raw = raw.split("\n", 1)[1][:-3].strip()
    choice = json.loads(raw)
    action = choice.get("action") if isinstance(choice, dict) else None
    if not isinstance(action, str) or action not in {item["id"] for item in actions}:
        raise ValueError("模型未选择当前可用的动作")
    return action


def offline_choice(messages, _cancel):
    """Deterministic choice for protocol and display checks."""
    actions = json.loads(messages[-1]["content"])["可用动作"]
    return json.dumps({"action": actions[0]["id"]})
