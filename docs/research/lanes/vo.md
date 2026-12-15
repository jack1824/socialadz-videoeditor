# Lane `vo`: T26 (Optional draft voice-over with a local TTS)

Branch `lane/vo`, from `origin/feature/research-upgrades` at `f4b3e6d`. Port 4799 (not used: no server needed).
Claude job-session budget $0; spent $0.

## T26: Optional draft voice-over with a local TTS

**Environment (MAIN checkout, git-ignored, not committed)**
- `MAIN/.venv-tts`: made with the same uv CPython the main `.venv` uses
  (`/Users/arpitverma/.local/share/uv/python/cpython-3.12.11-macos-aarch64-none/bin/python3.12 -m venv .venv-tts`;
  `pyvenv.cfg` matches `.venv`'s interpreter). No brew Python.
  Installed with `.venv-tts/bin/python -m pip install --only-binary=:all: -r requirements-tts.txt`: all wheels, nothing
  compiled, about 8 s. The venv is 161 MB. Resolved set: kokoro-onnx 0.6.1, onnxruntime 1.32.0 (macosx_14_0 arm64),
  numpy 2.5.5 (macosx_14_0 arm64), phonemizer 3.6.0, espeakng-loader 0.2.4 (bundles libespeak-ng 1.52 + data),
  attrs, cloudpickle, dlinfo, flatbuffers, joblib, packaging, protobuf, typing_extensions.
- `MAIN/models/kokoro/`: the user pre-approved the INT8 model. Sizes were checked with HEAD requests before the
  download: `kokoro-v1.0.int8.onnx` is 92,361,271 bytes and `voices-v1.0.bin` is 28,214,398 bytes, both under 500 MB.
  The fp32 model (325 MB) and fp16 model (177 MB) were not downloaded. Source:
  `github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/`. The first voices download stalled at 22 MB
  and hit the read timeout. I added three retries with a 60 s read timeout and `.part` cleanup, and the rerun finished
  in 8 s. sha256 values are now pinned in the tool:
  - int8 model `6e742170d309016e5891a994e1ce1559c702a2ccd0075e67ef7157974f6406cb`
  - voices `bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d`

  `--setup` re-verifies these hashes on files that are already present.

**Licences (checked 2026-12-16: GitHub / Hugging Face API licence fields and the wheels' metadata)**

| Component | Licence | Note |
|---|---|---|
| Kokoro-82M weights + voices (hexgrad/Kokoro-82M) | Apache-2.0 | HF `cardData.license` |
| ONNX conversion (taylorchu/kokoro-onnx, re-hosted by thewh1teagle) | MIT | GitHub licence field |
| kokoro-onnx 0.6.1 (thewh1teagle/kokoro-onnx) | MIT | LICENSE in the wheel |
| onnxruntime 1.32.0 | MIT | wheel metadata |
| numpy 2.5.5 | BSD-3-Clause (+ bundled 0BSD/MIT/Zlib/CC0) | wheel metadata |
| phonemizer 3.6.0 (bootphon/phonemizer) | **GPL-3.0+** | wheel metadata classifier |
| espeakng-loader 0.2.4 | no licence declared in the wheel; it bundles **eSpeak NG (GPL-3.0+)** | espeak-ng/espeak-ng GitHub licence field |

The GPL parts are only installed locally in `.venv-tts` and run as a library. They are not committed or
redistributed, and StyleForge's own code doesn't link against them in the main venv. Generated audio isn't covered by
the GPL. If StyleForge is ever packaged with `.venv-tts` included, the GPL terms for phonemizer and eSpeak NG apply to
that package. macOS `say`, F5-TTS and XTTS are not used (licence traps, summaries.md section 2).

**What changed (committed)**
- `tools/draft_vo.py` (new; runs under `.venv-tts/bin/python`, imports only stdlib + numpy + kokoro_onnx lazily, and
  reuses `tools/common.py` for the JSON `ok`/`die` conventions):
  - `--text "..." | --text-file F | --brief JOB` (reads `<job>/plan/creative_brief.json`).
  - `--out X.wav`, default `<job>/work/vo_draft.wav`.
  - `[--voice af_heart] [--pace 150 | --speed X] [--lang] [--gap 0.4]`.
  - `--setup`: download only, size-checked before and after, hash-checked, 500 MB cap, 3 retries.
  - `--download`: download missing files before generating.
  - `--list-voices`: 54 voices; the first letter is the language, the second f/m.
  - Without the model files the tool never downloads on its own. It stops with "Ask the user first, then run once: ...
    --setup".
  - One Kokoro call per script line, with `--gap` silence between lines. Output is resampled 24 to 48 kHz with numpy's
    FFT (band-limited, silence-padded), peak at -3 dBFS, written as a mono 16-bit WAV.
  - Pace fitting: the Kokoro voices speak at about 175-205 wpm at speed 1. The default fits the speed so words per
    total duration land within 8% of 150 wpm, the planning convention used by the creative brief [S30], in 1-3 passes.
    `--speed` fixes the speed instead; `--pace 0` uses speed 1.
  - Writes a sidecar `<out>.json`: `{draft: true, kind, engine, model, voice, lang, speed, text, lines[{text, start,
    end}], source, duration, words, licences, made}`.
  - JSON result: `draft: true`, out, sidecar, duration, sample_rate 48000, channels 1, words, words_per_second,
    words_per_minute, pace_target, voice, lang, speed, passes, lines (per-line output times), load_seconds,
    gen_seconds, realtime_factor, and
    `plan_patch = {"audio": {"voiceover": {"src": "work/vo_draft.wav", "draft": true, "start": 0, "gain_db": 0,
    "voice": "af_heart", "engine": "kokoro"}}}`.
- `requirements-tts.txt` (new): pins plus setup commands and licences in the header.
- `.gitignore`: `.venv-tts/` and `models/kokoro/`.
- `tests/test_draft_vo.py` (new, 8 tests):
  - Six run in the main venv: the 60-word script count, script shapes, brief reading (`vo_script` list,
    `script` string, no script means a clean error), FFT resample keeps length and pitch, WAV format and -3 dBFS peak,
    and missing models give the `--setup` instruction without creating or downloading anything.
  - Two speech tests run only when `.venv-tts/bin/python` (or `SF_TTS_PY`) and the model files (`models/kokoro` or
    `SF_KOKORO_DIR`) exist; otherwise they SKIP. Covered: 60 words from a brief give 20-30 s at 48 kHz mono 16-bit,
    plus the sidecar and plan patch; speed 0.8 is longer than 1.3; an unknown voice gives a clean error.

**Acceptance tests**
1. `A 60-word script produces a WAV between 20 and 30 s long`: **PASS**. The script (gym brief, 4 lines, 60 words) was
   run through `--brief` with the default 150 wpm pace:

   | Voice | Duration | wpm | Speed | Passes | Generation time | Total wall time |
   |---|---|---|---|---|---|---|
   | af_heart (default) | 22.62 s | 159 | 0.8 | 1 | 3.51 s | 4.3 s (incl. 0.5 s model load) |
   | am_michael | 25.35 s | 142 | 0.8 | 1 | 3.91 s | 4.5 s |
   | af_sarah | 22.28 s | 162 | 0.8 | 1 | 3.82 s | 4.5 s |
   | bf_emma | 25.29 s | 142 | 0.719 | 2 | 7.52 s | 8.0 s |
   | bm_george | 23.22 s | 155 | 0.883 | 2 | 10.59 s | 11.3 s |

   Kokoro at speed 1 (`--pace 0`) gives 18.4-18.7 s for af_heart, which is why the pace fitting exists. One pass runs
   at a realtime factor of about 0.15-0.2 on this MacBook Air (CPU onnxruntime; the CoreML provider is available but
   not used), and the model loads in 0.35-0.65 s.
   Intelligibility: faster-whisper `small` (cached, offline) transcribed the af_heart draft word for word (60/60
   words, sequence match 1.0).
2. `The studio labels the clip as a draft voice`: **follow-up** for the UI lane (I don't own `ui/studio.js`). The exact
   code is below.
- `scripts/check.sh` in the worktree passes: 185 python tests, 3 skipped (the 2 speech tests skip because there's no
  `.venv-tts` in the worktree), plus node, compile and doctor. With `SF_TTS_PY`/`SF_KOKORO_DIR` pointed at MAIN, all 8
  draft_vo tests pass in about 10 s.

**Deviations and assumptions**
- **Creative brief schema:** the director lane's schema has not landed in origin as of `f4b3e6d`. `--brief` assumes
  the field from workflow-audit 5.1: `vo_script` as a string (one line per newline) or a list of strings or
  `{text|line}` objects. It also accepts `script`, `voiceover` and `vo`. Recheck when
  `orchestrator/schemas/creative_brief.json` lands.
- **Download only on request:** "ask before downloading" is done by refusing to download unless `--setup` or
  `--download` is given, so the orchestrator or UI asks the user, then calls `--setup`. The INT8 model is downloaded
  now (pre-approved), so this Mac doesn't need to ask again.
- **Default pace:** the default is the planning pace (150 wpm) rather than Kokoro's native rate, so the draft's timing
  means something for the script length.
- **Model location:** models sit in `models/kokoro/` under the repo root of whichever checkout runs the tool.
  `SF_KOKORO_DIR` overrides it. Worktrees need the variable pointed at MAIN.

**Follow-ups (files I don't own; exact)**
1. **Plan field (plan-edit / timeline-edit skills, render lanes):**
   `plan.audio.voiceover = {"src": "work/vo_draft.wav", "draft": true, "start": 0, "gain_db": 0, "voice": "af_heart",
   "engine": "kokoro"}`. A real recording uses the same field with `draft: false` (or no `draft`). The sidecar
   `work/vo_draft.json` also says `draft: true` and holds the per-line times.
2. **`tools/render_edl.py` `finish()`:** mix the voice-over into the bed. Put this right before `fc.append(mix_bed)`
   (after the stems block), and add the voice-over's line spans to the speech segments used for ducking:
   ```python
   vo = au.get("voiceover") or {}
   vsrc = rp(job, vo.get("src")) if vo.get("src") else None
   if vo.get("src") and (not vsrc or not vsrc.exists()):
       die(f"voiceover: source not found: {vo.get('src')}")
   if vsrc:
       cmd += ["-i", str(vsrc.resolve())]
       vst = int(float(vo.get("start", 0)) * 1000)
       fc.append(f"[{n_in}:a]aresample=48000,aformat=channel_layouts=stereo,volume={float(vo.get('gain_db', 0))}dB,"
                 f"adelay={vst}|{vst},apad,atrim=duration={L:.3f}[vox]")
       n_in += 1
       mix_bed = mix_bed.replace("[abed]", "[abed0]") + ";[abed0][vox]amix=inputs=2:duration=first:normalize=0[abed]"
       ainfo["voiceover"] = {"src": vo["src"], "draft": bool(vo.get("draft"))}
   ```
   For music ducking under the voice-over: in `speech_segments()` (or where `segs` is built), when
   `<src without .wav>.json` exists and has `lines`, append
   `(start + line.start, start + line.end)` for each line so timeline ducking also lowers the music under the VO.
3. **`tools/sfx_library.py` `check_rights()`:** block an ad export while a draft voice is in the plan, unless the user
   confirmed. Add this before the final `msg = ...`:
   ```python
   vo = (plan.get("audio") or {}).get("voiceover") or {}
   if vo.get("src") and vo.get("draft"):
       if is_ad and not (jobj.get("options") or {}).get("allow_draft_voice"):
           blocked = True
           reasons.append(f"This job is an ad and its voice-over '{vo['src']}' is still the DRAFT voice (Kokoro). "
                          "Replace it with the real recording (audio.voiceover.src, draft false), or confirm in the "
                          "studio that the draft voice may be exported.")
       else:
           warnings.append(f"Voice-over '{vo['src']}' is a DRAFT voice (Kokoro): replace it with a real recording "
                           "before publishing.")
   ```
   The studio's confirm dialog sets `job.options.allow_draft_voice = true` through the job API.
4. **`ui/studio.js` (UI lane; acceptance 2):**
   - `LANES`: insert `["vo", "VOICE-OVER"]` before `["voice", "CLIP AUDIO"]`.
   - In `drawLanes()` after the music block:
     ```js
     if (au.voiceover?.src) {
       const vo = au.voiceover, d = srcInfo(vo.src).duration || 1;
       block(lanes.vo, { cls: `vo${vo.draft ? " draft" : ""}`, start: Number(vo.start || 0), dur: d, key: "vo", handles: false,
         label: `${vo.draft ? "DRAFT VOICE · " : ""}${vo.src.split("/").pop()}`,
         title: vo.draft ? "Draft voice (Kokoro, made on this computer) for timing only. Replace it with a real recording before publishing." : vo.src });
     }
     ```
   - `selected()`: `if (kind === "vo") return { kind, obj: ((S.plan.audio ||= {}).voiceover ||= {}) };`
   - Inspector branch:
     ```js
     } else if (s?.kind === "vo") {
       obj = s.obj; label = "voice-over";
       html = `<div class="s-h">Voice-over${obj.draft ? ' <b class="draft-tag">DRAFT</b>' : ""}</div>` +
         field(["src", "File", "src", { kinds: ["audio"] }], obj) + field(["start", "Start", "num", { min: 0 }], obj) +
         field(["gain_db", "Gain dB", "range", { min: -20, max: 6, step: 0.5, def: 0 }], obj) +
         (obj.draft ? `<p class="insp-note">Draft voice made with Kokoro on this computer, for timing only. Pick your recorded voice above to replace it.</p>` : "");
     ```
   - In the `bindFields` callback:
     `if (s?.kind === "vo" && obj.src && !/vo_draft\.wav$/.test(obj.src)) obj.draft = false;`
   - `ui/studio.css`:
     ```css
     .blk.vo { background: color-mix(in srgb, var(--c-voice) 30%, transparent); border-color: var(--c-voice); }
     .blk.vo.draft { background: repeating-linear-gradient(45deg, #6b5200 0 8px, #4d3b00 8px 16px); border: 1px dashed #ffcc33; }
     .draft-tag { background: #ffcc33; color: #000; padding: 0 4px; border-radius: 3px; font-size: 10px; }
     ```
   - Export/final render: when `check-rights` returns a block whose message mentions the DRAFT voice, show it with a
     "Export with the draft voice anyway" button that sets `options.allow_draft_voice` and retries.
5. **Orchestrator (director lane, after the brief gate):**
   - `config.mjs`: `export const PY_TTS = fs.existsSync(path.join(ROOT, ".venv-tts/bin/python")) ? path.join(ROOT, ".venv-tts/bin/python") : null;`
   - When the approved brief has `vo_script` and the user ticked "Make a draft voice", run
     `[PY_TTS, "tools/draft_vo.py", "--brief", jobDir]`. It is local and makes no Claude call. Merge `plan_patch` into
     the plan once the plan exists, or pass the WAV path to the planner prompt.
   - If the result's error contains `--setup`, ask the user ("Download the draft voice model, about 120 MB, once?"),
     then run `[PY_TTS, "tools/draft_vo.py", "--setup"]`.
   - `doctor.mjs`: report the draft voice as an optional feature, OK when `.venv-tts/bin/python` exists and
     `.venv-tts/bin/python tools/draft_vo.py --list-voices` succeeds.
6. **`ui/app.js` (brief gate, director/UI lane):** a "Make a draft voice-over" checkbox and voice picker (from
   `--list-voices`; default `af_heart`) on the brief screen, shown only when the brief has `vo_script`.
7. **`.claude/skills/creative-brief/SKILL.md` (director lane):** "Size `vo_script` at about 150 words per minute
   (2.5 words per second, pauses included): 60 words is about 24 s. Write one line per beat; each line becomes a
   timed segment of the draft voice (`tools/draft_vo.py --brief <job>`, run by the orchestrator, not by Claude)."
8. **README.md (setup section):** the three `.venv-tts` commands from the top of `requirements-tts.txt`. The draft voice
   is optional; GPL notes for phonemizer and eSpeak NG as in the table above.
9. **MAIN housekeeping:** until this branch is merged, `MAIN/.venv-tts/` and `MAIN/models/` show as untracked in MAIN's
   `git status`. Don't `git add -A` there before the merge.

**Claude usage:** $0.
