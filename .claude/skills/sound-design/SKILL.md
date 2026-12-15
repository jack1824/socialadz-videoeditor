---
name: sound-design
description: Sound effects and music for short-form edits - pick CC0 sounds from the built-in library (tools/sfx_library.py), placement and level rules for whooshes, pops, hits and risers, music only from the user's own licensed tracks, music start/drop alignment, and the job's rights.json record. Use when adding SFX, music or adjusting audio.
---

# Sound design

## Sound effects: from the library only
`library/sfx/` holds 89 CC0 sounds (48 kHz WAV) in 9 categories: whoosh, hit, riser, pop, click, ding, glitch, paper,
ambience. Every one may be used in ads; licences in `library/sfx/LICENSES.md`.

```bash
<python> tools/sfx_library.py --list [--category whoosh]        # names, durations, loudness (lufs_m_max), what
<python> tools/sfx_library.py --copy whoosh:3,hit-metal-clang,riser,pop:2 --job <job>
```
- `--copy` takes names, `CATEGORY` or `CATEGORY:N` (the next N variants this job has not used yet). It copies them to
  `<job>/work/sfx/<name>.wav`, adds a `rights.json` entry for each, and prints `src` (the plan path) and
  `suggested_gain_db` (the sound's loudest moment `--under-db`, default 9, dB below the clip-audio bed; `--bed-lufs X`
  to set the bed yourself, e.g. the music's loudness + `music_gain_db`). Copy everything you need in **one** call.
- Do not synthesise, generate or download sounds in a job: no numpy/ffmpeg tone tricks, no `tools/make_sfx.py` (a
  dev fallback only), no web downloads. User-supplied SFX in `<job>/input/` are fine; `--check-rights` lists them
  as "not from the library" so the user can confirm their licence.
- No Mixkit, Sonniss, Pixabay or platform-library files, ever.

## Placement (`plan.sfx[] = {src, start, gain_db}`; output seconds from `work/timeline.json`)
| Moment | Category (e.g.) | Start | Gain |
|---|---|---|---|
| Whip/slide/zoom transition | `whoosh` (`whoosh-snap`, `whoosh-tiny` for ≤0.3 s xfades) | transition start − 0.10 (`whoosh-reverse`: cut − 0.5) | suggested |
| Text or graphic appears | `pop` or `click` | its `start` | suggested − 3 |
| Drop / flash / big reveal / slam | `hit` (`hit-metal-clang` for gym/weights, `hit-deep-boom`, `hit-cinematic`) | exact frame | suggested + 3 |
| Build into the drop | `riser` | moment − the riser's duration (it must end on the hit) | suggested |
| Number, checkmark, price, CTA | `ding` | moment | suggested − 3 |
| Glitch/pixelize transition, "wait" beat | `glitch` | transition start | suggested |
| Photo/card flips, collage | `paper` | the move | suggested |
| Gap under a cut or a silent photo | `ambience` (trim with the clip; very low) | gap start | −30 to −24 |

Rules
- **One SFX per motivated event**: a cut that changes something, an element appearing, a drop, a reveal, a number.
  Not every cut. Match the reference's density (`style_profile.audio.sfx`); if none is described, at most one SFX per
  2-3 cuts.
- **Rotate variants**: never the same file on two events in a row; use `whoosh:3` etc. and alternate.
- Never two effects within 0.15 s. No SFX under important spoken words unless it is a pop on a caption keyword.
- **Levels: 6-12 dB under speech** (the `--under-db` default 9 lands there). Music-led montage with no speech: sit
  3-6 dB under the music bed (`--under-db 4 --bed-lufs <music loudness + music_gain_db>`). Hits may go up to the bed.
- **Loudness stays -14 LUFS**: the finish stage normalises the whole mix to `audio.target_lufs` (default -14,
  true peak -1.5 dBTP). Do not normalise SFX or add loudnorm anywhere else; other skills' loudness targets
  (e.g. the `sound-effects` add-on) do not apply to jobs.

## Music: the user's own tracks only
- Never download music and never generate a music bed for a job. If the brief needs music and none is supplied, say
  so in your summary instead.
- Tracks live in `library/music/` (or the job's `input/`), each with a sidecar `<track>.licence.json`
  (format in `library/music/README.md`: `source`, `licence`, `allowed_uses.ads` true/false, `proof`, ...).
  `<python> tools/sfx_library.py --music-list` shows usable tracks and whether they may be used in ads.
- Use one: `<python> tools/sfx_library.py --music library/music/<track> --job <job>` → copies it to
  `work/music/`, records it in `rights.json`, prints the path for `plan.audio.music`. It refuses a track with no or
  an incomplete sidecar.
- `beats.py --start <music_start>` gives `drop_at` (relative to the edit). To land the drop on output time T:
  `music_start_new = music_start + drop_at − T` (≥ 0).
- Talking-head: `music_gain_db` −10 to −6, `audio.ducking: "auto"` (music ducks only while someone speaks, keyed by
  the transcript or voice detection; `duck_db` 8-12) and `audio.voice_chain: "light"` ("strong" for noisy rooms). Check
  `voice_to_music_db` in the finish result: talk should sit 10-20 dB above the music. Music-led montage: −3 to 0,
  `keep_clip_audio: false` unless clip sound matters. `fade_out` 0.5–1.5 s.

## Rights record: `<job>/rights.json`
Written by `sfx_library.py --copy` and `--music` (never by hand). One entry per file the plan uses:
```json
{
  "version": 1,
  "job": "<job id>",
  "items": [
    {"kind": "sfx", "name": "whoosh-classic", "file": "work/sfx/whoosh-classic.wav",
     "library_file": "library/sfx/whoosh/whoosh-classic.wav", "licence": "CC0",
     "licence_url": "https://creativecommons.org/publicdomain/zero/1.0/", "author": "qubodup",
     "source": "https://freesound.org/people/qubodup/sounds/60013/", "commercial_use": true, "ads": true,
     "attribution_required": false, "added": "2026-12-16T10:00:00+05:30"},
    {"kind": "music", "name": "Morning Run", "file": "work/music/morning-run.mp3",
     "origin": "library/music/morning-run.mp3", "sidecar": "library/music/morning-run.licence.json",
     "source": "Composed and recorded by me", "licence": "Own work", "owner": "...",
     "allowed_uses": {"ads": true, "organic_social": true}, "ads": true, "platforms": ["any"], "expires": null,
     "attribution": "", "proof": "proof/morning-run-project.png", "proof_found": true, "added": "..."}
  ]
}
```
Before handing back: `<python> tools/sfx_library.py --check-rights --job <job>` → `blocked`, `message`, `warnings`.
An ad job (`job.json` `options.ad: true`) is **blocked** when its music has no licence record, the licence excludes
ads, or it has expired; a normal job only gets warnings. Report any warning in your summary.

Bash budget for a sound pass: `--list`, one `--copy`, `beats.py` only if there is music, `--check-rights`. Edit the
plan with the Edit tool.
