"""Desktop window (pywebview / Edge WebView2) and the JS bridge API.

The page calls ``window.pywebview.api.<method>(...)`` (see ``Api``). Python calls into the page
only through ``window.wcApp.<method>`` (currently ``requestOpen(path)`` for files dropped on the
window).
"""

from __future__ import annotations

import argparse
import ctypes
import json
import subprocess
import sys
import threading
from pathlib import Path

import webview
from webview.dom import DOMEventHandler

from . import __version__
from .fileio import NEW_TUNE, AbcDocument, read_abc, write_abc
from .paths import APP_NAME, assets_dir, is_abc, local_dir
from .server import AppServer
from .settings import Settings

ABC_FILTER = ("ABC notation (*.abc)", "All files (*.*)")

# MessageBoxW flags/results
_MB_YESNOCANCEL, _MB_ICONWARNING, _MB_TASKMODAL = 0x3, 0x30, 0x2000
_IDYES, _IDNO = 6, 7


class Api:
    """Methods callable from JavaScript as window.pywebview.api.<name>(...). All return JSON-able values."""

    def __init__(self, app: "AbcApp") -> None:
        self._app = app

    # -- startup -----------------------------------------------------------------
    def get_state(self) -> dict:
        a = self._app
        doc = None
        if a.initial is not None:
            doc = self._open(a.initial)
            a.initial = None
        return {
            "app_name": APP_NAME,
            "version": __version__,
            "settings": a.settings.ui_dict(),
            "document": doc,
            "new_tune": NEW_TUNE,
            "soundfont_url": a.server.soundfont_url(),
            "offline_sound": a.server.has_soundbank(),
        }

    # -- files --------------------------------------------------------------------
    def _open(self, path: str | Path) -> dict:
        try:
            doc = read_abc(path)
        except (OSError, ValueError) as e:
            return {"error": f"Could not open {path}: {e}"}
        self._app.settings.add_recent(doc.path)
        self._app.doc_meta = doc
        return doc.to_json()

    def open_dialog(self) -> dict | None:
        result = self._app.window.create_file_dialog(
            webview.FileDialog.OPEN, directory=self._app.start_dir(), file_types=ABC_FILTER)
        if not result:
            return None
        return self._open(result[0])

    def open_path(self, path: str) -> dict:
        if not isinstance(path, str) or not Path(path).is_file():
            return {"error": f"File not found: {path}"}
        return self._open(path)

    def save(self, path: str | None, text: str) -> dict:
        """Save to ``path`` (None/"" → ask, like Save As). Returns {ok, path} or {ok: False, error|cancelled}."""
        if not isinstance(text, str):
            return {"ok": False, "error": "nothing to save"}
        if not path:
            return self.save_as(text, "")
        return self._write(path, text)

    def save_as(self, text: str, suggested_name: str = "") -> dict:
        if not isinstance(text, str):
            return {"ok": False, "error": "nothing to save"}
        name = suggested_name if isinstance(suggested_name, str) and suggested_name else "untitled.abc"
        if not name.lower().endswith(".abc"):
            name += ".abc"
        result = self._app.window.create_file_dialog(
            webview.FileDialog.SAVE, directory=self._app.start_dir(), save_filename=name,
            file_types=ABC_FILTER)
        if not result:
            return {"ok": False, "cancelled": True}
        target = result if isinstance(result, str) else result[0]
        if not Path(target).suffix:
            target += ".abc"
        return self._write(target, text)

    def _write(self, path: str, text: str) -> dict:
        meta = self._app.doc_meta
        same = meta is not None and Path(meta.path).resolve() == Path(path).resolve()
        try:
            saved = write_abc(path, text,
                              newline=meta.newline if meta else "\r\n",
                              encoding=meta.encoding if same else "utf-8",
                              bom=meta.bom if same else False)
        except OSError as e:
            return {"ok": False, "error": f"Could not save {path}: {e}"}
        newline = meta.newline if meta else "\r\n"
        self._app.doc_meta = AbcDocument(str(saved), text, newline,
                                         meta.encoding if (same and meta) else "utf-8",
                                         bool(meta and same and meta.bom))
        self._app.settings.add_recent(str(saved))
        return {"ok": True, "path": str(saved)}

    def new_document(self) -> None:
        """The page started a new, unsaved tune."""
        self._app.doc_meta = None

    def set_document_state(self, path: str | None, text: str, dirty: bool) -> None:
        """Keep Python's copy current so closing the window can offer to save; also sets the title."""
        a = self._app
        a.doc_path = path if isinstance(path, str) and path else None
        a.doc_text = text if isinstance(text, str) else ""
        a.dirty = bool(dirty)
        name = Path(a.doc_path).name if a.doc_path else "Untitled"
        a.window.title = f"{'• ' if a.dirty else ''}{name} - {APP_NAME}"

    def reveal(self, path: str) -> None:
        if isinstance(path, str) and Path(path).exists():
            subprocess.Popen(["explorer.exe", "/select,", str(Path(path))])

    # -- settings -----------------------------------------------------------------
    def update_settings(self, values: dict) -> dict:
        if isinstance(values, dict):
            self._app.settings.apply(values)
            self._app.settings.save()
        return self._app.settings.ui_dict()


