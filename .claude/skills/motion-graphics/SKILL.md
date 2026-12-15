---
name: motion-graphics
description: Make animated titles, lower thirds, kinetic text and motion inserts for an edit - built-in transparent title renderer, plus how to hand off to HyperFrames, iart motion-skills or Barty-Bart motion-graphics when installed - and place the results on the timeline. Use for any animated graphic request.
---

# Motion graphics

## 1. Built-in (always available): `tools/make_title.py`
```bash
<python> tools/make_title.py --text "3 MISTAKES" --out <job>/work/graphics/hook.webm \
  --width 1000 --height 240 --duration 1.8 --anim pop --size 120 --color "#FFFFFF" --box "#2442C9"
```
`--anim`: `pop` (scale in), `punch` (scale with overshoot - emphasis), `slide` (rise in), `fade`, `type` (letters reveal).
Options: `--stroke 6 --stroke-color "#000000" --font "Montserrat ExtraBold"` or `--fontfile path.ttf`, `--box ""` for no bar.
Size the canvas to the text (width ≈ 0.9 × frame width for titles, ≈ 0.6 for lower thirds), then place with `overlays[].width`.

## 2. Add-on engines
In a StyleForge job only the skills the stage lists are loaded: HyperFrames (`hyperframes`, `hyperframes-cli`),
`lower-thirds` and `animation-principles`. The other rows are for interactive sessions in the repo.

| Need | Add-on | Notes |
|---|---|---|
| Kinetic type sequences, captions as design, HTML/CSS/GSAP animation, data viz | **HyperFrames** (`heygen-com/hyperframes`) | `npx hyperframes init <job>/work/graphics/<name>` → edit → `npx hyperframes render`. Needs Node 22.19+. Renders MP4: use as a full-frame insert in `clips`, or ask its skill for a transparent export if supported (check `npx hyperframes render --help`). |
| Explainers, lower thirds, chart animation, talking-head B-roll | **iart-ai/motion-skills** | Follow its skill; export to `work/graphics/`. |
| B-roll timed to speech, object separation, beat-locked hype promos, SFX | **Barty-Bart/motion-graphics** | Its `motion-broll` skill reads a transcript - use `analysis/footage/clipNN_transcript.json`. |
| 3D objects / product spins | **cloudai-x/threejs-skills** | Build a three.js scene, render frames with HyperFrames or Playwright, encode to webm with alpha. |

Always copy the final file into `<job>/work/graphics/` so the studio library shows it.

## 3. Place it
- Overlay (transparent, on top of footage): `plan.overlays.append({src, start, end, x:0.5, y:0.18, width:0.85, fade:0.15})`.
- Opaque full-frame insert: add to `plan.clips` with `duration` at the right index (shifts everything after it).
- Text that only needs to appear (no animation) can stay a `texts[]` item - cheaper.
- Behind the person ("text behind subject"): add `"behind_subject": true` to the overlay or `texts[]` item. The renderer
  draws it on the picture and lays the person back on top, using an Apple Vision person mask made from the cut
  (`tools/subject_mask.py`, cached in `work/masks/`). Only for people (not objects), each marked range under 5 s
  (longer ones are drawn on top, with a note), about 0.5 s of work per second of 1080p. Big bold titles that the
  person half-covers read best; check the moment on stills (`render_edl.py --stage stills --times ...`).

## 4. Taste
Match the reference: same weight/case, same colour family as captions/grade, same placement. One idea per graphic,
on screen ≥ 0.8 s per 3 words, enter on a beat or a cut, never cover faces (check stills).
