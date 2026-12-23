"""Run a synthetic game with a real public Session. No desktop input or network."""

import base64
from dataclasses import dataclass
import time
import uuid

from public_host.demo import demo_config
from public_host.playback import DemoPlayer
from public_host.providers import make_services
from public_host.session import Session


class LumineStream:
    """One dedicated upstream client per game. The caller owns the client."""

    def __init__(self, client, system_prompt, parse_output):
        self.client = client
        self.system = system_prompt
        self.parse_output = parse_output
        self.index = 0
        client.reset()

    def predict(self, jpeg):
        image = "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")
        messages = [
            {"role": "system", "content": self.system},
            {"role": "user", "content": [{"type": "image_url", "image_url": image}]},
        ]
        raw = self.client.complete(messages, observation_index=self.index)
        self.index += 1
        # Keep the model's private text out of the public session and logs.
        _, actions = self.parse_output(raw)
        return actions


@dataclass(frozen=True)
class Cue:
    plan: str = ""
    observed: str = ""

    def prompt(self):
        lines = []
        if self.plan:
            lines.append("我刚才的打算\n" + self.plan)
        if self.observed:
            lines.append("我眼下看到的事\n" + self.observed)
        if not lines:
            return ""
        return "\n".join(lines) + "\n你用第一人称说一两句，重点说眼下的变化。想做的事就说想做。"


def play_one(policy, game):
    """One synchronous teaching step. A real device must guard each slice too."""
    try:
        token = game.input_token()
        if token is None:
            return
        image = game.capture()
        actions = policy.predict(image)
        if game.input_token() != token:
            return
        game.apply(actions, token)
    finally:
        game.release()
    if game.input_token() == token:
        return game.observe_result()


def submit_cue(session, speaker, scope, cue):
    text = cue.prompt()
    if text:
        return session.submit_text(text, speaker, scope=scope, source="activity")


class DemoGate:
    """Deterministic fixture. A locked gate demonstrates an unsuccessful action."""

    def __init__(self, locked=False):
        self.token = 1
        self.locked = locked
        self.opened = False
        self.held = set()

    def input_token(self):
        return self.token

    def capture(self):
        return b"synthetic gate"

    def apply(self, actions, token):
        for _, keys in actions:
            if token != self.input_token():
                return
            self.held = set(keys)
            if "e" in self.held and not self.locked:
                self.opened = True

    def release(self):
        self.held.clear()

    def observe_result(self):
        return "我面前的门开了。" if self.opened else "门还关着。"


class DemoPolicy:
    def predict(self, image):
        return [((0, 0, 0), ["e"]) for _ in range(6)]


def main():
    config = demo_config()
    chat, synth = make_services(config)
    session = Session(config, chat=chat, synth=synth, player=DemoPlayer(0.05))
    speaker = config["roles"][0]["name"]
    scope = uuid.uuid4().hex
    session.start()
    try:
        for locked in (True, False):
            observed = play_one(DemoPolicy(), DemoGate(locked))
            cue = Cue("我想推开这扇门。", observed)
            request = submit_cue(session, speaker, scope, cue)
            deadline = time.monotonic() + 5
            while (result := session.result(request, consume=True)) is None:
                if time.monotonic() >= deadline:
                    raise TimeoutError("Demo session timed out")
                time.sleep(0.01)
            if result["outcome"] != "simulated":
                raise RuntimeError(result["outcome"])
            print("simulated", observed)
    finally:
        session.cancel_scope(scope)
        session.stop()


if __name__ == "__main__":
    main()
