# library/music: your own tracks only

StyleForge never downloads music and never picks music for you from the internet. Music in an edit comes only from tracks
**you** put here (or upload to a job), each with a **licence sidecar** that says where it came from and where it may be used.
Tracks, sidecars and proof files in this folder stay on this computer: `library/music/.gitignore` keeps them out of git.

## Add a track

1. Copy the audio file here, e.g. `library/music/morning-run.mp3` (mp3, wav, m4a, aac, flac, ogg, aiff).
2. Next to it, add `morning-run.licence.json` (same name, `.licence.json` instead of the audio extension). Start from
   `_example.licence.json`.
3. Put the proof (receipt, licence certificate PDF, licence page screenshot, or your project file for your own music)
   somewhere you keep, e.g. `library/music/proof/`, and point `proof` at it.
4. Check: `<python> tools/sfx_library.py --music-list` shows every track, whether its sidecar is complete, and whether
   it may be used in ads.

A job uses a track with `<python> tools/sfx_library.py --music library/music/morning-run.mp3 --job <job>`: it copies the
track and its sidecar into `<job>/work/music/`, writes the job's `rights.json` entry and prints the path for
`plan.audio.music`. A track uploaded straight into a job needs its sidecar next to it in the job too.

## Sidecar format (`<track>.licence.json`)

| Field | Required | Meaning |
|---|---|---|
| `source` | yes | Where the track came from: "composed and recorded by me", "bought from <shop> on <date>", "commissioned from <person>". |
| `licence` | yes | The licence name or terms, e.g. "Own work", "<library> Pro licence", "CC0 1.0", "CC BY 4.0". |
| `allowed_uses` | yes | Object of yes/no flags. `ads` (true/false) is **required**: may the track be used in paid ads? Also useful: `organic_social`, `youtube_monetised`, `client_work`. |
| `proof` | yes | Path to the proof file (relative to the sidecar, or to the repo), or "self-made" for your own composition. |
| `title`, `artist`, `owner` | no | For the rights record and credits. |
| `licence_url` | no | Link to the licence text. |
| `platforms` | no | Where it may be posted, e.g. `["instagram", "facebook", "tiktok", "youtube"]` or `["any"]`. |
| `territory`, `expires` | no | Region limits and an end date (`YYYY-MM-DD`); an expired licence blocks ad exports. |
| `attribution` | no | Credit line the licence requires (CC BY needs one). |
| `notes` | no | Anything else (e.g. "no Content ID registration", "client X only"). |

What the checks do (`tools/sfx_library.py --check-rights --job <job>`):
- Music with no `rights.json` entry and no complete sidecar: **warning** on a normal job, **blocked** on an ad job
  (`job.json` `options.ad: true`).
- Ad job whose music has `allowed_uses.ads: false`, or an expired licence: **blocked**.
- Proof file not found: warning.

## Safe sources and their limits (checked during the research, Dec 2026; re-check the terms before you rely on them)

| Source | OK for | Limits |
|---|---|---|
| Your own composition or recording | everything | Keep the project file as proof. Samples or loops inside it need their own licence. |
| Music you commissioned | what the contract says | Get the usage (ads, platforms, duration) in writing. |
| CC0 tracks (e.g. Free Music Archive's CC0 filter) | everything, ads included | Only CC0 and CC BY are safe for ads on FMA; CC BY needs the credit line ([FMA licence guide](https://freemusicarchive.org/License_Guide)). Save the track page as proof. |
| Paid libraries with an ads tier | what the plan covers | e.g. Epidemic Sound: the Creator plan does not cover ads, Pro/Enterprise do ([pricing](https://www.epidemicsound.com/pricing/); prices unverified). Keep the licence certificate per track. |
| Pixabay music | organic posts | Free without attribution, but some artists register Content ID (unverified): keep the licence certificate ([licence summary](https://pixabay.com/service/license-summary/)). Do not commit Pixabay files to this repo. |
| YouTube Audio Library | YouTube only | No Content ID claims on YouTube; nothing said about other platforms ([help](https://support.google.com/youtube/answer/3376882)). Download only inside YouTube Studio. |
| Platform libraries (Instagram/Facebook music, Meta Sound Collection, TikTok Commercial Music Library) | that platform's own app | Platform-bound: add the sound **in the app when posting**, not in the exported file. Instagram's library is for personal, non-commercial use; businesses use Meta's Sound Collection ([Instagram help](https://help.instagram.com/402084904469945), [Sound Collection terms](https://www.facebook.com/sound/collection/terms)); TikTok businesses use the Commercial Music Library ([TikTok](https://ads.tiktok.com/help/article/commercial-music-library)). |

Never use: tracks ripped from videos, other people's reels or streaming services, or "free" music with no licence text.
