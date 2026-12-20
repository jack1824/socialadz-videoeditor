---
name: social-captions
description: Word-timed social media captions (karaoke highlight, pop-in) matched to a reference caption style, built from an editable word transcript (work/transcript.json, faster-whisper locally): fix words without re-transcribing, reading-speed rules, .srt sidecar. Use when an edit needs burned-in captions or a caption word is wrong.
---

# Captions that look like the reference

`render_edl.py --stage captions` (also part of `--stage all`) builds `work/captions.ass` and `work/captions.srt` from
`plan.captions.style` and **`work/transcript.json`**. It transcribes `work/assembled.mp4` only when the transcript is
missing or belongs to another cut; otherwise it reuses it, word fixes included. `finish` burns the .ass and copies the
.srt next to the video (`output/captions.srt`). The platform profile sets the default `y` and the widest a line may be
(platform-profiles skill; `<python> tools/platforms.py --job <job>` prints both).

Brand kit: with `brand/brand.json` (brand-kit skill), its caption style (font file, size, colours, outline, case) is
the default UNDER `plan.captions.style`: any key the plan sets wins; a plan `font` drops the brand's font file. The
font is named by the family libass matches in the file (e.g. "Montserrat ExtraBold") and the renderer passes the
brand font folder to libass (`fontsdir`). `SF_BRAND=none`, plan `"brand": false` or `make_captions.py --no-brand`
= no brand.

## `work/transcript.json`

```json
{"version": 1, "source": "work/assembled.mp4", "source_duration": 29.75, "timeline_sig": "3f2a9c1d0b7e4a55",
 "language": "en", "language_probability": 0.98, "model": "small", "created": "2026-12-16T01:40:58",
 "snapped_to_vad": 3, "edited": true,
 "words": [{"w": "Hello", "s": 0.93, "e": 1.10, "conf": 0.91},
           {"w": "dear", "s": 2.28, "e": 2.37, "conf": 1.0, "edited": true}],
 "edits": [{"at": "...", "from": 3, "to": 6, "old": "back to the", "new": "back to dear", "timing": "kept + spread",
            "changed_share": 0.33, "new_to": 6}]}
```
- Times are seconds of the cut (output time). `timeline_sig` fingerprints `work/timeline.json`; a different cut means
  a fresh transcription, **unless the transcript has edits**: then it is kept and the captions stage returns a `note`
  (re-run with `render_edl.py --stage captions --retranscribe` to start over; that drops the fixes).
- `conf` is Whisper's word probability (1.0 for words a person typed). `snapped_to_vad`: words whose start or end
  Whisper stretched into a pause, moved back to the speech found by Silero VAD.
- The renderer's speech-aware ducking (plan-edit skill, `audio.ducking`) also reads the words from this file.

## Fix words (what the studio's caption panel calls)

```bash
<python> tools/make_captions.py --transcript <job>/work/transcript.json --list --width 1080 --height 1920 --style '<captions.style>'
<python> tools/make_captions.py --transcript <job>/work/transcript.json --edit '{"from": 3, "to": 6, "text": "back to dear"}'
```
- `--list` returns the chunks as shown on screen: word range `from`-`to`, `start`/`end`, `text`, `lines`, `cps`,
  `lag`, `flags` (`too_fast`, `short`, `review_numbers_symbols`, `low_confidence`), plus a `check` summary.
- `--edit` replaces words `from`..`to-1` with `text` (a list of edits is allowed). Unchanged words keep their times;
  changed or inserted words are spread over the span they replace. If more than a third of the span changes, the whole
  span is re-timed in proportion to word length. An empty `text` deletes the words. Forced re-alignment (stable-ts) is
  not available: it ships only as source and needs torch + openai-whisper.
- Then render again (`--stage all` or the studio's Render final): no transcription happens.
- Numbers and symbols (`300%`, `$20`, dates) are flagged for review: Whisper writes them inconsistently.

## Reading rules (built in; QC checks the same)

- At most 2 lines per chunk. A chunk that would need a smaller font is split between words instead.
- At most 20 characters per second (Netflix adult guideline) and at least 0.4 s on screen (0.25 s in `word` mode).
  When speech is faster, neighbouring chunks are merged (up to 2 lines / 42 characters) and captions may run up to
  1.5 s behind the voice, catching up in pauses. Chunks that still break the rule are flagged `too_fast`; QC fails the
  render when more than 10% of chunks do. Fix by trimming words (`--edit`), or accept it for very fast speech.

## Style keys → what to copy from the reference frames

| key | default | read from the reference |
|---|---|---|
| `font` | Arial | weight/shape; must be installed on this machine (fallback is automatic) |
| `size` | 0.055 | cap height ÷ frame height ≈ size × 0.7 |
| `uppercase` | true | ALL CAPS vs sentence case (the .srt uses the same case as the burned text) |
| `primary` / `highlight` | #FFFFFF / #FFE14D | normal word colour / active word colour |
| `outline`, `outline_color`, `shadow` | 6, #000000, 0 | stroke thickness in px at 1080 wide |
| `y` | profile `caption_y` | vertical centre (0 top, 1 bottom). Leave it out: the default is the middle of the lower third of the profile's safe zone. Set it only to match the reference, and only inside the profile's safe zone |
| `max_words` | 3 | words per chunk (more when speech is too fast to read) |
| `mode` | highlight | `highlight` (karaoke), `plain` (whole chunk), `word` (one word at a time) |
| `animation` | pop | `pop` scale-in per chunk, or `none` |

Direct use outside a job: `--media <file> --transcript <out.json> --out <file.ass> [--srt <file.srt>]`, or
`--words <any {words:[...]} file>` (e.g. `analysis/footage/clip00_transcript.json`) to caption without transcribing.
Model size: env `SF_WHISPER_MODEL` (`small` default; `medium`/`large-v3` for accuracy, `base` for speed).
Non-English speech works; Hinglish/mixed speech is best with `medium`+.
If there is no speech, disable captions and say so — don't fabricate text.
Check placement on stills with the safe zone drawn: `render_edl.py --job <job> --stage stills --times ... --guides`;
QC (`tools/qc.py`) measures the caption ink against the zone and the reading speed.
