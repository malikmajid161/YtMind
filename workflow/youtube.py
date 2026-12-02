"""Bounded public caption retrieval using existing media tools.

No cookies, proxy rotation, CAPTCHA handling or access-control bypass is used.
Unavailable or challenged videos return an actionable source-availability error.
"""
import asyncio
import json
import re
import sys
from pathlib import Path
from urllib.parse import urlparse
import httpx


def metadata(video_id):
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id):
        raise ValueError("Invalid video identifier")
    # Reuse the project's media installation when available.
    tools = Path(__file__).resolve().parent.parent / "artifacts" / "media-tools"
    if tools.is_dir() and str(tools) not in sys.path:
        sys.path.insert(0, str(tools))
    try:
        import yt_dlp
    except ImportError:
        raise ValueError("Install workflow or media dependencies to retrieve public captions")
    class QuietLogger:
        def debug(self, message):
            pass
        def warning(self, message):
            pass
        def error(self, message):
            pass
    try:
        with yt_dlp.YoutubeDL({"quiet": True, "no_warnings": True, "skip_download": True,
                "noplaylist": True, "socket_timeout": 12, "retries": 0, "extractor_retries": 0,
                "logger": QuietLogger()}) as extractor:
            result = extractor.extract_info("https://www.youtube.com/watch?v=" + video_id, download=False)
    except Exception:
        raise ValueError("Public video access unavailable. Use captured captions or import your own transcript")
    if result.get("is_live") or (result.get("duration") or 0) > 7200:
        raise ValueError("Use watching capture for live streams or videos over two hours")
    return result


async def public_source(video_id):
    value = await asyncio.to_thread(metadata, video_id)
    if value.get("id") != video_id:
        raise ValueError("Retrieved metadata does not match the video")
    captions = value.get("subtitles") or value.get("automatic_captions") or {}
    languages = sorted(captions, key=lambda lang: (not lang.startswith("ur"), not lang.startswith("en"), lang))
    selected = None
    for language in languages:
        selected = next((item for item in captions[language] if item.get("ext") == "json3"), None)
        if selected:
            break
    if not selected:
        raise ValueError("Public captions unavailable. Use audio transcription or import a transcript")
    url = selected["url"]
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname not in {"www.youtube.com", "youtube.com"} or parsed.path != "/api/timedtext":
        raise ValueError("Unsupported caption endpoint")
    async with httpx.AsyncClient(timeout=20, follow_redirects=False) as client:
        async with client.stream("GET", url) as response:
            response.raise_for_status()
            content = bytearray()
            async for block in response.aiter_bytes():
                content.extend(block)
                if len(content) > 3_000_000:
                    raise ValueError("Caption source exceeds the ingestion budget")
    transcript = []
    for event in json.loads(content).get("events", [])[:20000]:
        text = "".join(segment.get("utf8", "") for segment in event.get("segs", [])).strip()
        if text:
            start = max(0, event.get("tStartMs", 0) / 1000)
            transcript.append({"text": text[:12000], "startTime": start,
                               "endTime": start + max(0, event.get("dDurationMs", 0) / 1000)})
    if not transcript:
        raise ValueError("Caption endpoint returned no readable segments")
    return {"title": value.get("title", "YouTube video"), "transcript": transcript,
            "description": str(value.get("description", ""))[:4000],
            "coverage": {"source": "public captions", "duration": value.get("duration"),
                         "description": "Available public caption track; visual understanding remains sampled"}}
