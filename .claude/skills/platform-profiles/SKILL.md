---
name: platform-profiles
description: Platform targets for Instagram Reels, YouTube Shorts and TikTok (organic and ad) from data/platforms.json - safe zone for text and logos, default caption/text position, bitrate cap, file-size and length limits, CTA, music and disclosure notes. Use when placing text, captions or graphics, choosing length, or checking an export for a platform.
---

# Platform profiles

`data/platforms.json` is the **only** place safe zones, bitrate caps and platform limits are written down. Every number
there cites a source (`sources`: id, URL, date shown, date accessed; ids match `docs/research/sources.md`). Tools read it
through `tools/platforms.py`; agents and skills never repeat the numbers, they ask the tool.

## Which profile a job uses

| Profile | For | Safe zone basis |
|---|---|---|
| `reels` (default) | Instagram Reels, organic | house (y 0.10-0.78, x 0.10-0.90) |
| `reels_ad` | Instagram Reels ads | **published** by Meta |
| `shorts`, `shorts_ad` | YouTube Shorts, organic / ads | house / derived |
| `tiktok`, `tiktok_ad` | TikTok, organic / in-feed ads | house / derived |
| `generic` | any platform: the strictest of all | derived |

Order: `plan.output.platform` (a profile id) → `job.json` `options.platform` + `options.ad` (`ad: true` picks
`<platform>_ad`) → default `reels`. *derived* = the platform publishes overlay files or nothing, not numbers, so the
profile uses the strictest published zone (Meta's Reels ads zone: y 0.14-0.65, x 0.06-0.94); unverified community pixel
figures are never used. *house* = organic posts (no platform publishes numbers): a looser StyleForge default that keeps
clear of the bottom username/caption block and the right-hand buttons. The user chose (Q3) to apply the strict ads zone
only when `options.ad` is true.

## Ask the tool

```bash
<python> tools/platforms.py --job <job>                 # the job's profile, for its plan's frame size
<python> tools/platforms.py --profile reels_ad --width 1080 --height 1920 --fps 30
<python> tools/platforms.py --list
```
Returns `safe_zone` (fractions: top, bottom, left, right), `safe_rect_px` (x0, y0, x1, y1 in output pixels),
`caption_y` (default caption centre = middle of the lower third of the safe area), `text_y` (default text centre =
middle of its upper third), `bitrate_cap_mbps`, `max_file_mb`, `duration_s` [min, max], `length_notes`, `cta_notes`.

## Rules

- All on-screen text, captions, logos and CTAs stay inside `safe_rect_px`. Full-frame effects (light leaks, grain,
  transitions) may cover the frame; text inside them may not leave the zone.
- Leave `captions.style.y` and `texts[].y` out unless matching a reference: the renderer uses the profile defaults.
- Look at placement on stills with the zone drawn: `render_edl.py --job <job> --stage stills --times ... --guides`.
  `finish` and `stills` list `safe_zone_warnings` (an estimate); `tools/qc.py` measures the real ink and fails a render
  whose text or captions leave the zone.
- Export: the renderer caps the video bitrate at the profile's cap; QC fails a file over the profile's `max_file_mb`
  or platform bitrate limit, or outside its duration range.
- Length, CTA, music and disclosure notes are guidance for the plan and the summary to the user, never a block.
- The zones are written for 9:16. On other aspects the same fractions apply (conservative); QC notes the mismatch.

## Changing the data

Edit `data/platforms.json` only with a source: add it to `docs/research/sources.md` first, then cite its id, URL and
date in the profile's `sources`. Mark a zone `published` only when the platform states the numbers itself.
`tests/test_platforms.py` checks that every profile lists the sources it cites.
