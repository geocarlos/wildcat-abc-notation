"""The offline sound bank: which General MIDI instruments are bundled and how requests map onto them.

abcjs fetches one sample per instrument and pitch from ``<soundFontUrl><instrument>-mp3/<Note>.mp3``
(for example ``violin-mp3/Db4.mp3``). Bundling all 128 GM programs would add hundreds of MB, so the
bank holds one or more representatives per GM family, each over its useful pitch range. The server
maps every request onto them: a program that is not bundled plays its family's representative, and a
pitch outside a representative's range plays the piano, which covers all 88 keys.

``tools/make_soundbank.py`` renders the bank from a SoundFont with this same table, so the build and
the app cannot disagree.
"""

from __future__ import annotations

import re
from pathlib import Path

# abcjs's instrument names (src/synth/instrument-index-to-name.js): GM program number -> name.
GM_NAMES: tuple[str, ...] = (
    "acoustic_grand_piano", "bright_acoustic_piano", "electric_grand_piano", "honkytonk_piano",
    "electric_piano_1", "electric_piano_2", "harpsichord", "clavinet",
    "celesta", "glockenspiel", "music_box", "vibraphone",
    "marimba", "xylophone", "tubular_bells", "dulcimer",
    "drawbar_organ", "percussive_organ", "rock_organ", "church_organ",
    "reed_organ", "accordion", "harmonica", "tango_accordion",
    "acoustic_guitar_nylon", "acoustic_guitar_steel", "electric_guitar_jazz", "electric_guitar_clean",
    "electric_guitar_muted", "overdriven_guitar", "distortion_guitar", "guitar_harmonics",
    "acoustic_bass", "electric_bass_finger", "electric_bass_pick", "fretless_bass",
    "slap_bass_1", "slap_bass_2", "synth_bass_1", "synth_bass_2",
    "violin", "viola", "cello", "contrabass",
    "tremolo_strings", "pizzicato_strings", "orchestral_harp", "timpani",
    "string_ensemble_1", "string_ensemble_2", "synth_strings_1", "synth_strings_2",
    "choir_aahs", "voice_oohs", "synth_choir", "orchestra_hit",
    "trumpet", "trombone", "tuba", "muted_trumpet",
    "french_horn", "brass_section", "synth_brass_1", "synth_brass_2",
    "soprano_sax", "alto_sax", "tenor_sax", "baritone_sax",
    "oboe", "english_horn", "bassoon", "clarinet",
    "piccolo", "flute", "recorder", "pan_flute",
    "blown_bottle", "shakuhachi", "whistle", "ocarina",
    "lead_1_square", "lead_2_sawtooth", "lead_3_calliope", "lead_4_chiff",
    "lead_5_charang", "lead_6_voice", "lead_7_fifths", "lead_8_bass_lead",
    "pad_1_new_age", "pad_2_warm", "pad_3_polysynth", "pad_4_choir",
    "pad_5_bowed", "pad_6_metallic", "pad_7_halo", "pad_8_sweep",
    "fx_1_rain", "fx_2_soundtrack", "fx_3_crystal", "fx_4_atmosphere",
    "fx_5_brightness", "fx_6_goblins", "fx_7_echoes", "fx_8_scifi",
    "sitar", "banjo", "shamisen", "koto",
    "kalimba", "bagpipe", "fiddle", "shanai",
    "tinkle_bell", "agogo", "steel_drums", "woodblock",
    "taiko_drum", "melodic_tom", "synth_drum", "reverse_cymbal",
    "guitar_fret_noise", "breath_noise", "seashore", "bird_tweet",
    "telephone_ring", "helicopter", "applause", "gunshot",
)
assert len(GM_NAMES) == 128

PERCUSSION = "percussion"  # abcjs's name for the GM drum kit (MIDI channel 10)


class Voice:
    """A bundled instrument: GM program, pitch range rendered, and whether it sustains."""

    __slots__ = ("program", "low", "high", "sustain")

    def __init__(self, program: int, low: int, high: int, sustain: bool) -> None:
        self.program, self.low, self.high, self.sustain = program, low, high, sustain

    @property
    def name(self) -> str:
        return GM_NAMES[self.program]


