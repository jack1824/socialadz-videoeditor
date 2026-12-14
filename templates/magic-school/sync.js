// Picture sync points, in seconds on the 15 s timeline. This is the only place they are set:
// src/magic-school.js times the light trail, the sparkle burst, the title reveal and the wax seal from them,
// and tools/render_template.py reads this file to put the sound effects (and the music's title sparkle) on the
// same moments.
//   trail_start   the wand-stroke trail starts off screen (ease-in-out: its head enters the frame about 0.4 s
//                 later and sweeps fastest halfway between trail_start and trail_end)
//   trail_end     the trail head reaches the title centre
//   burst         the trail bursts into sparkles that fly to the title
//   title_reveal  the title's letters start to light up (left to right over 0.85 s)
//   seal_stamp    the wax seal touches the parchment (flash, puff ring, frame shake)
// Keep the value plain JSON on one line (no comments or trailing commas inside the braces).
window.__SF_SYNC = {"trail_start": 3.2, "trail_end": 5.45, "burst": 5.5, "title_reveal": 6.5, "seal_stamp": 11.95};
