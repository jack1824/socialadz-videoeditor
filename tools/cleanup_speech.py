#!/usr/bin/env python3
"""Talking-head clean-up PROPOSALS: long silences, filler words and retakes. Nothing is cut automatically.

For each video in <job>/input (or one --media file) this reads the word transcript (analysis/footage/clipNN_transcript.json
from index_footage.py, or analysis/cleanup/<name>.transcript.json; --transcribe makes one with faster-whisper) and
proposes cuts in SOURCE time:
  silences  pauses of at least --min-silence s (default 0.6) between speech, from Silero VAD (bundled with
            faster-whisper), or from the gaps between words with --no-vad / when VAD is missing
  fillers   words from a per-language list (um, uh, erm...; "like", "you know"... only as low-confidence proposals)
  retakes   a sentence repeated within 30 s (text similarity >= 0.8), or a false start that matches the beginning
            of a later sentence: the earlier take is proposed, the last complete take is kept
Every cut keeps --pad s (default 0.12) of the pause next to the speech it borders and never touches a word it does
not remove. Whisper often leaves filler words out of its transcript (it writes what was meant, not what was said), so
the filler list misses some "um"s; the silence list still catches the pause around them.

Writes <job>/analysis/cleanup.json (or --out): per clip the three lists (each item has an id for Accept / Ignore), and
"if_all_accepted": the kept ranges as plan clips {src, in, out}, the time saved, and a check that no kept range starts
or ends inside a word.

Usage:
  python3 tools/cleanup_speech.py --job JOB [--transcribe] [--lang en] [--min-silence 0.6] [--pad 0.12] [--no-vad]
  python3 tools/cleanup_speech.py --media talk.mp4 --transcript words.json --out cleanup.json
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, list_media, media_info, ok, write_json  # noqa: E402

NOTE = ("Proposals only: nothing is cut until a person accepts it. Whisper often leaves filler words out of the "
        "transcript, so some 'um'/'uh' are missed (the pause around them is usually in the silence list); retakes "
        "are matched on text, so check that the kept take is the good one.")
FILLERS = {  # per language: sure fillers, and words/phrases that are fillers only sometimes (low confidence)
    "en": {"high": {"um", "umm", "uh", "uhh", "uhm", "erm", "er", "ah", "eh", "hmm", "mm", "mhm"},
           "low": {"like", "basically", "actually", "literally", "you know", "i mean", "kind of", "sort of"}},
    "hi": {"high": {"um", "umm", "uh", "hmm", "matlab", "मतलब", "अं", "हम्म"},
           "low": {"toh", "na", "basically", "actually", "like", "you know", "मतलब कि"}},
}
FILLERS["default"] = FILLERS["en"]
RETAKE_SIMILARITY = 0.8
RETAKE_WINDOW = 30.0
SENTENCE_GAP = 0.7


def norm(t: str) -> str:
    return re.sub(r"[^\w' ]+", "", t.lower()).strip()


def vad_segments(media: Path):
    sys.path.insert(0, str(Path(__file__).parent))
    from make_captions import vad_segments as vs  # noqa: E402
    return vs(str(media))


def merge(spans: list[list[float]]) -> list[list[float]]:
    out: list[list[float]] = []
    for a, b in sorted(spans):
        if out and a <= out[-1][1] + 1e-6:
            out[-1][1] = max(out[-1][1], b)
        else:
            out.append([a, b])
    return out


def keep_words(cut: tuple[float, float], words: list[dict], pad: float, drop: set[int]) -> list[tuple[float, float]]:
    """Split a cut so every word not in `drop` keeps its time plus pad (or the room there is)."""
    parts = [cut]
    for k, w in enumerate(words):
        if k in drop:
            continue
        a, b = w["s"] - pad, w["e"] + pad
        nxt = []
        for s, e in parts:
            if b <= s or a >= e:
                nxt.append((s, e))
                continue
            if a > s:
                nxt.append((s, a))
            if b < e:
                nxt.append((b, e))
        parts = nxt
    return [(round(s, 3), round(e, 3)) for s, e in parts if e - s >= 0.15]


def word_bounded(k0: int, k1: int, words: list[dict], pad: float, duration: float) -> tuple[float, float]:
    """Cut for words[k0..k1] (inclusive) plus the pauses around them, keeping up to `pad` next to the neighbours."""
    prev_e = words[k0 - 1]["e"] if k0 > 0 else 0.0
    next_s = words[k1 + 1]["s"] if k1 + 1 < len(words) else duration
    a = prev_e + min(pad, max(words[k0]["s"] - prev_e, 0.0)) if k0 > 0 else max(words[k0]["s"] - pad, 0.0)
    b = next_s - min(pad, max(next_s - words[k1]["e"], 0.0)) if k1 + 1 < len(words) else min(words[k1]["e"] + pad, duration)
    return round(min(a, words[k0]["s"]), 3), round(max(b, words[k1]["e"]), 3)


def silences(words: list[dict], speech: list[tuple[float, float]] | None, duration: float, min_s: float,
             pad: float) -> list[dict]:
    if speech is None:  # from the words
        speech = [(w["s"], w["e"]) for w in words]
    speech = [tuple(x) for x in merge([[a, b] for a, b in speech])]
    edges = [0.0] + [x for a, b in speech for x in (a, b)] + [duration]
    out = []
    for k in range(0, len(edges) - 1, 2):
        a, b = edges[k], edges[k + 1]
        if b - a < min_s:
            continue
        s = a if k == 0 else a + pad
        e = b if k + 2 >= len(edges) - 1 else b - pad
        for s2, e2 in keep_words((s, e), words, pad, set()):
            out.append({"start": s2, "end": e2, "dur": round(e2 - s2, 3), "pause": round(b - a, 3),
                        "where": "start" if k == 0 else "end" if k + 2 >= len(edges) - 1 else "between"})
    return out


def fillers(words: list[dict], lang: str, duration: float, pad: float) -> list[dict]:
    lists = FILLERS.get((lang or "default").split("-")[0], FILLERS["default"])
    toks = [norm(w["w"]) for w in words]
    out, k = [], 0
    while k < len(words):
        hit = None
        if k + 1 < len(words) and f"{toks[k]} {toks[k + 1]}" in lists["low"]:
            hit, n = "low", 2
        elif toks[k] in lists["high"]:
            hit, n = "high", 1
        elif toks[k] in lists["low"]:
            hit, n = "low", 1
        if hit:
            a, b = word_bounded(k, k + n - 1, words, pad, duration)
            out.append({"start": a, "end": b, "word": " ".join(w["w"] for w in words[k:k + n]), "words": [k, k + n],
                        "confidence": hit})
            k += n
        else:
            k += 1
    return out


def sentences(words: list[dict]) -> list[tuple[int, int]]:
    out, start = [], 0
    for k, w in enumerate(words):
        end_here = w["w"][-1:] in ".?!" or (k + 1 < len(words) and words[k + 1]["s"] - w["e"] > SENTENCE_GAP)
        if end_here or k + 1 == len(words):
            out.append((start, k + 1))
            start = k + 1
    return out


def retakes(words: list[dict], duration: float, pad: float, filler_set: set[str]) -> list[dict]:
    """A sentence whose words come again later (within RETAKE_WINDOW s, token similarity >= RETAKE_SIMILARITY,
    fillers ignored, wherever the later take starts - Whisper's punctuation is not trusted) is proposed for removal;
    the LAST matching take is kept. When the earlier take is shorter than the sentence holding the later one, it is
    a false start."""
    sents = sentences(words)
    idx = [k for k, w in enumerate(words) if norm(w["w"]) and norm(w["w"]) not in filler_set]  # content words
    tok = {k: norm(words[k]["w"]) for k in idx}
    sent_of = {k: n for n, (a, b) in enumerate(sents) for k in range(a, b)}
    out = []
    for n, (a, b) in enumerate(sents):
        mine = [k for k in idx if a <= k < b]
        m = len(mine)
        if m < 2:
            continue
        later = [k for k in idx if k >= b and words[k]["s"] - words[a]["s"] <= RETAKE_WINDOW]
        hits = []
        for q in range(len(later)):
            for L in (m - 1, m, m + 1):
                win = later[q:q + L]
                if len(win) < max(2, m - 1):
                    continue
                sim = difflib.SequenceMatcher(None, [tok[k] for k in mine], [tok[k] for k in win], autojunk=False).ratio()
                if sim >= RETAKE_SIMILARITY:
                    hits.append((win, sim))
        if not hits:
            continue
        last = max(h[0][0] for h in hits)  # the latest take; among the windows on it, the best and longest alignment
        same = [h for h in hits if h[0][-1] >= last]
        win, sim = max(same, key=lambda h: (round(h[1], 3), len(h[0]), -h[0][0]))
        ks, ke = sents[sent_of[win[0]]][0], sents[sent_of[win[-1]]][1]
        kept_words = words[min(ks, win[0]):max(ke, win[-1] + 1)]
        kind = "false start" if len(kept_words) > m + 2 and words[win[-1]]["w"][-1:] not in ".?!" and \
            win[-1] + 1 < ke else "repeat"
        s, e = word_bounded(a, b - 1, words, pad, duration)
        out.append({"start": s, "end": e, "text": " ".join(w["w"] for w in words[a:b]), "words": [a, b],
                    "kind": kind, "similarity": round(sim, 2),
                    "kept_take": {"start": words[win[0]]["s"], "end": words[win[-1]]["e"],
                                  "text": " ".join(words[k]["w"] for k in range(win[0], win[-1] + 1))}})
    return out


def if_all_accepted(src: str, cuts: list[dict], words: list[dict], duration: float) -> dict:
    spans = merge([[c["start"], c["end"]] for c in cuts])
    keep, t = [], 0.0
    for a, b in spans:
        if a - t > 0.05:
            keep.append([round(t, 3), round(a, 3)])
        t = max(t, b)
    if duration - t > 0.05:
        keep.append([round(t, 3), round(duration, 3)])
    removed = {k for c in cuts for k in range(*(c.get("words") or [0, 0]))}
    midway = [w["w"] for k, w in enumerate(words) if k not in removed and
              any(w["s"] + 1e-3 < x < w["e"] - 1e-3 for seg in keep for x in seg)]
    cut_s = round(sum(b - a for a, b in spans), 3)
    return {"keep": keep, "cut_s": cut_s, "new_duration": round(duration - cut_s, 3),
            "clips": [{"src": src, "in": a, "out": b, "note": "kept after clean-up"} for a, b in keep],
            "check": {"words_cut_midway": midway}}


def analyse(media: Path, src_rel: str, words: list[dict], lang: str, a) -> dict:
    duration = float(media_info(media).get("duration") or (words[-1]["e"] if words else 0))
    speech = None if a.no_vad else vad_segments(media)
    if speech:  # Whisper stretches words over pauses; move their edges back to where VAD hears speech
        from make_captions import snap_to_speech
        words = [dict(w) for w in words]
        snap_to_speech(words, speech)
    sil = silences(words, speech, duration, a.min_silence, a.pad)
    fil = fillers(words, lang, duration, a.pad)
    lists = FILLERS.get((lang or "default").split("-")[0], FILLERS["default"])
    ret = retakes(words, duration, a.pad, lists["high"])
    for prefix, items in (("s", sil), ("f", fil), ("r", ret)):
        for n, it in enumerate(items, start=1):
            it["id"] = f"{prefix}{n}"
    return {"src": src_rel, "duration": round(duration, 3), "language": lang,
            "speech_source": "words" if speech is None else "vad", "words": len(words),
            "silences": sil, "fillers": fil, "retakes": ret,
            "if_all_accepted": if_all_accepted(src_rel, sil + fil + ret, words, duration)}


def job_transcript(job: Path, video: Path, transcribe: bool) -> tuple[list[dict], str | None, str | None]:
    """Words for an input video: index_footage's clipNN_transcript.json, our own cache, or a new transcription."""
    fdir = job / "analysis" / "footage"
    candidates = []
    try:
        idx = json.loads((fdir / "footage_index.json").read_text())
        for v in idx.get("videos") or []:
            if Path(str(v.get("path", ""))).name == video.name:
                candidates.append(fdir / f"{v['id']}_transcript.json")
    except (OSError, json.JSONDecodeError):
        pass
    own = job / "analysis" / "cleanup" / f"{video.stem}.transcript.json"
    candidates.append(own)
    for c in candidates:
        if c.exists():
            d = json.loads(c.read_text())
            if d.get("words"):
                return d["words"], d.get("language"), str(c.relative_to(job))
    if not transcribe:
        return [], None, None
    from make_captions import save_transcript, snap_to_speech, transcribe as tr, vad_segments as vs
    words, info = tr(str(video))
    segs = vs(str(video))
    if segs:
        snap_to_speech(words, segs)
    save_transcript(own, words, {"source": str(video.relative_to(job)), **info})
    return words, info.get("language"), str(own.relative_to(job))


def main():
    ap = argparse.ArgumentParser(description="Propose silence, filler and retake cuts (never applied automatically).")
    ap.add_argument("--job")
    ap.add_argument("--media", help="one file instead of a job")
    ap.add_argument("--transcript", help="words JSON for --media ({words:[{w,s,e}]})")
    ap.add_argument("--out", help="output JSON (default <job>/analysis/cleanup.json)")
    ap.add_argument("--transcribe", action="store_true", help="transcribe videos that have no transcript yet")
    ap.add_argument("--lang", default=None, help="filler list language (en, hi); default: the transcript's language")
    ap.add_argument("--min-silence", type=float, default=0.6)
    ap.add_argument("--pad", type=float, default=0.12, help="seconds of pause kept next to speech")
    ap.add_argument("--no-vad", action="store_true", help="find silences from word gaps only")
    a = ap.parse_args()
    clips, skipped = [], []
    if a.media:
        media = Path(a.media)
        if not a.transcript:
            die("--media needs --transcript")
        d = json.loads(Path(a.transcript).read_text())
        clips.append(analyse(media, str(media), d.get("words") or [], a.lang or d.get("language") or "en", a))
        out = Path(a.out or media.with_suffix(".cleanup.json"))
    elif a.job:
        job = Path(a.job).resolve()
        vids = list_media(job / "input", kinds=("video",)) if (job / "input").exists() else []
        if not vids:
            die(f"no videos in {job / 'input'}")
        for v in vids:
            words, lang, tpath = job_transcript(job, v, a.transcribe)
            if not words:
                skipped.append({"src": str(v.relative_to(job)), "reason": "no transcript (run with --transcribe) or no speech"})
                continue
            c = analyse(v, str(v.relative_to(job)), words, a.lang or lang or "en", a)
            c["transcript"] = tpath
            clips.append(c)
        out = Path(a.out) if a.out else job / "analysis" / "cleanup.json"
    else:
        die("give --job or --media")
    doc = {"version": 1, "created": time.strftime("%Y-%m-%dT%H:%M:%S"), "note": NOTE,
           "settings": {"min_silence_s": a.min_silence, "pad_s": a.pad, "vad": not a.no_vad,
                        "retake_similarity": RETAKE_SIMILARITY, "retake_window_s": RETAKE_WINDOW},
           "clips": clips, "skipped": skipped}
    write_json(out, doc)
    ok(cleanup=str(out), clips=len(clips), skipped=len(skipped),
       proposals={c["src"]: {"silences": len(c["silences"]), "fillers": len(c["fillers"]), "retakes": len(c["retakes"]),
                             "cut_s": c["if_all_accepted"]["cut_s"]} for c in clips}, note=NOTE)


if __name__ == "__main__":
    main()
