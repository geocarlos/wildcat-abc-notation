"""Persistent per-user settings stored as JSON in %APPDATA%."""

from __future__ import annotations

import json
import re
import threading
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

from .paths import config_dir

THEMES = ("auto", "light", "dark")
CURSOR_TYPES = ("bar", "dot", "highlight")
MAX_RECENT = 12
_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


@dataclass
class Settings:
    theme: str = "auto"
    # Colours are "#rrggbb", or "" for the theme's default.
    notation_color: str = ""
    paper_color: str = ""
    cursor_color: str = ""
    cursor_type: str = "bar"
    editor_visible: bool = True
    editor_width: int = 440
    zoom: float = 1.0
    tempo: int = 100            # playback speed, percent of the tune's own tempo
    instrument: int = -1        # -1: as written in the tune (%%MIDI program), else a GM program 0-127
    loop: bool = False
    recent: list[str] = field(default_factory=list)
    width: int = 1280
    height: int = 860
    maximized: bool = False

    _lock = threading.Lock()

    @classmethod
    def file(cls) -> Path:
        return config_dir() / "settings.json"

    @classmethod
    def load(cls) -> "Settings":
        s = cls()
        try:
            data = json.loads(cls.file().read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return s
        if isinstance(data, dict):
            s.apply(data)
            if isinstance(data.get("recent"), list):
                s.recent = [str(p) for p in data["recent"] if isinstance(p, str)][:MAX_RECENT]
            for key in ("width", "height"):
                if isinstance(data.get(key), int) and 300 <= data[key] <= 10000:
                    setattr(s, key, data[key])
            s.maximized = bool(data.get("maximized", False))
        return s

    def apply(self, data: dict) -> None:
        """Merge user-editable values from the UI, ignoring anything invalid."""
        if data.get("theme") in THEMES:
            self.theme = data["theme"]
        if data.get("cursor_type") in CURSOR_TYPES:
            self.cursor_type = data["cursor_type"]
        for key in ("notation_color", "paper_color", "cursor_color"):
            v = data.get(key)
            if isinstance(v, str) and (v == "" or _COLOR.match(v)):
                setattr(self, key, v.lower())
        for key in ("editor_visible", "loop"):
            if isinstance(data.get(key), bool):
                setattr(self, key, data[key])
        if _is_num(data.get("editor_width")):
            self.editor_width = int(min(2000, max(200, data["editor_width"])))
        if _is_num(data.get("zoom")):
            self.zoom = round(float(min(3.0, max(0.4, data["zoom"]))), 2)
        if _is_num(data.get("tempo")):
            self.tempo = int(min(300, max(25, data["tempo"])))
        if _is_num(data.get("instrument")) and int(data["instrument"]) == data["instrument"]:
            self.instrument = int(min(127, max(-1, data["instrument"])))

    def ui_dict(self) -> dict:
        return {f.name: getattr(self, f.name) for f in fields(self)
                if f.name not in ("width", "height", "maximized")}

    def save(self) -> None:
        with self._lock:
            try:
                tmp = self.file().with_suffix(".tmp")
                tmp.write_text(json.dumps(asdict(self), indent=2), encoding="utf-8")
                tmp.replace(self.file())
            except OSError:
                pass

    def add_recent(self, path: str) -> None:
        norm = str(Path(path).resolve())
        self.recent = [norm] + [p for p in self.recent if p.lower() != norm.lower()]
        del self.recent[MAX_RECENT:]
        self.save()


def _is_num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)
