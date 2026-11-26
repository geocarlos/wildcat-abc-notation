"""Filesystem locations.

The app is installed read-only under Program Files, so anything writable goes to per-user
locations (%APPDATA% for settings, %LOCALAPPDATA% for the WebView profile).
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

APP_NAME = "Wildcat ABC Notation"
APP_DIR_NAME = "WildcatABCNotation"

ABC_EXTENSIONS = {".abc"}


def is_frozen() -> bool:
    return getattr(sys, "frozen", False)


def assets_dir() -> Path:
    if is_frozen():
        # PyInstaller one-folder: data lives under _internal (sys._MEIPASS).
        base = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent))
        return base / "wildcat_abc_notation" / "assets"
    return Path(__file__).resolve().parent / "assets"


def soundbank_dir() -> Path:
    override = os.environ.get("WILDCAT_ABC_SOUNDBANK")
    return Path(override) if override else assets_dir() / "soundbank"


def _env_dir(var: str, fallback: Path) -> Path:
    value = os.environ.get(var)
    return Path(value) if value else fallback


def config_dir() -> Path:
    d = _env_dir("APPDATA", Path.home() / "AppData" / "Roaming") / APP_DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def local_dir() -> Path:
    d = _env_dir("LOCALAPPDATA", Path.home() / "AppData" / "Local") / APP_DIR_NAME
    d.mkdir(parents=True, exist_ok=True)
    return d


def is_abc(path: Path) -> bool:
    return path.suffix.lower() in ABC_EXTENSIONS
