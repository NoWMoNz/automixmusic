import numpy as np
import pytest

from app import dj
from tests.synth import track

C_MAJOR = [["C", "E", "G"], ["F", "A", "C"], ["G", "B", "D"], ["C", "E", "G"]]
A_MINOR = [["A", "C", "E"], ["D", "F", "A"], ["E", "G#", "B"], ["A", "C", "E"]]


@pytest.fixture(scope="module")
def groove128():
    y, sr, first = track(128, C_MAJOR)
    return dj.analyze_dj(y, sr), first


def test_bpm_is_detected(groove128):
    info, _ = groove128
    assert info["bpm"] == pytest.approx(128, abs=1.0)


def test_beats_are_evenly_spaced_at_the_tempo(groove128):
    info, _ = groove128
    gaps = np.diff(info["beats"])
    assert np.median(gaps) == pytest.approx(60 / 128, abs=0.01)
    assert len(info["beats"]) > 60


def test_downbeat_lands_on_the_first_beat_of_a_bar(groove128):
    info, first = groove128
    t = info["beats"][info["downbeat"]]
    bar = 4 * 60 / 128
    phase = ((t - first) / bar) % 1.0
    assert min(phase, 1 - phase) < 0.05, f"downbeat at {t:.3f}s is {phase:.2f} bars off"


def test_key_c_major(groove128):
    info, _ = groove128
    assert info["key"] == "C major"
    assert info["camelot"] == "8B"


def test_key_a_minor_and_other_tempo():
    y, sr, _ = track(100, A_MINOR)
    info = dj.analyze_dj(y, sr)
    assert info["key"] == "A minor"
    assert info["camelot"] == "8A"
    assert info["bpm"] == pytest.approx(100, abs=1.0)


@pytest.mark.parametrize("pc,mode,code", [(0, "major", "8B"), (9, "minor", "8A"), (7, "major", "9B"),
                                          (4, "minor", "9A"), (2, "major", "10B"), (11, "minor", "10A"),
                                          (5, "major", "7B"), (6, "major", "2B")])
def test_camelot_codes(pc, mode, code):
    assert dj.camelot(pc, mode) == code


def test_silence_gives_no_tempo_or_key():
    info = dj.analyze_dj(np.zeros(22050 * 10, dtype=np.float32), 22050)
    assert info == {"bpm": None, "beats": [], "downbeat": 0, "key": None, "camelot": None}
