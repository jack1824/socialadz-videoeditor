# Plan summary - "gym" (no reference, brief-driven)

Output: 1080x1920 @30 fps, 30.0 s planned (assembled 30.15 s), 32 shots. No reference, so pacing and grade come from the brief and the footage.
Grade: `analysis/grade.cube` is a manual LUT built for this job (cool steel/teal shadows, warm highlights, S-curve contrast, black floor at about 2.5% so blacks are crushed but not clipped, 22% desaturation). On top of it, `look` sets contrast 1.06, gamma 1.06, vignette, grain 8 and a light sharpen. Before/after: `analysis/grade_preview.jpg`.

| # | Time in output | Source + in/out | Why | Effect |
|---|---|---|---|---|
| 1 | 0.00-1.50 | e.mp4 0.20-1.70 | Dim opening: steel plate rack under cold top light, lifter in mirror | fade from black 0.5 s, slow push 1.0-1.12 |
| 2 | 1.50-2.75 | b.mp4 0.00-1.25 | Cold overhead spots, lifter silhouette | push 1.12-1.2 |
| 3 | 2.75-4.00 | WhatsApp_Video 0.20-1.45 | Wide dark iron gym | push 1.2-1.25 |
| 4 | 4.00-5.00 | e.mp4 2.10-3.10 | Tighter on rack + lifter | push 1.12-1.18 |
| 5 | 5.00-6.00 | b.mp4 1.30-2.30 | Arm curls up | punch 1.3-1.4 |
| 6 | 6.00-6.50 | e.mp4 7.00-7.90 | Accel hit: the camera whips down to the barbell on the floor | 1.8x, white flash |
| 7 | 6.35-6.85 | WhatsApp_Video 5.10-5.85 | Camera move, foreground lifter | 1.5x, whip (smoothleft 0.15) |
| 8 | 6.85-7.60 | b.mp4 2.30-3.05 | Flex | punch 1.0-1.15 |
| 9 | 7.60-8.10 | photo 22.48.22 | Gym floor crowd, energy punch | zoom-out 1.15-1.0 |
| 10 | 8.10-8.60 | e.mp4 4.10-4.85 | Rack, movement behind | 1.5x |
| 11 | 8.60-9.35 | WhatsApp_Video 1.50-3.00 | Speed-ramp feel | 2x, push 1.1-1.3 |
| 12 | 9.35-9.85 | b.mp4 3.05-3.55 | Tight arm | zoom 1.35 |
| 13 | 9.70-10.20 | e.mp4 3.20-4.10 | Whip to rack | 1.8x, smoothup 0.15 |
| 14 | 10.20-10.95 | WhatsApp_Video 5.85-6.60 | Low foreground pass | zoom 1.15 |
| 15 | 10.95-11.70 | e.mp4 5.00-6.50 | People moving through gym | 2x |
| 16 | 11.70-12.20 | b.mp4 3.55-4.05 | Bicep hit | flash, punch 1.25-1.35 |
| 17 | 12.20-12.95 | WhatsApp_Video 6.55-7.30 | Lifter turns | - |
| 18 | 12.80-13.30 | e.mp4 7.30-7.95 | Whip to floor bar (second half of the move) | 1.3x, smoothleft 0.15 |
| 19 | 13.30-14.05 | WhatsApp_Video 3.00-4.50 | Speed-ramp pull-out | 2x, 1.3-1.2 |
| 20 | 14.05-14.80 | b.mp4 5.00-6.10 | Flex wide | 1.47x |
| 21 | 14.80-15.30 | e.mp4 0.00-1.00 | Rack tight | 2x, zoom 1.4 |
| 22 | 15.30-16.05 | WhatsApp_Video 4.50-5.25 | Lifter in mirror | push 1.2-1.3 |
| 23 | 16.05-16.55 | b.mp4 0.00-1.00 | Top light + face tight | 2x, zoom 1.4 |
| 24 | 16.55-17.30 | e.mp4 6.25-7.00 | Rack | zoom 1.2 |
| 25 | 17.30-18.00 | e.mp4 1.70-2.40 | Last push before slow-mo | push 1.3-1.4 |
| 26 | 17.70-19.30 | b.mp4 3.80-4.60 | SLOW-MO: bicep tension | 0.5x (60 fps source, real slow motion), dissolve 0.3, muted |
| 27 | 19.30-20.50 | e.mp4 4.00-4.60 | Lifter through rack, breathing | 0.5x, push 1.15-1.22 |
| 28 | 20.50-21.70 | WhatsApp_Video 2.50-3.10 | Lifter under cold light | 0.5x, zoom 1.35-1.4 |
| 29 | 21.70-23.30 | b.mp4 1.00-1.80 | Arm curls, muscle tension | 0.5x, push 1.3-1.45 |
| 30 | 23.30-24.30 | e.mp4 7.40-7.90 | Camera sinks to the bar on the floor ("final rep" beat) | 0.5x |
| 31 | 24.30-26.90 | b.mp4 4.60-5.90 | Final flex, chest rising | 0.5x, push 1.15-1.3 |
| 32 | 26.60-30.00 | photo 22.45.07 | End hold: low-key shirtless portrait with warm rim light, stillness | dissolve 0.3, slow push 1.0-1.06, focus_x 0.08 |

