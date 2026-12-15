"""Load game and mode declarations from the repository's plugin directory."""

from __future__ import annotations

from dataclasses import dataclass
import json
from pathlib import Path
import re
import shutil
import sys


PROTOCOL_VERSION = 1
PLUGIN_ROOT = Path(__file__).resolve().parents[2] / "games" / "plugins"
_IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,31}\Z")


def identifier(value, field):
    if not isinstance(value, str) or not _IDENTIFIER.fullmatch(value):
        raise ValueError(f"invalid {field}: expected a lowercase identifier")
    return value


def label(value, field, limit=100):
    if not isinstance(value, str) or not value.strip() or len(value) > limit:
        raise ValueError(f"invalid {field}")
    return value.strip()


@dataclass(frozen=True)
class Mode:
    id: str
    name: str
    kind: str
    seats: tuple[str, ...]


@dataclass(frozen=True)
class GamePlugin:
    id: str
    name: str
    root: Path
    command: tuple[str, ...]
    rules: str
    modes: tuple[Mode, ...]

    def executable_command(self):
        executable = sys.executable if self.command[0] == "python" else shutil.which(self.command[0])
        if not executable:
            raise RuntimeError(f"{self.name} 的启动程序未安装")
        return (executable, *self.command[1:])


@dataclass(frozen=True)
class PluginMode:
    plugin: GamePlugin
    mode: Mode

    @property
    def id(self):
        return f"plugin_{self.plugin.id}__{self.mode.id}"

    @property
    def name(self):
        return f"{self.plugin.name} · {self.mode.name}"

    def bind_roles(self, roles, controller=None):
        names = list(dict.fromkeys(roles))
        seats = self.mode.seats
        if len(names) < len(seats):
            raise ValueError(f"{self.name}至少需要 {len(seats)} 位角色")
        if len(seats) == 1 and controller:
            if controller not in names:
                raise ValueError("游戏操作者必须是本场角色")
            names = [controller]
        return dict(zip(seats, names))


def read_manifest(path):
    path = Path(path).resolve()
    manifest = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(manifest, dict) or type(manifest.get("protocol")) is not int or manifest["protocol"] != PROTOCOL_VERSION:
        raise ValueError(f"{path.name} requires game plugin protocol {PROTOCOL_VERSION}")
    if not isinstance(manifest.get("command"), list) or not manifest["command"]:
        raise ValueError("plugin command must be an argument list")
    command = tuple(label(arg, "command argument", 2048) for arg in manifest["command"])
    if not isinstance(manifest.get("modes"), list) or not manifest["modes"]:
        raise ValueError("plugin must declare at least one mode")
    modes = []
    for data in manifest["modes"]:
        if not isinstance(data, dict):
            raise ValueError("invalid mode")
        kind = data.get("kind")
        if kind not in ("solo", "coop", "duel") or not isinstance(data.get("seats"), list):
            raise ValueError("mode requires kind and seats")
        seats = tuple(identifier(x, "seat") for x in data["seats"])
        if len(seats) != (1 if kind == "solo" else 2) or len(set(seats)) != len(seats):
            raise ValueError("solo needs one seat and coop/duel need two distinct seats")
        modes.append(Mode(identifier(data.get("id"), "mode id"), label(data.get("name"), "mode name"), kind, seats))
    if len({mode.id for mode in modes}) != len(modes):
        raise ValueError("duplicate mode id")
    return GamePlugin(identifier(manifest.get("id"), "game id"), label(manifest.get("name"), "game name"),
                      path.parent, command, label(manifest.get("rules"), "game rules", 6000), tuple(modes))


def discover(root=PLUGIN_ROOT):
    result = {}
    game_ids = set()
    for path in sorted(Path(root).glob("*/plugin.json")):
        plugin = read_manifest(path)
        if plugin.id in game_ids:
            raise ValueError(f"duplicate game plugin id: {plugin.id}")
        game_ids.add(plugin.id)
        for mode in plugin.modes:
            entry = PluginMode(plugin, mode)
            result[entry.id] = entry
    return result
