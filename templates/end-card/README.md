# Brand end card

A 4 s (2-6 s, `seconds`) outro in the brand kit (`brand/brand.json`): the logo in a drawn ring (or the name's first
letter on a disc when there is no logo), the name in the heading font, an accent rule, the tagline, a call-to-action
button in the accent colour (text in whichever of the background colour or white reads better on it) with a shine
sweep, and the handle. Background: the brand background with a primary-colour glow, slow seeded light motes and a
vignette. Built with HyperFrames 0.8.159, DOM text + one canvas; no images, video or network at render time.

| Time (s, 4 s card) | What happens |
| --- | --- |
| 0.00-0.60 | background glow grows, motes drift up |
| 0.15-0.75 | logo / monogram scales in; ring draws 0.25-0.95 |
| 0.35-0.95 | name rises in |
| 0.70-1.10 | accent rule draws from the centre |
| 0.80-1.30 | tagline fades up |
| 1.00-1.50 | button pops in; shine sweep 1.6-2.2 |
| 1.30-1.70 | handle fades up |
| D-0.45 - D | text fades to the plain background |

Cards shorter than 2.7 s compress the intro (factor (D - 0.5) / 2.2).

## Props

Every text/colour prop left empty takes the brand kit's value (`tools/render_template.py` fills it through
`tools/brand.py`); with no brand kit the composition's fallbacks apply (`Your brand`, `Follow for more`, the
placeholder colours).

| Key | Type | Max | From the brand kit |
| --- | --- | --- | --- |
| `name` | text | 30 | `name` |
| `tagline` | text | 48 | `tagline` (if `end_card.show_tagline`) |
| `cta` | text | 32 | `end_card.cta` -> `cta.default` / `cta.lines[i]` |
| `handle` | text | 30 | `handle` (empty hides it) |
| `accent`, `primary`, `text_color`, `background` | colour or `""` | | `colors.*`, `end_card.background` |
| `seconds` | 2-6 | | `end_card.seconds` |
| `aspect` | `9:16`, `16:9`, `1:1` | | job format |

Added by the renderer after the props are checked (never set them in a job): `fonts` (heading + body font files
copied to `brand/fonts/<role>.ttf` in the copy, with family and weight; without a brand kit the placeholder fonts in
`brand/fonts/`), `logo` (`brand/logo.<ext>` or `""`), `safe_zone` (the job's platform profile zone, fractions),
`platform`, `backdrop`.

## Layout

Everything is stacked and centred inside `props.safe_zone` (`template.json` `"safe_zone": "profile"`): organic
profiles y 0.10-0.78 / x 0.10-0.90, ad profiles y 0.14-0.65 / x 0.06-0.94 (`data/platforms.json`). Sizes use
u = min(W, H): mark 0.17u, name <= 0.10u (2 lines), tagline <= 0.04u (2 lines), button text <= 0.048u, handle
<= 0.034u. Text is measured with canvas `measureText` in the real font (largest size that fits, two balanced lines
only when clearly larger, never cut); if the stack is taller than 96% of the zone everything scales down together.
The page publishes `window.__sfLayout` (zone and every box in px) for `tests/test_templates_brand.py`.

## Render

`tools/render_template.py --template end-card --job <job> --props '{}'` (README of `templates/magic-school` has the
general recipe; the renderer also rewrites `#root data-duration` for `seconds` and copies the brand files).
Preview in the bare folder: `props.js` points at the placeholder fonts two folders up.

## Credits and licences

Fonts come from the brand kit (placeholders: Cinzel and Montserrat Bold, SIL OFL 1.1, `brand/fonts/*/OFL.txt`).
GSAP 3.14.2 (`vendor/gsap.min.js`, unmodified, standard "no charge" licence, `vendor/GSAP-LICENSE.txt`). Design,
motion and the seeded background are original.
