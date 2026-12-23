import unittest
from unittest.mock import Mock

from examples.lumine_realtime import Cue, DemoGate, DemoPolicy, LumineStream, play_one, submit_cue


class LumineRealtimeTests(unittest.TestCase):
    def test_stream_keeps_one_goal_and_does_not_speak_raw_output(self):
        client = Mock()
        client.complete.return_value = "private"
        actions = DemoPolicy().predict(b"")
        parse = Mock(return_value=("internal", actions))
        stream = LumineStream(client, "goal", parse)
        for index in range(2):
            self.assertEqual(stream.predict(b"abc"), actions)
            self.assertEqual(client.complete.call_args.kwargs["observation_index"], index)
            system, user = client.complete.call_args.args[0]
            self.assertEqual(system, {"role": "system", "content": "goal"})
            self.assertEqual(user["content"][0]["image_url"], "data:image/jpeg;base64,YWJj")
        client.reset.assert_called_once_with()
        parse.assert_called_with("private")

    def test_same_input_different_outcomes(self):
        for locked, expected in [(True, "门还关着。"), (False, "我面前的门开了。")]:
            game = DemoGate(locked)
            self.assertEqual(play_one(DemoPolicy(), game), expected)
            self.assertFalse(game.held)

    def test_focus_lost_and_restored_while_inference_pending(self):
        game = DemoGate()
        game.held.add("w")

        def late(image):
            game.token += 1
            return DemoPolicy().predict(image)

        policy = Mock()
        policy.predict.side_effect = late
        self.assertIsNone(play_one(policy, game))
        self.assertFalse(game.opened)
        self.assertFalse(game.held)

    def test_invalid_response_releases_held_input(self):
        game = DemoGate()
        game.held.add("w")
        policy = Mock()
        policy.predict.side_effect = ValueError("bad packet")
        with self.assertRaises(ValueError):
            play_one(policy, game)
        self.assertFalse(game.held)

    def test_role_gets_separate_plan_and_observation_in_current_scope(self):
        session = Mock()
        submit_cue(session, "A", "this-stage", Cue())
        session.submit_text.assert_not_called()
        cue = Cue("我想开门。", "门还关着。")
        submit_cue(session, "A", "this-stage", cue)
        session.submit_text.assert_called_once_with(
            cue.prompt(), "A", scope="this-stage", source="activity")
        self.assertIn("我想开门。", cue.prompt())
        self.assertIn("门还关着。", cue.prompt())
