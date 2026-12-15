# Brand lower third

A 4 s (2-6 s, `seconds`) name strap in the brand kit: an accent stripe grows up, a panel in the bar colour wipes out
from it, the name (heading font) and a role or handle (body font, upper case, tracked, accent colour) slide in, hold,
and everything leaves in reverse. It sits at the bottom of the job's platform safe zone, aligned left, right or centre.

Two ways to render it:
- **Overlay** (the normal use, inside an edit): `tools/render_template.py --template lower-third --job <job> --props
  '{"name": "Ana Ruiz", "role": "Strength coach"}' --overlay <job>/work/graphics/lower_third.webm` renders a
  transparent VP9 WebM (alpha) and returns a `plan_overlay` entry (full frame, x/y 0.5, width 1.0) to put in
  `plan.overlays` with the right start/end. The strap is already placed inside the zone.
- **Stand-alone clip** (template job, gallery): `backdrop: "brand"` draws a primary-to-background gradient with soft
  seeded bokeh behind it; with two quiet `make_sfx` accents (whoosh, click), no music.

| Time (s) | What happens |
| --- | --- |
| 0.00-0.35 | stripe grows from the bottom |
| 0.12-0.55 | panel wipes out from the stripe |
| 0.30-0.75 | name slides in |
| 0.45-0.90 | role slides in |
| D-0.55 - D | role, name, panel, stripe leave |

## Props

| Key | Type | Max | From the brand kit (empty prop) |
| --- | --- | --- | --- |
| `name` | text, 1 line | 32 | `name` |
| `role` | text, 1 line | 48 | `handle`, else `tagline` |
| `accent`, `bar`, `name_color`, `role_color` | colour or `""` | | `lower_third.accent/bar/name_color/role_color` |
| `primary`, `text_color`, `background` | colour or `""` | | `colors.*` (backdrop, name fallback) |
| `align` | `left`, `right`, `center` or `""` | | `lower_third.align` |
| `seconds` | 2-6 | | `lower_third.seconds` |
| `aspect` | `9:16`, `16:9`, `1:1` | | job format |

Renderer-added props: `fonts`, `logo` (unused here), `safe_zone`, `platform`, `backdrop` (`"brand"` or `"none"` with
`--overlay`). Sizes (u = min(W, H)): stripe 0.012u, name <= 0.062u, role <= 0.03u, padding 0.036u / 0.024u; the panel
is as wide as the text and never wider than the zone. `window.__sfLayout` publishes the zone and boxes.

## Credits and licences

Fonts from the brand kit (placeholders Cinzel and Montserrat Bold, SIL OFL 1.1). GSAP 3.14.2 (`vendor/`, standard
"no charge" licence). Design and motion are original.
