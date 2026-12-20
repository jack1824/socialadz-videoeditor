---
name: creative-brief
description: How to write plan/creative_brief.json before planning a short-form edit - three hook options from real footage, a beat outline, one message and one CTA, an honest length when the footage is short, a coverage table (covered / gap) and a shot list of what to film. Use in the brief stage (creative-director) and when the planner follows an approved brief.
---

# Creative brief

The brief is written by the creative-director as its structured result (schema:
`orchestrator/schemas/creative_brief.json`); the orchestrator saves it as `<job>/plan/creative_brief.json` and
`<job>/plan/shot_list.md`. The user then approves it at gate 1 (picks a hook, edits text, adds footage or skips it).
The approved file has `"approved": true` and the user's choices; the edit-planner follows it.

## Fields

| Field | What goes in |
|---|---|
| `summary` | at most 8 lines for the user: idea, chosen hook, length, biggest gap |
| `goal`, `audience`, `single_message` | one sentence each; the message is what a sound-off viewer must get |
| `platform` | the job's profile id (`reels`, `shorts`, `tiktok`, `generic`, `*_ad`) |
| `length` | `requested_seconds` (0 if none), `recommended_seconds`, `reason` |
| `hooks[3]` | `{id: h1-h3, line, visual, why, footage_refs[]}`; `chosen_hook` = the pick |
| `beats[]` | `{id, purpose, seconds, footage_refs[], gap, gap_note}` in order; seconds sum to the recommended length |
| `on_screen_text[]` | planned text lines (none when the brief forbids text) |
| `vo_script` | sized at about 150 words per minute (2.5 words per second, pauses included: 60 words is about 24 s), one line per beat, or `""`. Each line becomes a timed segment of the optional draft voice (`tools/draft_vo.py --brief <job>`, run by the orchestrator after gate 1 when the user ticks "Make a draft voice-over", never by Claude) |
| `cta` | `{line, at_seconds, how}`: exactly one |
| `music_need` | the user's own licensed track, clip sound or library SFX; never a download |
| `coverage` | `covered[]`, `gaps[{beat, missing}]` |
| `shot_list[]` | `{shot, why, how_to_film, seconds}` per gap worth filming |
| `risks[]` | rights, brand, platform, footage |

`footage_refs` name what you SAW in the contact sheets: `e.mp4 @ 7.0-7.9` (file @ source seconds) or a photo's file name.

## Coverage method

1. Split the user's brief into beats (what it asks to show or say, in order) and the elements inside each beat
   (e.g. "chalk on palms", "plates onto a barbell", "deadlift", "racking the weight").
2. Look at every contact sheet (timestamps are burned in) and the transcripts; match each element to footage.
3. Each beat is covered (footage_refs) or a gap (gap_note says what is missing). Partial cover = the beat is covered
   with a stand-in, and the missing element is a gap in `coverage.gaps`.
4. Gaps worth filming go to `shot_list` with how to film them (vertical, light, framing, a few seconds each).

## Length (honest cuts)

- Requested length: `options.target_seconds`, else a length written in the brief, else the platform's `length_notes`.
- Usable footage: `analysis/preflight.json` `job.total_video_seconds` (+ a few seconds of stills), `flags.prefer_shorter`,
  `flags.suggested_seconds`. Shots that would repeat more than twice, or more than a third of the running time
  reused, mean the footage is short.
- When short: `recommended_seconds` = what the footage carries without obvious repeats (often close to
  `suggested_seconds`), and `reason` says so with the numbers ("21.5 s of clips; 30 s would reuse most shots 2-3 times").
  The shot list then says what to film to reach the requested length. The planner follows `recommended_seconds`.

## Hooks (practitioner patterns, not rules)

The proposition shows in the first 3 s and the hook lands within 1-2 s (platform guidance in `data/platforms.json`
`length_notes` / `cta_notes`). Patterns that work in short-form practice: start on the payoff (show the result, then how);
movement or a reveal in the first second; a question or bold claim as text; a close-up detail before the wide shot;
a pattern break (sound hit + cut). Three hooks must differ in idea, not only in wording, and each must use footage that
exists. A purely visual hook may have an empty `line` (e.g. when the brief forbids text).

## CTA and message

One message, one CTA. Use the brand kit's CTA lines when there is one; put the CTA where the platform notes say
(usually the last 2-3 s, inside the safe zone: `tools/platforms.py --job <job>`). An organic post may use a soft CTA
("follow for part 2"); an ad needs a clear action.

## Inspiration (look, don't copy)

Official libraries the user can browse for formats in their niche: TikTok Creative Center
(https://ads.tiktok.com/business/creativecenter), Meta Ad Library (https://www.facebook.com/ads/library/), Google Ads
Transparency Center (https://adstransparency.google.com/). They are links for the user; job sessions never fetch them.