# Ranges are the instrument's practical range plus a few semitones of slack (MIDI note numbers).
BUNDLED: tuple[Voice, ...] = (
    Voice(0, 21, 108, False),    # acoustic grand piano: the fallback for every pitch
    Voice(4, 28, 103, False),    # electric piano
    Voice(6, 29, 93, False),     # harpsichord
    Voice(11, 48, 96, False),    # vibraphone (chromatic percussion)
    Voice(19, 24, 96, True),     # church organ
    Voice(21, 29, 96, True),     # accordion
    Voice(24, 36, 88, False),    # nylon guitar
    Voice(25, 36, 88, False),    # steel guitar
    Voice(32, 23, 67, False),    # acoustic bass
    Voice(40, 53, 103, True),    # violin
    Voice(42, 33, 81, True),     # cello
    Voice(45, 28, 96, False),    # pizzicato strings
    Voice(46, 24, 103, False),   # harp
    Voice(48, 28, 103, True),    # string ensemble
    Voice(52, 36, 84, True),     # choir
    Voice(56, 50, 88, True),     # trumpet
    Voice(60, 33, 79, True),     # french horn
    Voice(65, 46, 84, True),     # alto sax
    Voice(68, 55, 93, True),     # oboe
    Voice(71, 48, 96, True),     # clarinet
    Voice(73, 57, 100, True),    # flute
    Voice(78, 60, 100, True),    # whistle
    Voice(80, 36, 96, True),     # square lead
    Voice(89, 36, 96, True),     # warm pad
    Voice(105, 45, 88, False),   # banjo
    Voice(109, 53, 84, True),    # bagpipe
)
BUNDLED_BY_PROGRAM = {v.program: v for v in BUNDLED}

DRUM_LOW, DRUM_HIGH = 27, 87  # GM percussion key map (plus the GS extras below 35)

# Programs that are not bundled -> the bundled program that plays them.
# Anything not listed falls back by GM family (blocks of 8) to FAMILY_DEFAULT.
ALIASES: dict[int, int] = {
    1: 0, 2: 0, 3: 0, 5: 4, 7: 6,
    16: 19, 17: 19, 18: 19, 20: 21, 22: 21, 23: 21,
    41: 40, 43: 42, 44: 48, 47: 32,
    61: 60, 57: 60, 58: 60, 59: 56,
    64: 65, 66: 65, 67: 65, 69: 68, 70: 68,
    72: 73, 74: 78, 75: 73, 76: 73, 77: 73, 79: 78,
    104: 105, 106: 105, 107: 46, 108: 11, 110: 40, 111: 68,
    112: 11, 114: 11,
}
FAMILY_DEFAULT: dict[int, int] = {
    0: 0, 1: 11, 2: 19, 3: 25, 4: 32, 5: 40, 6: 48, 7: 56,
    8: 65, 9: 73, 10: 80, 11: 89, 12: 89, 13: 105, 14: 11, 15: 89,
}

NOTE_NAMES = ("C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B")
_NOTE_RE = re.compile(r"^(C|Db|D|Eb|E|F|Gb|G|Ab|A|Bb|B)(-?\d)$")


def note_name(midi: int) -> str:
    """abcjs's pitch name: 60 -> 'C4', 61 -> 'Db4'."""
    return f"{NOTE_NAMES[midi % 12]}{midi // 12 - 1}"


def parse_note(name: str) -> int | None:
    m = _NOTE_RE.match(name)
    if not m:
        return None
    return NOTE_NAMES.index(m.group(1)) + (int(m.group(2)) + 1) * 12


def bundled_program_for(program: int) -> int:
    if program in BUNDLED_BY_PROGRAM:
        return program
    if program in ALIASES:
        return ALIASES[program]
    return FAMILY_DEFAULT[program // 8]


def sample_candidates(instrument: str, note: str) -> list[str]:
    """Relative paths (``<name>-mp3/<Note>.mp3``) to try, best first, for one abcjs request."""
    midi = parse_note(note)
    if midi is None:
        return []
    if instrument == PERCUSSION:
        return [f"{PERCUSSION}-mp3/{note}.mp3"] if DRUM_LOW <= midi <= DRUM_HIGH else []
    try:
        program = GM_NAMES.index(instrument)
    except ValueError:
        return []
    out = []
    voice = BUNDLED_BY_PROGRAM[bundled_program_for(program)]
    if voice.low <= midi <= voice.high:
        out.append(f"{voice.name}-mp3/{note}.mp3")
    piano = BUNDLED_BY_PROGRAM[0]
    if voice is not piano and piano.low <= midi <= piano.high:
        out.append(f"{piano.name}-mp3/{note}.mp3")
    return out


def find_sample(bank_dir: Path, instrument: str, note: str) -> Path | None:
    for rel in sample_candidates(instrument, note):
        p = bank_dir / rel
        if p.is_file():
            return p
    return None


def is_complete(bank_dir: Path) -> bool:
    """True when the bank looks rendered (the piano is present)."""
    return (bank_dir / f"{GM_NAMES[0]}-mp3" / "C4.mp3").is_file()
