# Brand kit

One file sets your brand for every edit: **`brand/brand.json`**. Fill it in once; captions, titles, the end card and
lower-third templates (and, once wired, the Claude stages) take their text, colours and fonts from it, so a brief never
has to repeat them. It ships with placeholder values (the StyleForge magic-intro text and colours, OFL fonts from this
repo) - replace them with yours.

- Check it: `.venv/bin/python tools/brand.py --check` (errors name the field and what to do).
- See what tools get: `tools/brand.py` (resolved brand), `--summary` (the short note for prompts),
  `--template-props end-card` (what a template gets), `--platform tiktok` (with that platform's overrides).
- No brand: delete `brand/brand.json` or set `SF_BRAND=none`; every tool then behaves exactly as before the kit
  existed. `SF_BRAND=/path/other.json` points at another kit (tests, a second brand).
- Paths in the file are relative to the repo root (or absolute). Put your own files in `brand/logo/` and
  `brand/fonts/<family>/` (font files always with their licence file next to them).

## Fields

Every field is optional except `name`; a missing field takes the default below. "Colour" means `#RRGGBB` (or `#RGB`)
**or the name of a colour in `colors`** (e.g. `"accent"`), so changing one colour changes everything that refers to it.

| Field | Type | Default | Who reads it |
|---|---|---|---|
| `version` | number | `1` | `tools/brand.py` (format version of this file) |
| `placeholder` | true/false | `false` | prompt summary (`tools/brand.py --summary`): while `true` (the shipped kit), agents use only the fonts and colours as neutral defaults and add no brand name, logo, end card, lower third or brand CTA unless the brief asks. Saving the kit from the Brand page sets it to `false`; set it to `false` yourself when you edit this file |
| `name` | text, required, <= 30 chars | - | end card (name), lower third (name), prompt summary, `--template-props magic-school` (title) |
| `tagline` | text, <= 48 | `""` | end card (under the name, if `end_card.show_tagline`), lower third (role when there is no handle), prompt summary |
| `end_line` | text, <= 32 | `""` | magic-school end line via `--template-props`; CTA fallback when `cta` is empty |
| `handle` | text, <= 30 (e.g. `@styleforge`) | `""` | end card (under the button; empty hides it), lower third (role), prompt summary |
| `website` | text | `""` | prompt summary later (T11 brief); no template shows it yet |
| `logo.file` | path to `.png` / `.svg` / `.webp` (transparent) | `""` (none) | end card (shown in the ring; empty: the name's first letter in a ring), later overlays (T22) |
| `logo.placement` | `top-left`, `top-right`, `bottom-left`, `bottom-right`, `center` | `top-right` | logo bug overlay (UI/render follow-up) |
| `logo.max_width` | fraction of the frame width, 0.04-0.5 | `0.16` | logo bug overlay (follow-up) |
| `logo.min_px` | px | `96` | logo bug overlay: never drawn smaller (follow-up) |
| `logo.opacity` | 0.1-1 | `1.0` | logo bug overlay (follow-up) |
| `colors.primary` | colour | `#13235A` | end card glow + monogram disc, lower-third backdrop, prompt summary |
| `colors.accent` | colour | `#E8B85A` | end card ring/letter/rule/button/handle, lower-third stripe, magic-school accent via `--template-props` |
| `colors.text` | colour | `#F6E7C6` | end card name + tagline, lower-third name, `make_title.py` text (via `text_style.color`) |
| `colors.background` | colour | `#0A1234` | end card background, lower-third backdrop |
| `colors.caption_highlight` | colour | `accent` | captions' highlighted word (via `caption_style.highlight`) |
| `colors.<anything>` | colour | - | extra named colours you can refer to from the styles below |
| `fonts.heading` | `{family, file, weight, licence}` | Cinzel 600 (`brand/fonts/cinzel/`, OFL) | end card name + monogram, lower-third name, `make_title.py` (via `text_style.font`) |
| `fonts.body` | same | Montserrat Bold 700 (`brand/fonts/montserrat/`, OFL) | end card tagline, button, handle; lower-third role |
| `fonts.caption` | same | Montserrat Bold 700 | captions (via `caption_style.font`; `make_captions.py` follow-up) |
| `fonts.<role>.family` | text | - | templates (font name in the composition), captions (`caption_defaults()`), prompt summary |
| `fonts.<role>.file` | `.ttf` or `.otf` inside the repo | - | FFmpeg drawtext, libass captions and Chrome (HyperFrames) all read these; WOFF is refused |
| `fonts.<role>.licence` | path | the `OFL*`/`LICENSE*` file next to the font | `tools/brand.py` refuses a font without a licence file (only fonts whose licence allows embedding) |
| `fonts.<role>.weight` | 100-900 | `400` | templates (CSS weight; a variable font is set to it) |
| `tone.do` | list of short sentences | `[]` | prompt summary (planner, brief, critic: follow-up), `brand-kit` skill |
| `tone.dont` | list of short sentences | `[]` | same |
| `cta.lines` | list of text, each <= 32 | `[]` | end card button (`end_card.cta`), prompt summary, the brief stage later (T11) |
| `cta.default` | text | first of `cta.lines`, else `end_line` | end card button when `end_card.cta` is `"default"` |
| `intro_max_seconds` | seconds, 0-15 | `3` | prompt summary ("branding before the hook: at most N s"); plan validation follow-up (T11) |
| `caption_style.font` | font role | `caption` | `make_captions.py` (follow-up: `brand.caption_defaults()`) |
| `caption_style.size_px` | px on a 1080x1920 frame (scaled with the height), 24-160 | `64` | same |
| `caption_style.color` | colour | `#FFFFFF` | same |
| `caption_style.highlight` | colour | `caption_highlight` | same (karaoke / active word) |
| `caption_style.outline_color` / `outline_px` | colour / px 0-20 | `#000000` / `5` | same |
| `caption_style.uppercase` | true/false | `false` | same |
| `caption_style.max_lines` | 1-3 | `2` | same (QC v2 fails captions over 2 lines) |
| `text_style.font` | font role | `heading` | `tools/make_title.py` default font file |
| `text_style.color` | colour | `text` | `make_title.py --color` default |
| `text_style.stroke_px` / `stroke_color` | px / colour | `6` / `#000000` | `make_title.py --stroke` / `--stroke-color` defaults |
| `text_style.box` | colour or `""` | `""` (no bar) | `make_title.py --box` default |
| `lower_third.template` | template id | `lower-third` | prompt summary; which template a lower third uses |
| `lower_third.seconds` | 2-6 | `4` | lower-third length (`seconds` prop) |
| `lower_third.align` | `left`, `right`, `center` | `left` | lower-third position inside the safe zone |
| `lower_third.bar` / `accent` / `name_color` / `role_color` | colour | `primary` / `accent` / `text` / `accent` | lower-third panel, stripe, name, role |
| `end_card.template` | template id | `end-card` | prompt summary; which template closes an edit |
| `end_card.seconds` | 2-6 | `4` | end card length (`seconds` prop) |
| `end_card.background` | colour | `background` | end card background |
| `end_card.show_logo` | true/false | `true` | end card: logo (or monogram) in the ring |
| `end_card.show_tagline` | true/false | `true` | end card: tagline under the name |
| `end_card.cta` | `"default"`, an index into `cta.lines`, or text | `"default"` | end card button text |
| `loudness_lufs` | -24 to -9 | `-14` | finish loudness target (render follow-up; today the plan's `audio.target_lufs`) |
| `platforms.<id>` | object with any fields above | `{}` | merged over the brand for jobs on that platform profile (`reels`, `shorts`, `tiktok`; `*_ad` jobs use the base name too), e.g. `{"tiktok": {"cta": {"default": "Follow for part 2"}}}` |

Who reads what today (2026-12-16): `tools/brand.py` (loads and checks everything), `tools/render_template.py`
(`end-card`, `lower-third`: text, colours, fonts, logo, lengths), `tools/make_title.py` (`text_style`). Captions,
stage prompts, the studio, logo overlays and loudness are follow-ups recorded in `docs/research/lanes/evals-brand.md`.

## Rules

- Fonts: OFL, Apache 2.0 or another licence that allows embedding in videos and redistribution, with the licence file
  next to the font. The placeholders are Cinzel (Copyright 2020 The Cinzel Project Authors) and Montserrat Bold
  (Copyright 2011 The Montserrat Project Authors), both SIL Open Font License 1.1, copied unmodified from
  `templates/magic-school/fonts/cinzel/` and `vendor/claude-shorts/remotion/public/fonts/`.
- Logos are yours; use a transparent PNG/SVG/WebP. `brand/.gitignore` keeps `brand/logo/*` and any new
  `brand/fonts/<family>/` folder out of git (only the placeholder fonts are tracked); delete its lines to commit yours.
- Keep text inside the template limits above (the end card and lower third measure and shrink text, but long lines get
  small); `tools/brand.py --check` enforces them.