class AbcApp:
    def __init__(self, initial: Path | None) -> None:
        self.settings = Settings.load()
        self.server = AppServer()
        self.server.start()
        self.window: webview.Window | None = None
        self.initial = initial
        self.doc_meta: AbcDocument | None = None
        self.doc_path: str | None = None
        self.doc_text = ""
        self.dirty = False
        self._size_timer: threading.Timer | None = None
        self._state = "normal"  # normal | maximized | minimized

    def start_dir(self) -> str:
        if self.doc_path:
            return str(Path(self.doc_path).parent)
        if self.settings.recent:
            return str(Path(self.settings.recent[0]).parent)
        return ""

    # -- events -------------------------------------------------------------------
    def _on_loaded(self, window: webview.Window) -> None:
        # DOM handlers must be re-bound after every navigation.
        try:
            doc = window.dom.document
            doc.events.dragover += DOMEventHandler(_noop, prevent_default=True)
            doc.events.drop += DOMEventHandler(self._on_drop, prevent_default=True)
        except Exception:
            pass

    def _on_drop(self, event: dict) -> None:
        for f in (event.get("dataTransfer") or {}).get("files") or []:
            full = f.get("pywebviewFullPath")
            if full and Path(full).is_file():
                # The page decides (it may need to ask about unsaved changes first).
                self.window.evaluate_js(f"window.wcApp && window.wcApp.requestOpen({json.dumps(full)})")
                return

    def _on_closing(self) -> bool | None:
        """Runs on the GUI thread; returning False cancels the close."""
        if not self.dirty:
            return None
        name = Path(self.doc_path).name if self.doc_path else "Untitled"
        answer = _message_box(self._hwnd(), f"Save changes to {name}?", APP_NAME,
                              _MB_YESNOCANCEL | _MB_ICONWARNING | _MB_TASKMODAL)
        if answer == _IDNO:
            return None
        if answer != _IDYES:
            return False
        target = self.doc_path
        if not target:
            result = self.window.create_file_dialog(
                webview.FileDialog.SAVE, directory=self.start_dir(), save_filename="untitled.abc",
                file_types=ABC_FILTER)
            if not result:
                return False
            target = result if isinstance(result, str) else result[0]
        res = Api(self)._write(target, self.doc_text)
        if not res.get("ok"):
            _message_box(self._hwnd(), res.get("error", "Save failed"), APP_NAME, _MB_TASKMODAL | 0x10)
            return False
        return None

    def _hwnd(self) -> int:
        try:
            return int(self.window.native.Handle.ToInt64())
        except Exception:
            return 0

    # pywebview fires maximized/minimized/restored *before* the matching resized event.
    def _on_maximized(self) -> None:
        self._state = "maximized"
        self.settings.maximized = True
        self._save_soon()

    def _on_minimized(self) -> None:
        self._state = "minimized"

    def _on_restored(self) -> None:
        if self._state == "maximized":
            self.settings.maximized = False
            self._save_soon()
        self._state = "normal"

    def _on_resized(self, width: int, height: int) -> None:
        if self.window is None or self._state != "normal" or width < 300 or height < 300:
            return
        self.settings.width, self.settings.height = int(width), int(height)
        self._save_soon()

    def _save_soon(self) -> None:
        if self._size_timer:
            self._size_timer.cancel()
        self._size_timer = threading.Timer(1.0, self.settings.save)
        self._size_timer.daemon = True
        self._size_timer.start()

    def _initial_size(self) -> tuple[int, int]:
        w, h = self.settings.width, self.settings.height
        try:
            screen = webview.screens[0]
            w = min(w, int(screen.width * 0.95))
            h = min(h, int(screen.height * 0.92))
        except Exception:
            pass
        return max(w, 640), max(h, 420)

    def run(self, debug: bool = False) -> None:
        width, height = self._initial_size()
        self._state = "maximized" if self.settings.maximized else "normal"
        self.window = webview.create_window(
            APP_NAME,
            url=self.server.page_url(),
            js_api=Api(self),
            width=width,
            height=height,
            maximized=self.settings.maximized,
            min_size=(640, 420),
            text_select=True,
            zoomable=False,
            background_color="#1e1f24" if self.settings.theme == "dark" else "#FFFFFF",
        )
        self.window.events.loaded += self._on_loaded
        self.window.events.closing += self._on_closing
        self.window.events.resized += self._on_resized
        self.window.events.maximized += self._on_maximized
        self.window.events.minimized += self._on_minimized
        self.window.events.restored += self._on_restored
        icon = assets_dir() / "icon.ico"
        webview.start(
            gui="edgechromium",
            debug=debug,
            private_mode=False,
            storage_path=str(local_dir() / "webview"),
            icon=str(icon) if icon.is_file() else None,
        )
        self.settings.save()
        self.server.stop()


def _message_box(hwnd: int, text: str, title: str, flags: int) -> int:
    try:
        return ctypes.windll.user32.MessageBoxW(hwnd, text, title, flags)
    except Exception:
        return _IDNO


def _noop(_event) -> None:
    pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="wildcat-abc", description=f"{APP_NAME} {__version__}")
    parser.add_argument("file", nargs="?", help="ABC file to open")
    parser.add_argument("--debug", action="store_true", help="enable WebView developer tools")
    parser.add_argument("--version", action="version", version=__version__)
    args = parser.parse_args(argv)

    initial = None
    if args.file:
        p = Path(args.file).expanduser()
        initial = p.resolve() if p.is_file() else None
    AbcApp(initial).run(debug=args.debug)
    return 0


if __name__ == "__main__":
    sys.exit(main())
