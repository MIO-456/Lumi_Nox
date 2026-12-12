"""Own a trusted local game process and its versioned JSON line channel."""

from __future__ import annotations

import itertools
import json
import os
from queue import Empty, Queue
import subprocess
import threading
from time import monotonic

from minigames.plugins.catalog import PLUGIN_ROOT, PROTOCOL_VERSION


MAX_REPLY = 256 * 1024
INHERITED_ENV = {"path", "systemroot", "windir", "temp", "tmp", "tmpdir", "lang", "pathext", "comspec"}


class PluginError(RuntimeError):
    pass


class ProcessPeer:
    def __init__(self, plugin, session_id):
        self.session_id = session_id
        self._seq = itertools.count(1)
        self._inbox = Queue()
        env = {key: value for key, value in os.environ.items() if key.casefold() in INHERITED_ENV}
        env.update(PYTHONUTF8="1", PYTHONUNBUFFERED="1")
        env["PYTHONPATH"] = str(PLUGIN_ROOT.parents[1])
        self._process = subprocess.Popen(
            plugin.executable_command(), cwd=plugin.root, env=env,
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
        )
        self._reader = threading.Thread(target=self._read, name=f"game-plugin-{plugin.id}-reader", daemon=True)
        self._reader.start()

    @property
    def exited(self):
        return self._process.poll() is not None

    def _read(self):
        try:
            while line := self._process.stdout.readline(MAX_REPLY + 1):
                if len(line) > MAX_REPLY or not line.endswith(b"\n") or self._inbox.qsize() >= 8:
                    break
                self._inbox.put(json.loads(line.decode("utf-8")))
        except (ValueError, OSError):
            pass
        finally:
            self._inbox.put(None)

    def call(self, op, *, timeout=4.0, **data):
        request_id = next(self._seq)
        message = {"protocol": PROTOCOL_VERSION, "id": request_id, "session_id": self.session_id,
                   "op": op, "data": data}
        raw = json.dumps(message, ensure_ascii=False, allow_nan=False).encode("utf-8") + b"\n"
        if len(raw) > 4096:
            raise PluginError("游戏请求超出大小限制")
        try:
            self._process.stdin.write(raw)
            self._process.stdin.flush()
        except (OSError, ValueError) as exc:
            raise PluginError("游戏进程连接已断开") from exc
        end = monotonic() + timeout
        while True:
            try:
                response = self._inbox.get(timeout=max(0.0, end - monotonic()))
            except Empty:
                raise PluginError(f"游戏未在时限内回复 {op}") from None
            if not isinstance(response, dict) or type(response.get("id")) is not int:
                raise PluginError("游戏进程退出或返回了无效回执")
            if response["id"] < request_id:
                continue
            if response["id"] != request_id or response.get("session_id") != self.session_id:
                raise PluginError("游戏回执所属会话错误")
            if response.get("ok") is not True or not isinstance(response.get("data"), dict):
                raise PluginError(f"游戏拒绝 {op}")
            return response["data"]

    def terminate(self, timeout=3):
        if not self.exited:
            self._process.terminate()
            try:
                self._process.wait(timeout=timeout)
            except subprocess.TimeoutExpired:
                self._process.kill()
                self._process.wait(timeout=timeout)
        self._process.stdin.close()
        self._process.stdout.close()
        self._reader.join(timeout=timeout)

    def close(self):
        receipt = self.call("stop", timeout=3)
        if receipt.get("closed") is not True:
            raise PluginError("游戏尚未确认关闭")
        try:
            self._process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            # The game already confirmed native cleanup. This is our remaining
            # command process, which can be collected without claiming a save.
            pass
        finally:
            self.terminate()
