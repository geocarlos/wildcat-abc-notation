# PyInstaller spec - one-folder, windowed build of Wildcat ABC Notation.
# Build with:  uv run pyinstaller installer/WildcatABC.spec --noconfirm
from pathlib import Path

from PyInstaller.utils.hooks import collect_data_files

ROOT = Path(SPECPATH).parent
PKG = ROOT / "src" / "wildcat_abc_notation"

# The whole assets dir: index.html, JS/CSS, abcjs, icons and the rendered sound bank (assets/soundbank).
datas = [(str(PKG / "assets"), "wildcat_abc_notation/assets")]
datas += collect_data_files("webview")          # pywebview's injected JS + .NET interop DLLs

hiddenimports = ["clr", "webview.platforms.edgechromium", "webview.platforms.winforms"]

a = Analysis(
    [str(ROOT / "installer" / "launcher.py")],
    pathex=[str(ROOT / "src")],
    datas=datas,
    hiddenimports=hiddenimports,
    excludes=["tkinter", "PIL", "numpy", "webview.platforms.qt", "webview.platforms.gtk",
              "webview.platforms.cocoa", "webview.platforms.android"],
    noarchive=False,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="WildcatABC",
    icon=str(PKG / "assets" / "icon.ico"),
    console=False,
    upx=False,
    version=str(ROOT / "installer" / "version_info.txt"),
)

coll = COLLECT(exe, a.binaries, a.datas, name="WildcatABC", upx=False)
