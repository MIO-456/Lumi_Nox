"""Python helper for games implementing the game-plugin JSON protocol."""

from __future__ import annotations

import json
import sys

from minigames.plugins.catalog import PROTOCOL_VERSION


class GameProcess:
    def __init__(self, game):
        self.game = game
        self.session_id = None
        self.started = False
        self.receipts = {}
        self.pending = {}

    def handle(self, request):
        if type(request.get("protocol")) is not int or request["protocol"] != PROTOCOL_VERSION:
            raise ValueError("unsupported protocol")
        session = request["session_id"]
        op, args = request["op"], request["data"]
        if self.session_id is None and op in ("start", "stop"):
            self.session_id = session
        if not session or self.session_id != session:
            raise ValueError("wrong session")
        if op == "start":
            if self.started:
                raise ValueError("already started")
            self.started = True
            return {"view_url": self.game.start(args["mode"], args.get("seed"))}
        if op == "stop":
            return {"closed": self.game.stop() is True}
        if not self.started:
            raise ValueError("game isn't started")
        if op == "status":
            return self.game.status()
        if op == "observe":
            return self.game.observe(args["slot"])
        if op == "act":
            return self.apply(args)
        if op == "receipt":
            action_id = args["action_id"]
            request_key, result = self.receipts[action_id]
            if result["status"] == "pending":
                result = {**self.game.receipt(action_id), "action_id": action_id}
                self.receipts[action_id] = (request_key, result)
                if result["status"] != "pending":
                    self.pending.pop(request_key[0], None)
            return result
        raise ValueError("unknown operation")

    def apply(self, args):
        slot, rev, action, action_id = (args[key] for key in ("slot", "revision", "action", "action_id"))
        if not all(isinstance(v, str) and v for v in (slot, action, action_id)) or type(rev) is not int:
            raise ValueError("invalid action request")
        key = (slot, rev, action)
        snapshot = self.game.status()
        current = snapshot["revision"]
        rejected = {"status": "rejected", "revision": current, "action_id": action_id}
        if action_id in self.receipts:
            old_key, result = self.receipts[action_id]
            return result if key == old_key else {**rejected, "reason": "request_conflict"}
        if len(self.receipts) >= 20_000:
            return {**rejected, "reason": "request_limit"}
        if rev != current:
            result = {**rejected, "reason": "stale_revision"}
        elif slot in self.pending or slot not in snapshot["active_slots"]:
            result = {**rejected, "reason": "slot_unavailable"}
        else:
            view = self.game.observe(slot)
            if view["revision"] != rev:
                result = {**rejected, "reason": "stale_revision", "revision": view["revision"]}
            elif action not in {item["id"] for item in view["actions"]}:
                result = {**rejected, "reason": "illegal_action"}
            else:
                result = {**self.game.act(slot, action, action_id, rev), "action_id": action_id}
        if result["status"] == "pending":
            self.pending[slot] = action_id
        self.receipts[action_id] = (key, result)
        return result


def serve(game, *, source=None, sink=None):
    """Keep stdout for replies. Implement the game with the same rules as its UI."""
    source = source if source is not None else sys.stdin
    sink = sink if sink is not None else sys.stdout
    dispatcher = GameProcess(game)
    try:
        for line in source:
            request = json.loads(line)
            reply = {"id": request["id"], "session_id": request["session_id"]}
            try:
                data = dispatcher.handle(request)
                reply.update(ok=True, data=data)
            except Exception:
                reply.update(ok=False, error="game_operation_failed")
            print(json.dumps(reply, ensure_ascii=False, allow_nan=False), file=sink, flush=True)
            if request["op"] == "stop" and reply.get("data", {}).get("closed") is True:
                return
    finally:
        game.stop()
