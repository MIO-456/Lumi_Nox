"""Run a game plugin through the same Agent used in the public program."""

import argparse
import json
import os
import sys

from minigames.plugins.activity import PluginActivity
from minigames.plugins.catalog import discover
from minigames.plugins.model import offline_choice
from public_host.config import ConfigStore
from public_host.providers import CompatibleChat


def main(argv=None):
    catalog = discover()
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game", choices=tuple(catalog))
    parser.add_argument("--role", action="append", help="Repeat once per game seat")
    parser.add_argument("--offline", action="store_true", help="Run a deterministic protocol check")
    parser.add_argument("--base-url", help="Model service base URL, including any API version path")
    parser.add_argument("--model")
    parser.add_argument("--seed", type=int, help="Seed to pass to the game")
    parser.add_argument("--timeout", type=float, default=180)
    args = parser.parse_args(argv)
    if args.timeout <= 0 or bool(args.base_url) != bool(args.model):
        parser.error("Use a positive timeout and supply --base-url and --model together.")
    entry = catalog[args.game]
    roles = args.role or [f"示例{index + 1}" for index in range(len(entry.mode.seats))]
    if args.offline:
        complete = offline_choice
    elif args.base_url:
        complete = CompatibleChat({"base_url": args.base_url, "model": args.model,
                                   "api_key": os.getenv("LUMI_GAME_API_KEY", "")}).complete_game_decision
    else:
        config = ConfigStore().load()["llm"]
        if not config["base_url"] or not config["model"]:
            parser.error("Configure a model in public_host or pass --base-url and --model.")
        complete = CompatibleChat(config).complete_game_decision
    game = PluginActivity(entry, roles, complete, seed=args.seed)
    error = ""
    try:
        game.prepare()
        game.activate()
        sys.stderr.write("游戏画面 " + game.snapshot()["url"] + "\n")
        if not game.wait(args.timeout):
            error = "验收时限已到"
    except Exception as exc:
        error = str(exc)
    finally:
        outcome = game.snapshot()
        closed = game.close()["closed"]
    summary = {"mode": "offline" if args.offline else "model", "game": entry.id,
               "roles": outcome["roles"], "executed": outcome["executed"], "result": outcome["result"],
               "closed": closed, "error": error or outcome["last_error"], "actions": game.trace()}
    print(json.dumps(summary, ensure_ascii=False))
    return 0 if (closed and not summary["error"] and outcome["result"].get("outcome") in ("win", "loss", "draw")
                 and all(outcome["executed"].values())) else 1


if __name__ == "__main__":
    raise SystemExit(main())