- **Structure from the brief:** the dim, slower opening runs 0-6 s with shots of 1.0-1.5 s. The accelerating middle runs 6-18 s with 0.5-0.75 s cuts, 3 whip transitions (smoothleft/smoothup 0.15 s), 2 white flash hits and 2x speed-ups for a speed-ramp feel. From 17.7 s it switches to 0.5x slow motion, which is real slow motion because the clips were shot at 60 fps. It ends on a 3.1 s still hold. Pacing: mean shot is about 0.94 s, the median 0.75 s.
- **No text, no captions:** `captions.enabled` is false and `texts` is empty. The job option asked for captions, but the brief explicitly says "no text overlays", and the footage has no speech (all transcripts are empty).
- **No music in `input/`:** I checked, and `footage_index.audio` is empty. With no music there are no beats to cut to, so cuts sit on a 0.25 s grid (most on 0.5 s, i.e. a 120 BPM eighth-note grid) to make syncing to percussion easy later. Clip audio is kept at -10 dB as gritty room tone, and the slow-mo shots are muted. The "low bass fade" and the percussion hits are left to the sound-designer: the flash hits at 6.0 s and 11.7 s, the whips at 6.35, 9.7 and 12.8 s, the slow-mo drop at about 17.7 s, and the fade-out over the last 1.5 s.
- **Footage limits:** all 3 clips are 478x850 phone mirror selfies of the lifter posing and flexing, about 21.5 s in total. There are **no** shots of chalk on palms, plates going onto a barbell, sweat close-ups, deadlifts, rows or dips, and no low-angle tracking shots. I used the closest material instead: the steel plate rack stands in for "plates", the camera dropping to the barbell on the floor (e.mp4 about 7.0-7.9 s) serves as the natural whip and "final rep" beat, the bicep flexes carry the muscle-tension slow motion, and the shirtless low-key photo is the end hold. The ending is a still photo, so there is no visible "racking the weight" or breathing movement. Filling 30 s meant reusing source moments at different speeds and zoom levels (shots 21/1, 23/2, 18/6). Upscaling 478 px sources to 1080 px leaves the image soft; the light sharpen and grain hide some of that.
- **Grade:** this is a manual teal/warm LUT; `make_lut.py` needs a reference, so I did not use it. The shadows lean blue-steel and skin and highlights stay warm. The image is deliberately dim and moody, but the subject stays readable in the stills. Center zooms on e.mp4 were kept at 1.22 or below so the lifter in the mirror does not get cropped off the top.

## Sound

There is no music: none was supplied in `input/`, so nothing was added. All SFX come from the built-in synthesised kit (`tools/make_sfx.py` → `work/sfx/`) and are royalty-free. Three files are processed versions of the kit: `impact_low.wav` is `impact` pitched down 0.6x, `sub_tail.wav` is a synthesised 46 Hz sine bass with a slow decay, and `end_boom.wav` is `impact_low` and `sub_tail` premixed into one file. The 16 cues are timed to `work/timeline.json` after the studio trim of shot 23, which brought the edit to 29.75 s.
- **Opening (0-6 s):** a quiet low boom at 0.25 s as the picture fades up from black (-10 dB). A riser starts at 4.03 s (-10 dB) and builds into the first flash.
- **Fast section (6-17.4 s):** impacts on the flash hits at 6.03 s and 11.80 s (-3 dB), plus lighter impacts at 7.65 s and 14.92 s (-8 dB). Clicks mark the speed-ramp cuts at 8.65 s and 13.40 s (-7 dB). Short whooshes land 0.1 s before each whip, at 6.28, 9.67 and 12.80 s (-6 dB). About 1 cue per 2 cuts, so it doesn't get tiring.
- **Into slow motion:** a riser runs from 15.45 s to 17.45 s (-9 dB). A low sub-drop hits at 17.45 s, where the dissolve into slow motion starts (-2 dB), then a falling swell follows at 17.65 s (-14 dB). The slow-motion shots are muted. A low hit marks the "final rep" at 23.05 s (-6 dB).
- **End hold:** the low boom and bass tail (`end_boom`) starts at 26.35 s, on the dissolve to the portrait (-4 dB). It decays over about 3.4 s, and the 1.5 s `fade_out` on the whole mix finishes it.
- **Levels:** no two cues start within 0.15 s of each other. A test mix measured about -16.9 LUFS with a true peak of -2.3 dBTP. The finish stage normalises to -14 LUFS with a -1.5 dBTP ceiling.
- **Limitation:** `render_edl.py` ignores `audio.clip_audio_gain_db` when there is no music. In that case the clip audio goes into the mix at full level, not -10 dB. The room sound is therefore louder against the SFX than planned, and its own peaks are high. The finish will probably use loudnorm's dynamic mode, which compresses a little. To get true -10 dB room sound, set `gain_db: -10` on each clip that has sound (CLIP AUDIO lane), or fix the no-music path in the tool.
