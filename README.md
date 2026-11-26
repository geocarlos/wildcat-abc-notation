<p align="center"><img src="src/wildcat_abc_notation/assets/logo.svg" width="128" alt="Wildcat logo"></p>

# Wildcat ABC Notation

A fast viewer, editor and player for **ABC music notation** (`.abc` files) for Windows. Type ABC on
the left, see engraved sheet music on the right, and press play.

## Features

- **Live notation**: the score re-renders as you type, powered by [abcjs](https://www.abcjs.net/)
- **Editor** next to the score, with a toggle to give the notation the whole window; parse
  warnings are listed under it (click one to jump to the spot), and clicking a note selects its text
- **Playback** with a moving cursor: play/pause, tempo, loop, and instrument override
  (or play each voice with the instrument written in the tune, `%%MIDI program`)
- **Click to seek**: click anywhere on the score to jump to the nearest note or bar, while playing or
  stopped
- **Three cursor styles**: a bar across the whole system, a dot under it, or highlighting of the
  sounding notes, rests and bar lines in every voice
- **Fully offline sound**: a bundled sound bank, no internet needed (see below)
- Multi-voice scores, drums (`%%MIDI channel 10`, `%%MIDI drummap`), tunebooks with many `X:` tunes
- Light, dark and auto (follow Windows) themes; custom notation, paper and cursor colours
- Zoom, recent files, drag & drop of `.abc` files onto the window
- UTF-8 and legacy Windows-1252 files, with or without BOM, LF or CRLF: whatever the file used is
  written back unchanged; saves are atomic

## Keyboard shortcuts

| Keys                                                   | Action                        |
| ------------------------------------------------------ | ----------------------------- |
| <kbd>Ctrl</kbd>+<kbd>N</kbd>                           | New tune                      |
| <kbd>Ctrl</kbd>+<kbd>O</kbd>                           | Open file                     |
| <kbd>Ctrl</kbd>+<kbd>S</kbd> / <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> | Save / Save as |
| <kbd>Ctrl</kbd>+<kbd>E</kbd>                           | Show / hide the editor        |
| <kbd>Space</kbd> (outside the editor)                  | Play / pause                  |
| <kbd>Ctrl</kbd>+<kbd>=</kbd> / <kbd>-</kbd> / <kbd>0</kbd>, <kbd>Ctrl</kbd>+wheel | Zoom in / out / reset |

Command line: `WildcatABC.exe [file.abc]`

## Install

Run `WildcatABC-Setup-<version>.exe`. It installs per machine (for all users) into
`C:\Program Files\Wildcat ABC Notation`, adds Start-menu shortcuts and, optionally, the `.abc` file
association. The association registers an "Open with" entry, and also makes the app the default for
`.abc` when no other program is registered for it yet; an existing default is never replaced. To
choose it yourself: right-click an `.abc` file, *Open with*, *Choose another app*,
**Wildcat ABC Notation**, *Always*.

Silent install: `WildcatABC-Setup-0.1.0.exe /VERYSILENT /SUPPRESSMSGBOXES`

Requires Windows 10 1809+ (x64) and the Microsoft Edge WebView2 Runtime (preinstalled on Windows 11).

Per-user data: settings in `%APPDATA%\WildcatABCNotation`, the WebView profile in
`%LOCALAPPDATA%\WildcatABCNotation`. Sample tunes are installed in the `samples` folder.

## Offline sound bank

abcjs plays ABC by loading one recorded sample per instrument and pitch. Instead of fetching them
from the internet, the installer bundles a **sound bank** of MP3 samples rendered from the
[GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) SoundFont, and the app's local server
hands them to abcjs.

Bundling all 128 General MIDI instruments would add hundreds of megabytes, so the bank holds 26
representative instruments (piano, electric piano, harpsichord, vibraphone, organ, accordion, nylon
and steel guitar, bass, violin, cello, pizzicato strings, harp, string ensemble, choir, trumpet, horn,
sax, oboe, clarinet, flute, whistle, synth lead and pad, banjo, bagpipe) plus the GM drum kit. Every
request is mapped onto them:

- an instrument in the bank plays as itself;
- other instruments play their closest relative (viola as violin, bright piano as piano, ...) or,
  failing that, their General MIDI family's representative (for example, any "ensemble" sound plays as
  the string ensemble);
