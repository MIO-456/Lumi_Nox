"""Run one game plugin session with one controller per game seat."""

from __future__ import annotations

from copy import deepcopy
from hashlib import sha256
import json
from threading import Event, RLock, Thread
from time import monotonic
from urllib.parse import urlsplit
from uuid import uuid4

from minigames.plugins.model import choose_action
from minigames.plugins.transport import PluginError, ProcessPeer


def check_revision(value):
    if type(value) is not int or value < 0:
        raise PluginError("游戏局面版本无效")
    return value


def local_view_url(value):
    url = urlsplit(value)
    if (url.scheme != "http" or url.hostname not in {"127.0.0.1", "::1", "localhost"}
            or not url.port or url.username or url.password):
        raise PluginError("游戏必须提供本机画面地址")
    return value


class PluginActivity:
    def __init__(self, entry, roles, complete, *, controller=None, on_update=None,
                 seed=None, idle_timeout=60, action_timeout=20, allowed=lambda: True):
        self.entry = entry
        self.roles = entry.bind_roles(roles, controller)
        self.complete = complete
        self.on_update = on_update
        self.seed = seed
        self.idle_timeout = idle_timeout
        self.action_timeout = action_timeout
        self.allowed = allowed
        self.instance_id = uuid4().hex
        self._session = self.instance_id
        self._stop = Event()
        self._done = Event()
        self._operation = RLock()
        self._wire = RLock()
        self._view = RLock()
        self._peer = self._worker = None
        self._last_progress = 0
        self._fact_sequence = -1
        self._turn_index = 0
        self._pending = {}
        self._trace = []
        self._status = {"phase": "idle", "game_id": entry.id, "session_id": self._session,
                        "instance_id": self.instance_id, "roles": dict(self.roles), "revision": -1,
                        "state": {}, "facts": [], "result": {}, "last_error": "", "url": "",
                        "running": False, "platform_running": False,
                        "executed": dict.fromkeys(self.roles, 0)}

    def snapshot(self):
        with self._view:
            return deepcopy(self._status)

    def _set(self, **values):
        with self._view:
            self._status.update(values)

    def _notify(self):
        if self.on_update and not self._stop.is_set():
            self.on_update(self.snapshot())

    @property
    def running(self):
        return self.snapshot()["running"]

    @property
    def in_round(self):
        return self.snapshot()["phase"] == "active"

    def trace(self):
        with self._view:
            return deepcopy(self._trace)

    def wait(self, timeout):
        return self._done.wait(timeout)

    def _cancelled(self, cancel=None):
        return self._stop.is_set() or bool(cancel and cancel.is_set())

    def prepare(self, *, cancel_event=None):
        with self._operation:
            if self._cancelled(cancel_event):
                raise PluginError("游戏准备已停止")
            if not callable(self.complete):
                raise PluginError("游戏 Agent 模型未配置")
            self.entry.plugin.executable_command()
            if self.snapshot()["phase"] == "idle":
                self._set(phase="ready")
            if self.snapshot()["phase"] != "ready":
                raise PluginError("本次游戏已经进入其他阶段")
            return {"status": "ready", "instance_id": self.instance_id}

    def activate(self, *, cancel_event=None, defer_decisions=False):
        with self._operation:
            if self._cancelled(cancel_event) or self.snapshot()["phase"] != "ready":
                raise PluginError("本次游戏未获准开始")
            try:
                self._peer = ProcessPeer(self.entry.plugin, self._session)
                response = self._peer.call("start", mode=self.entry.mode.id, seed=self.seed)
                url = local_view_url(response["view_url"])
                status = self._peer.call("status")
                if self._cancelled(cancel_event):
                    raise PluginError("游戏启动已停止")
                self._last_progress = monotonic()
                self._set(phase="active", running=True, platform_running=True, url=url)
                self._consume(status, publish=False)
                if self.snapshot()["phase"] == "finished":
                    self._done.set()
                elif not defer_decisions:
                    self.begin()
                return {"status": "active", "instance_id": self.instance_id, "session_id": self._session}
            except Exception:
                self.stop(reason="start_failed")
                raise

    def begin(self):
        with self._operation:
            if self._stop.is_set() or self.snapshot()["phase"] != "active" or self._worker:
                return
            self._worker = Thread(target=self._run, name=f"{self.entry.id}-agent", daemon=True)
            self._worker.start()

    def _call(self, op, **data):
        with self._wire:
            if self._stop.is_set() or not self.allowed():
                raise PluginError("游戏已停止")
            return self._peer.call(op, **data)

    def _consume(self, native, *, publish=True):
        rev = check_revision(native.get("revision"))
        current = self.snapshot()
        if rev < current["revision"]:
            raise PluginError("游戏局面版本倒退")
        active = native.get("active_slots")
        if (not isinstance(active, list) or any(not isinstance(x, str) or x not in self.roles for x in active)
                or len(set(active)) != len(active)):
            raise PluginError("游戏可行动席位无效")
        state = native.get("public_state", {})
        if not isinstance(state, dict):
            raise PluginError("公开局面无效")
        result = native.get("result")
        if result is not None and (not isinstance(result, dict)
                or result.get("outcome") not in ("win", "loss", "draw", "aborted")
                or not isinstance(result.get("summary"), str) or not result["summary"].strip()
                or len(result["summary"]) > 500 or active):
            raise PluginError("游戏终局回执无效")
        facts = native.get("facts", [])
        if not isinstance(facts, list) or len(facts) > 32:
            raise PluginError("公开事件格式无效")
        pending_facts = []
        cursor = self._fact_sequence
        for fact in facts:
            if not isinstance(fact, dict):
                raise PluginError("公开事件格式无效")
            seq = check_revision(fact.get("sequence"))
            actor, content = fact.get("slot"), fact.get("text")
            if (actor is not None and (not isinstance(actor, str) or actor not in self.roles)
                    or not isinstance(content, str) or not content.strip() or len(content) > 500):
                raise PluginError("公开事件格式无效")
            if seq > cursor:
                pending_facts.append({"sequence": seq, "speaker": self.roles.get(actor), "text": content})
                cursor = seq
        if self._stop.is_set():
            return active, result
        self._fact_sequence = cursor
        self._set(revision=rev, state=state, active_slots=active, facts=(current["facts"] + pending_facts)[-6:],
                  result=result or {}, phase="finished" if result else "active")
        if publish and (rev != current["revision"] or pending_facts or result):
            self._notify()
        return active, result

    def _seat(self, active):
        seats = self.entry.mode.seats
        for _ in seats:
            slot = seats[self._turn_index % len(seats)]
            self._turn_index += 1
            if slot in active:
                return slot
        raise PluginError("游戏可行动席位无效")

    def _record_action(self, *, slot, action, action_id, reply, revision, observation):
        if reply.get("action_id") != action_id or reply.get("status") not in ("applied", "rejected"):
            raise PluginError("游戏动作执行结果未知")
        after = check_revision(reply.get("revision"))
        if after < revision or (reply["status"] == "applied" and after == revision):
            raise PluginError("游戏动作回执的版本无效")
        with self._view:
            self._trace.append({"slot": slot, "role": self.roles[slot], "action": action, "action_id": action_id,
                                "observation_sha256": observation, "before_revision": revision,
                                "revision": after, "status": reply["status"]})
            if len(self._trace) > 512:
                self._trace.pop(0)
            if reply["status"] == "applied":
                self._status["executed"][slot] += 1

    def _run(self):
        errors = 0
        try:
            self._notify()
            while not self._stop.is_set():
                for slot, (action, action_id, revision, observation, deadline) in list(self._pending.items()):
                    reply = self._call("receipt", action_id=action_id)
                    if reply.get("action_id") != action_id:
                        raise PluginError("游戏动作回执所属请求错误")
                    if reply.get("status") == "pending":
                        if monotonic() >= deadline:
                            raise PluginError("游戏动作执行结果未知")
                        continue
                    self._record_action(slot=slot, action=action, action_id=action_id, reply=reply,
                                        revision=revision, observation=observation)
                    del self._pending[slot]
                    if reply["status"] == "applied":
                        errors = 0
                        self._last_progress = monotonic()
                    else:
                        errors += 1
                if errors >= 3:
                    raise PluginError("游戏连续拒绝三次动作")
                active, result = self._consume(self._call("status"))
                if result and not self._pending:
                    break
                if monotonic() - self._last_progress > self.idle_timeout:
                    raise PluginError("游戏长时间没有确认执行动作")
                active = [] if result else [slot for slot in active if slot not in self._pending]
                if not active:
                    self._stop.wait(0.15)
                    continue
                slot = self._seat(active)
                obs = self._call("observe", slot=slot)
                revision = check_revision(obs.get("revision"))
                if revision != self.snapshot()["revision"]:
                    continue
                view, actions = obs.get("state"), obs.get("actions")
                if not isinstance(view, dict) or not isinstance(actions, list) or not actions:
                    raise PluginError("可行动席位缺少局面或合法动作")
                ids = [a.get("id") for a in actions if isinstance(a, dict)]
                if (len(ids) != len(actions) or any(not isinstance(a, str) or not a or len(a) > 160 for a in ids)
                        or len(set(ids)) != len(ids)):
                    raise PluginError("合法动作编号无效")
                try:
                    action = choose_action(self.complete, role=self.roles[slot], slot=slot,
                                           rules=self.entry.plugin.rules, view=view, actions=actions, cancel=self._stop)
                except Exception:
                    errors += 1
                    if errors >= 3:
                        raise PluginError("游戏 Agent 连续三次没有给出可用动作") from None
                    continue
                fresh = self._call("status")
                if fresh.get("revision") != revision or slot not in fresh.get("active_slots", []):
                    continue
                action_id = uuid4().hex
                observation = sha256(json.dumps(obs, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
                try:
                    reply = self._call("act", slot=slot, revision=revision, action=action, action_id=action_id)
                except PluginError:
                    raise PluginError("游戏动作执行结果未知") from None
                if reply.get("action_id") != action_id:
                    raise PluginError("游戏动作回执所属请求错误")
                if reply.get("status") == "pending":
                    self._pending[slot] = (action, action_id, revision, observation, monotonic() + self.action_timeout)
                    continue
                self._record_action(slot=slot, action=action, action_id=action_id, reply=reply,
                                    revision=revision, observation=observation)
                if reply["status"] == "applied":
                    errors = 0
                    self._last_progress = monotonic()
                else:
                    errors += 1
                    if errors >= 3:
                        raise PluginError("游戏连续拒绝三次动作")
        except Exception as exc:
            if not self._stop.is_set():
                message = str(exc) if isinstance(exc, PluginError) else "游戏 Agent 运行中断"
                self._set(phase="failed", last_error=message, running=False, platform_running=False)
                self._notify()
                self.stop(reason="game_failed")
        finally:
            self._done.set()

    def stop(self, *, reason="stop"):
        self._stop.set()
        with self._operation, self._wire:
            if self.snapshot()["phase"] == "closed":
                return {"closed": True, "gameClosed": True, "instance_id": self.instance_id}
            if self._peer is not None:
                try:
                    self._peer.close()
                except Exception:
                    self._set(phase="cleanup_failed", last_error=self.snapshot()["last_error"] or "游戏没有确认正常关闭",
                              running=False, platform_running=False, url="")
                    return {"closed": False, "gameClosed": False, "instance_id": self.instance_id}
                self._peer = None
            self._set(phase="closed", running=False, platform_running=False, url="", stop_reason=reason)
            self._done.set()
            return {"closed": True, "gameClosed": True, "instance_id": self.instance_id}

    def close(self):
        return self.stop(reason="host_closed")
