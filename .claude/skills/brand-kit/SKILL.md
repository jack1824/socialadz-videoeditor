---
name: brand-kit
description: The user's brand kit (brand/brand.json) - name, tagline, CTA lines, tone do/don't, colours, fonts with licences, logo, caption and title style, intro length cap, end card and lower third - how to read it with tools/brand.py, which tools apply it by default, and how to add the brand end card and lower third templates to an edit. Use when an edit, title, caption, CTA, end card, lower third or logo should look and sound like the user's brand, or when the brief mentions branding.
---

# Brand kit

The user keeps their brand in ONE file, `brand/brand.json` (every field: `brand/README.md`). Tools apply it by
default, so a brief never has to repeat colours or fonts. Follow it unless the brief explicitly asks for something
else (then say so in your summary).

## Read it

```bash
<python> tools/brand.py --summary [--platform <profile id>]   # <= 10 lines: name, colours, fonts, tone, CTA, intro cap
<python> tools/brand.py                                       # the whole resolved brand (colour roles -> hex, font files)
<python> tools/brand.py --template-props end-card             # what a brand template gets
```
`{"ok": true, "brand": null}` means there is no brand kit: use the tools' own defaults and do not invent a brand.
The `platforms.<id>` block of the file is merged in for that platform (pass the job's profile id from
`tools/platforms.py --job <job>`).

## What applies it for you (do not re-type its values)

| Tool | Takes from the brand when you do not pass the option |
|---|---|
| `tools/make_title.py` | text colour, stroke, stroke colour, box, the heading font file (`text_style`); `--no-brand` for the old look |
| `tools/render_template.py --template end-card / lower-third` | every empty text/colour, the fonts, the logo, the length (`end_card` / `lower_third`) |
| `tools/brand.py caption_defaults()` | caption font, size, colours, outline (make_captions.py reads it once its follow-up lands) |

## Rules

- **Hook first.** Branding before the hook (logo sting, intro, name card) takes at most `intro_max_seconds`
  (default 3 s); TikTok and Reels viewers leave in the first seconds. Brand early but subtly (a small logo bug or the
  brand colours), not a long intro.
- **One CTA**, from `cta.lines` (default first), in the last seconds or on the end card. Do not invent new CTA wording
  when the kit has lines; never stack two CTAs.
- **Tone:** follow `tone.do`, avoid everything in `tone.dont` in on-screen text, captions and summaries.
- **Colours:** text in `colors.text` (or white on busy footage), highlights in `colors.accent` /
  `colors.caption_highlight`; never put accent text on an accent background.
- **Fonts:** only the kit's font files (they carry licences). Never download or name other fonts.
- **Logo:** only `logo.file`; never trace, recreate or generate a logo. No logo file: use the name's first letter
  (the end card does this) or nothing.
- **Safe zone:** brand graphics follow the job's platform profile like all text (platform-profiles skill); the two
  brand templates place themselves inside it.

## End card and lower third in an edit (no Claude render, local HyperFrames)

```bash
# end card: an MP4 clip in the job; append the returned plan_clip to plan.clips (last clip)
<python> tools/render_template.py --template end-card --job <job> --props '{}' --clip <job>/work/graphics/end_card.mp4
# lower third: a transparent WebM; put the returned plan_overlay into plan.overlays and set start/end
<python> tools/render_template.py --template lower-third --job <job> --props '{"name": "Ana Ruiz", "role": "Strength coach"}' \
    --overlay <job>/work/graphics/lower_third.webm
```
- `--props '{}'` = all brand values; pass only what differs (e.g. a different `cta` from `cta.lines`).
- Both need `options.aspect` of the job (or `--aspect`); they never touch `plan/` or `output/`.
- Length: the brand's `end_card.seconds` / `lower_third.seconds` (2-6 s); `{"seconds": 3}` overrides.
- The result JSON has `plan_clip` / `plan_overlay` ready to paste, plus `safe_zone` and `brand.filled`.