- a pitch outside a representative's range plays the piano, which covers all 88 keys;
- drums (`%%MIDI channel 10`, drum patterns) use the bundled GM drum kit.

If the bank is missing (a source checkout that has not rendered it), the app falls back to abcjs's
online soundfont, which needs an internet connection.

## Development

Requires [uv](https://docs.astral.sh/uv/). Inno Setup 6 is needed for the installer; the sound bank
is rendered once from a SoundFont, using `ffmpeg` (on `PATH`) for MP3 encoding.

```powershell
uv sync
uv run wildcat-abc-notation samples\01-morning-walk.abc   # run from source
uv run wildcat-abc-notation --debug samples\03-tunebook.abc   # with WebView DevTools
uv run python -m unittest discover -s tests               # tests
./build.ps1                                               # exe + installer -> dist\installer\
./build.ps1 -SkipInstaller                                # exe only -> dist\WildcatABC\
```

The sound bank (`src/wildcat_abc_notation/assets/soundbank/`) is not in git. `build.ps1` renders it
when it is missing, from the SoundFont given with `-SoundFont`, else `$env:WILDCAT_SOUNDFONT`, else
`..\media-stack\media-tools\assets\soundfonts\GeneralUser-GS.sf2`. To (re)render it yourself, for
example after changing the instrument table in `soundbank.py`:

```powershell
uv run --no-project --python 3.12 --with tinysoundfont==0.3.7 --with numpy `
    python tools/make_soundbank.py --soundfont path\to\GeneralUser-GS.sf2
```

Download GeneralUser GS from <https://github.com/mrbumpy409/GeneralUser-GS>. Set
`WILDCAT_ABC_SOUNDBANK` to a folder to make the app use a different bank.

### Architecture

```
ABC file --read--> Python process                    WebView2 window (pywebview)
                   - loopback HTTP server  --page--> index.html + app JS/CSS + abcjs
                   - JS bridge (files,     <-api---- editor, notation, playback
                     settings)
                   - sound bank mapping    --MP3---> abcjs synth (offline samples)
```

- `src/wildcat_abc_notation/app.py`: pywebview window and the JS to Python bridge (open, save, settings)
- `server.py`: loopback server (random port and secret path token, CSP that only allows the app's own
  scripts, Host header check); serves the page, assets and sound bank samples
- `soundbank.py`: the instrument table and how abcjs requests map onto the bundled samples
- `fileio.py`: encoding, BOM and line-ending preserving reads and atomic writes
- `settings.py`: validated per-user settings in `%APPDATA%`
- `assets/`: the web frontend, vendored abcjs 6.7.2, icons; `assets/soundbank/` is generated
- `tools/make_soundbank.py`: renders the sound bank from a SoundFont
- `installer/`: PyInstaller spec, Inno Setup script, icon generator
- `samples/`: example tunes (repeats and endings, a violin and cello duet, a tunebook, drums)
- `tests/`: `unittest` suite

## License

Wildcat ABC Notation is licensed under the [Apache License 2.0](LICENSE).

Bundled third-party components keep their own licenses:

| Component | License |
| --- | --- |
| [abcjs](https://github.com/paulrosen/abcjs) 6.7.2 | MIT |
| [GeneralUser GS](https://github.com/mrbumpy409/GeneralUser-GS) by S. Christian Collins (the sound bank's samples are rendered from it) | [GeneralUser GS license](installer/GeneralUser-GS-LICENSE.txt): free to use in software projects, including commercial ones |
| [pywebview](https://github.com/r0x0r/pywebview) | BSD-3-Clause |
| Other Python dependencies | see each package |
