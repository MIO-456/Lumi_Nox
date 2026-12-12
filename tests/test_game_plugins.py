from threading import Event
import json
import unittest
from urllib.error import URLError
from urllib.request import urlopen

from minigames.plugins.activity import PluginActivity
from minigames.plugins.catalog import discover
from minigames.plugins.model import offline_choice
from minigames.plugins.transport import ProcessPeer


class PluginContractTest(unittest.TestCase):
    def setUp(self):
        self.catalog = discover()

    def game(self, mode, chooser=offline_choice, **kwargs):
        entry = self.catalog[f"plugin_mail_relay__{mode}"]
        return PluginActivity(entry, ["Lumi", "Nox"], chooser, **kwargs)

    def test_real_game_finishes_in_both_modes_with_view_and_verified_seat_actions(self):
        for mode, seats in (("solo", {"scout"}), ("coop", {"scout", "partner"})):
            with self.subTest(mode=mode):
                game = self.game(mode, controller="Nox" if mode == "solo" else None)
                game.prepare()
                self.assertEqual({}, game.snapshot()["result"])
                try:
                    game.activate()
                    view_url = game.snapshot()["url"]
                    self.assertTrue(game.wait(8))
                    state = game.snapshot()
                    self.assertEqual(state["result"]["outcome"], "win", state["last_error"])
                    self.assertEqual(set(state["executed"]), seats)
                    self.assertTrue(all(x >= 5 for x in state["executed"].values()))
                    self.assertEqual(state["roles"]["scout"], "Nox" if mode == "solo" else "Lumi")
                    with urlopen(view_url + "state", timeout=2) as response:
                        self.assertEqual(json.load(response)["result"]["outcome"], "win")
                    if mode == "coop":
                        ready = [t for t in game.trace() if t["action"] == "ready"]
                        self.assertEqual({t["slot"] for t in ready}, seats)
                        self.assertEqual(len({t["revision"] for t in ready}), 1)
                finally:
                    self.assertTrue(game.stop()["closed"])
                with self.assertRaises((URLError, OSError)):
                    urlopen(view_url, timeout=1)

    def test_prepare_only_and_stop_revoke_a_late_model_answer(self):
        requested, release, model_returned = Event(), Event(), Event()

        def model(messages, cancel):
            requested.set()
            self.assertTrue(release.wait(5))
            model_returned.set()
            return offline_choice(messages, cancel)

        game = self.game("solo", chooser=model)
        game.prepare()
        self.assertFalse(requested.is_set())
        try:
            game.activate(defer_decisions=True)
            self.assertFalse(requested.is_set())
            game.begin()
            self.assertTrue(requested.wait(5))
            self.assertTrue(game.stop()["closed"])
        finally:
            release.set()
            game.stop()
        self.assertTrue(model_returned.wait(5))
        game._worker.join(5)
        self.assertEqual(game.trace(), [])
        self.assertEqual(game.snapshot()["phase"], "closed")

    def test_authority_checks_stale_version_id_and_wrong_seat(self):
        plugin = self.catalog["plugin_mail_relay__solo"].plugin
        peer = ProcessPeer(plugin, "local-test-session")
        try:
            peer.call("start", mode="solo", seed=None)
            before = peer.call("observe", slot="scout")
            state = peer.call("status")
            args = {"slot": "scout", "revision": before["revision"], "action": "walk_to_desk", "action_id": "a"}
            first = peer.call("act", **args)
            self.assertEqual(first["status"], "applied")
            self.assertEqual(peer.call("act", **args), first)
            self.assertEqual(peer.call("act", **{**args, "action": "collect"})["reason"], "request_conflict")
            self.assertEqual(peer.call("act", **{**args, "action_id": "b"})["reason"], "stale_revision")
            after = peer.call("status")
            self.assertEqual(after["revision"], state["revision"] + 1)
            self.assertEqual(after["public_state"]["players"]["scout"]["ap"], 1)
            wrong = peer.call("act", **{**args, "slot": "partner", "action_id": "c",
                                       "revision": after["revision"]})
            self.assertEqual(wrong["reason"], "slot_unavailable")
            self.assertEqual(peer.call("status"), after)
        finally:
            peer.close()


if __name__ == "__main__":
    unittest.main()
