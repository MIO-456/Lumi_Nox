"""A playable route-and-delivery game used by the shared plugin acceptance entry."""

from __future__ import annotations

from copy import deepcopy
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
from threading import RLock, Thread

from minigames.plugins.sdk import serve


ACTIONS = {
    "walk_to_desk": "我走到桌边。",
    "collect": "我拿走自己的信。",
    "walk_home": "我回到信箱旁。",
    "deliver": "我把手里的信投进信箱。",
    "ready": "我这一回合准备好了。",
}


class MailRelay:
    def __init__(self):
        self.lock = RLock()
        self.http = None
        self.player = {}
        self.facts = []
        self.pending = {}
        self.replies = {}
        self.round = 1
        self.revision = 0

    def start(self, mode, seed):
        del seed
        if mode not in {"solo", "coop"}:
            raise ValueError("unknown mode")
        seats = ("scout",) if mode == "solo" else ("scout", "partner")
        self.player = {seat: {"place": "信箱", "ap": 2, "has_mail": False, "delivered": False, "ready": False}
                       for seat in seats}
        handler = partial(View, directory=Path(__file__).parent, game=self)
        self.http = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        Thread(target=self.http.serve_forever, daemon=True).start()
        return f"http://127.0.0.1:{self.http.server_port}/"

    def allowed(self, player):
        if player["ready"] or player["delivered"]:
            return []
        if not player["ap"]:
            return ["ready"]
        if player["place"] == "桌边":
            return ["walk_home"] if player["has_mail"] else ["collect"]
        return ["deliver"] if player["has_mail"] else ["walk_to_desk"]

    def status(self):
        with self.lock:
            count = sum(player["delivered"] for player in self.player.values())
            result = {"outcome": "win", "summary": "所有信件都送到了。"} if count == len(self.player) else None
            return {
                "revision": self.revision,
                "active_slots": [seat for seat, p in self.player.items() if self.allowed(p)],
                "public_state": {"round": self.round, "delivered": count, "players": deepcopy(self.player)},
                "facts": deepcopy(self.facts[-6:]),
                "result": result,
            }

    def observe(self, slot):
        with self.lock:
            player = self.player[slot]
            return {"revision": self.revision,
                    "state": {"回合": self.round, "我的状态": deepcopy(player), "任务": "把自己的信投进信箱"},
                    "actions": [{"id": act, "description": ACTIONS[act]} for act in self.allowed(player)]}

    def act(self, slot, action, action_id, revision):
        with self.lock:
            player = self.player[slot]
            if revision != self.revision or action not in self.allowed(player):
                return {"status": "rejected", "revision": self.revision, "reason": "action_unavailable"}
            self.revision += 1
            if action == "ready":
                player["ready"] = True
                self.pending[slot] = action_id
                if self.advance_round():
                    return self.replies.pop(action_id)
                return {"status": "pending", "revision": self.revision}

            player["ap"] -= 1
            if action == "walk_to_desk":
                player["place"] = "桌边"
            elif action == "walk_home":
                player["place"] = "信箱"
            elif action == "collect":
                player["has_mail"] = True
                self.note(slot, "拿到了自己的信。")
            else:
                player["has_mail"], player["delivered"] = False, True
                self.note(slot, "把信投进了信箱。")
                self.advance_round()
            return {"status": "applied", "revision": self.revision}

    def advance_round(self):
        if not self.pending or not all(p["ready"] or p["delivered"] for p in self.player.values()):
            return False
        self.round += 1
        for p in self.player.values():
            p.update(ap=2, ready=False)
        for action_id in self.pending.values():
            self.replies[action_id] = {"status": "applied", "revision": self.revision}
        self.pending.clear()
        return True

    def receipt(self, action_id):
        with self.lock:
            return self.replies.pop(action_id, {"status": "pending", "revision": self.revision})

    def note(self, slot, text):
        self.facts.append({"sequence": self.revision, "slot": slot, "text": text})

    def stop(self):
        if self.http is not None:
            self.http.shutdown()
            self.http.server_close()
            self.http = None
        return True


class View(SimpleHTTPRequestHandler):
    def __init__(self, *args, game, **kwargs):
        self.game = game
        super().__init__(*args, **kwargs)

    def log_message(self, *_args):
        pass

    def do_GET(self):
        if self.path == "/state":
            data = json.dumps(self.game.status(), ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
        elif self.path in {"/", "/index.html"}:
            super().do_GET()
        else:
            self.send_error(404)


if __name__ == "__main__":
    serve(MailRelay())
