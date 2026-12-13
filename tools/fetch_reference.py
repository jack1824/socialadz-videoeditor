#!/usr/bin/env python3
"""Download a reference video/image from a link (YouTube, Instagram, TikTok, direct URL) with yt-dlp.

Only for analysing *style*. The pipeline never reuses the reference's footage
or music in your output.

Usage:
  python3 tools/fetch_reference.py --url URL --out JOB/reference
Env:
  SF_YTDLP_COOKIES_BROWSER=chrome   # for links that need you to be logged in (e.g. Instagram)
"""
from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from common import die, list_media, media_info, ok  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    exe = shutil.which("yt-dlp")
    base = [exe] if exe else [sys.executable, "-m", "yt_dlp"]
    cmd = base + ["--no-playlist", "-f", "bv*[height<=1920]+ba/b", "--merge-output-format", "mp4",
                  "-o", str(out / "ref.%(ext)s"), "--no-progress", a.url]
    br = os.environ.get("SF_YTDLP_COOKIES_BROWSER")
    if br:
        cmd[1:1] = ["--cookies-from-browser", br]
    p = subprocess.run(cmd, capture_output=True, text=True)
    files = list_media(out)
    if p.returncode != 0 or not files:
        die("yt-dlp could not download the reference. If the link needs a login, set SF_YTDLP_COOKIES_BROWSER, "
            "or download it yourself and upload the file in the UI.\n" + (p.stderr or "")[-1200:])
    ok(reference=str(files[0]), info=media_info(files[0]))


if __name__ == "__main__":
    main()
