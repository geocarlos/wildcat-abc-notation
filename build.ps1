<#
.SYNOPSIS
  Build WildcatABC.exe (PyInstaller) and the Program Files installer (Inno Setup).

.EXAMPLE
  ./build.ps1                 # full build -> dist\installer\WildcatABC-Setup-<ver>.exe
  ./build.ps1 -SkipInstaller  # just dist\WildcatABC\WildcatABC.exe
  ./build.ps1 -SoundFont C:\fonts\GeneralUser-GS.sf2   # SoundFont used when the sound bank must be rendered
#>
param(
    [switch]$SkipInstaller,
    [string]$IsccPath,
    [string]$SoundFont
)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path "uv.lock")) {
    Write-Host "==> Creating uv.lock"
    uv lock
    if ($LASTEXITCODE) { throw "uv lock failed" }
}

Write-Host "==> Syncing environment (uv)"
uv sync --frozen
if ($LASTEXITCODE) { throw "uv sync failed" }

$version = (uv run python -c "import wildcat_abc_notation as m; print(m.__version__)").Trim()
Write-Host "==> Wildcat ABC Notation $version"

# The offline sound bank is rendered from a SoundFont (not stored in git).
$bankProbe = "src\wildcat_abc_notation\assets\soundbank\acoustic_grand_piano-mp3\C4.mp3"
if (-not (Test-Path $bankProbe)) {
    if (-not $SoundFont) {
        $SoundFont = @(
            $env:WILDCAT_SOUNDFONT,
            (Join-Path $PSScriptRoot "..\media-stack\media-tools\assets\soundfonts\GeneralUser-GS.sf2")
        ) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
    }
    if (-not $SoundFont -or -not (Test-Path $SoundFont)) {
        throw ("The sound bank is missing and no SoundFont was found. Download GeneralUser-GS.sf2 from " +
               "https://github.com/mrbumpy409/GeneralUser-GS and pass it with -SoundFont <path> " +
               "(or set WILDCAT_SOUNDFONT). ffmpeg must be on PATH.")
    }
    Write-Host "==> Rendering the sound bank from $SoundFont (takes a few minutes)"
    uv run --no-project --python 3.12 --with tinysoundfont==0.3.7 --with numpy python tools/make_soundbank.py --soundfont (Resolve-Path $SoundFont).Path
    if ($LASTEXITCODE) { throw "Sound bank rendering failed" }
    if (-not (Test-Path $bankProbe)) { throw "Sound bank rendering did not produce $bankProbe" }
}

Write-Host "==> PyInstaller"
uv run pyinstaller installer/WildcatABC.spec --noconfirm --clean --distpath dist --workpath build
if ($LASTEXITCODE) { throw "PyInstaller failed" }

if ($SkipInstaller) { Write-Host "==> Done: dist\WildcatABC\WildcatABC.exe"; return }

if (-not $IsccPath) {
    $IsccPath = @(
        "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
        "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
        "$env:ProgramFiles\Inno Setup 6\ISCC.exe"
    ) | Where-Object { Test-Path $_ } | Select-Object -First 1
}
if (-not $IsccPath) { throw "Inno Setup 6 (ISCC.exe) not found. Install it: winget install JRSoftware.InnoSetup" }

Write-Host "==> Inno Setup"
& $IsccPath "/DAppVersion=$version" "installer\WildcatABC.iss"
if ($LASTEXITCODE) { throw "ISCC failed" }
Write-Host "==> Done: dist\installer\WildcatABC-Setup-$version.exe"
