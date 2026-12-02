"""Bounded evidence ingestion, optional multilingual vector search and local NLI.

Models load on explicit semantic/NLI requests. Network retrieval uses fixed public
API origins. Missing models remain visible as unavailable capabilities.
"""
import asyncio
import hashlib
import io
import json
import os
import re
import threading
import time
from pathlib import Path
from urllib.parse import urlparse

import httpx
from PIL import Image, ImageFilter, ImageStat
from .store import evidence_id

EMBED_MODEL = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
NLI_MODEL = "MoritzLaurer/mDeBERTa-v3-base-mnli-xnli"
MODEL_ROOT = Path(__file__).resolve().parent.parent / "artifacts" / "workflow-models"


def chunks(video, rows, kind="caption"):
    result = []
    for row in rows:
        text = str(row.get("text", "")).strip()
        start = max(0, float(row.get("startTime", row.get("timestamp", 0))))
        for offset in range(0, len(text), 1200):
            part = text[offset:offset + 1200]
            result.append({"evidenceId": evidence_id(video, kind, start, part),
                           "videoId": video, "sourceKind": kind, "startTime": start,
                           "endTime": max(start, float(row.get("endTime", start))), "text": part,
                           "sourceUrl": f"https://www.youtube.com/watch?v={video}&t={int(start)}s"})
    return result


def lexical(evidence, query, limit=12):
    words = set(re.findall(r"\w+", query.casefold()))
    ranked = sorted(evidence, key=lambda e: len(words & set(re.findall(r"\w+", e["text"].casefold()))), reverse=True)
    return ranked[:limit]


class Models:
    def __init__(self, root):
        self.root = Path(root)
        self.lock = threading.RLock()
        self.embedder = self.nli = self.tokenizer = self.collection = None
        self.last_used = time.monotonic()

    def release_if_idle(self, seconds=300):
        """Release model weights after inactivity without interrupting inference."""
        if not self.lock.acquire(blocking=False):
            return False
        try:
            if time.monotonic() - self.last_used < seconds:
                return False
            if self.embedder is None and self.nli is None:
                return False
            self.embedder = self.nli = self.tokenizer = None
            import gc
            gc.collect()
            return True
        finally:
            self.lock.release()

    def index(self, video, evidence):
        with self.lock:
            self.last_used = time.monotonic()
            if self.embedder is None:
                installed = MODEL_ROOT / "embedding"
                if not (installed / "ready.json").exists():
                    raise ValueError("Install multilingual model weights with npm run setup:workflow:models")
                from sentence_transformers import SentenceTransformer
                import torch
                torch.set_num_threads(2)
                self.embedder = SentenceTransformer(str(installed), device="cpu", local_files_only=True)
            if self.collection is None:
                import chromadb
                self.collection = chromadb.PersistentClient(path=str(self.root / "vectors")).get_or_create_collection("evidence_multilingual_v1")
            old = self.collection.get(where={"videoId": video})["ids"]
            existing = set(old)
            changed = [item for item in evidence if item["evidenceId"] not in existing]
            for offset in range(0, len(changed), 64):
                batch = changed[offset:offset + 64]
                self.collection.upsert(ids=[e["evidenceId"] for e in batch],
                    documents=[e["text"] for e in batch],
                    embeddings=self.embedder.encode([e["text"] for e in batch]).tolist(),
                    metadatas=[{"videoId": video, "startTime": e["startTime"], "sourceKind": e["sourceKind"]} for e in batch])
            ids = [e["evidenceId"] for e in evidence]
            # Remove superseded chunks only after replacement documents are indexed.
            stale = list(set(old) - set(ids))
            if stale:
                self.collection.delete(ids=stale)

    def search(self, evidence, query, video):
        with self.lock:
            self.last_used = time.monotonic()
            if not evidence or self.collection is None or self.embedder is None:
                return lexical(evidence, query)
            result = self.collection.query(query_embeddings=self.embedder.encode([query]).tolist(),
                where={"videoId": video}, n_results=min(12, len(evidence)))
            by_id = {e["evidenceId"]: e for e in evidence}
            vector = [by_id[i] for i in result["ids"][0] if i in by_id]
            merged = {e["evidenceId"]: e for e in vector + lexical(evidence, query)}
            return list(merged.values())[:16]

    def delete_video(self, video):
        with self.lock:
            if self.collection is None:
                if not (self.root / "vectors").exists():
                    return
                import chromadb
                self.collection = chromadb.PersistentClient(path=str(self.root / "vectors")).get_or_create_collection("evidence_multilingual_v1")
            self.collection.delete(where={"videoId": video})

    def assess(self, claim, passage):
        with self.lock:
            self.last_used = time.monotonic()
            installed = MODEL_ROOT / "nli"
            if self.nli is None and not (installed / "ready.json").exists():
                raise ValueError("Install NLI model weights with npm run setup:workflow:models")
            import torch
            if self.nli is None:
                from transformers import AutoModelForSequenceClassification, AutoTokenizer
                torch.set_num_threads(2)
                self.tokenizer = AutoTokenizer.from_pretrained(str(installed), local_files_only=True)
                self.nli = AutoModelForSequenceClassification.from_pretrained(str(installed), local_files_only=True).eval()
            inputs = self.tokenizer(passage, claim, return_tensors="pt", truncation=True, max_length=512)
            with torch.inference_mode():
                scores = self.nli(**inputs).logits.softmax(-1)[0].tolist()
            labels = self.nli.config.id2label
            return {str(labels[i]).lower(): round(score, 4) for i, score in enumerate(scores)}


class WikimediaAccessError(ValueError):
    """An upstream access restriction requiring operator configuration."""


def wikimedia_headers(identity=None):
    identity = identity or {}
    headers = {"User-Agent": identity.get("userAgent") or os.environ.get("WIKIMEDIA_USER_AGENT") or "YTMind/4.0 (+https://github.com/malikmajid161/YtMind; video evidence research)",
               "Accept-Encoding": "gzip"}
    token = identity.get("token") or os.environ.get("WIKIMEDIA_ACCESS_TOKEN")
    if token:
        headers["Authorization"] = "Bearer " + token
    return headers


def check_wikimedia_response(response):
    if response.status_code == 403:
        raise WikimediaAccessError("Wikimedia denied automated API access (HTTP 403). Configure the app contact/User-Agent and authorized Wikimedia API access. If the network remains blocked, contact bot-traffic@wikimedia.org.")
    if response.status_code == 429:
        raise WikimediaAccessError("Wikimedia request limit reached. Retry after " + response.headers.get("Retry-After", "the provider cooldown")[:40])
    response.raise_for_status()
    payload = response.json()
    if isinstance(payload, dict) and payload.get("error"):
        code = str(payload["error"].get("code", "unknown"))[:60]
        raise WikimediaAccessError(f"Wikimedia API returned {code}; retry after the provider cooldown")


async def wiki(query, language="en", identity=None, *, interactive=True):
    language = "ur" if language == "ur" else "en"
    async with httpx.AsyncClient(timeout=12, follow_redirects=False) as client:
        response = await client.get(f"https://{language}.wikipedia.org/w/api.php", params={
            "action": "query", "format": "json", "generator": "search", "gsrsearch": query[:120],
            "gsrlimit": 3, "prop": "extracts|info|pageprops", "exintro": 1,
            "explaintext": 1, "exchars": 1800, "inprop": "url",
            **({} if interactive else {"maxlag": 5})}, headers=wikimedia_headers(identity))
        check_wikimedia_response(response)
        pages = response.json().get("query", {}).get("pages", {})
        return [{"title": p["title"], "url": p.get("fullurl", ""), "text": p.get("extract", ""),
                 "wikidataId": p.get("pageprops", {}).get("wikibase_item"), "retrievedAt": __import__("time").time()}
                for p in pages.values() if p.get("extract")]


async def wikidata(name, language="en", identity=None, *, interactive=True):
    async with httpx.AsyncClient(timeout=12) as client:
        response = await client.get("https://www.wikidata.org/w/api.php", params={
            "action": "wbsearchentities", "format": "json", "search": name[:120], "language": language, "limit": 3,
            **({} if interactive else {"maxlag": 5})}, headers=wikimedia_headers(identity))
        check_wikimedia_response(response)
        return [{"id": e["id"], "label": e.get("label"), "description": e.get("description", ""),
                 "url": "https://www.wikidata.org/wiki/" + e["id"]} for e in response.json().get("search", [])]


def storyboard_manifest(spec, duration):
    """Parse YouTube storyboard specs into bounded image sheets and timed tiles."""
    if not isinstance(spec, str) or len(spec) > 16000 or duration <= 0:
        return []
    parts = spec.split("|")
    if len(parts) < 2:
        return []
    levels = []
    for level, value in enumerate(parts[1:]):
        fields = value.split("#")
        if len(fields) < 8:
            continue
        try:
            width, height, count, columns, rows, interval = map(int, fields[:6])
        except ValueError:
            continue
        if not (0 < width <= 2048 and 0 < height <= 2048 and 0 < count <= 20000 and 0 < columns <= 25 and 0 < rows <= 25):
            continue
        levels.append((level, width, height, count, columns, rows, interval, fields[6], fields[7]))
    if not levels:
        return []
    level, width, height, count, columns, rows, interval, name, signature = max(levels, key=lambda x: x[1])
    step = interval / 1000 if interval else duration / count
    sheets = []
    # At most 48 evenly spaced tiles, including the end of long videos.
    indices = sorted({round(i * (count - 1) / max(1, min(count, 48) - 1)) for i in range(min(count, 48))})
    for sheet in sorted({i // (columns * rows) for i in indices}):
        url = parts[0].replace("$L", str(level)).replace("$N", name.replace("$M", str(sheet))).replace("$M", str(sheet))
        url += ("&" if "?" in url else "?") + "sigh=" + signature
        parsed = urlparse(url)
        if parsed.scheme != "https" or parsed.hostname not in {"i.ytimg.com", "i9.ytimg.com"}:
            continue
        sheets.append({"url": url, "width": width, "height": height,
                       "tiles": [{"x": i % columns, "y": (i // columns) % rows, "timestamp": min(duration, i * step)}
                                 for i in indices if i // (columns * rows) == sheet]})
    return sheets[:16]


async def storyboard_tiles(spec, duration):
    import base64
    results, hashes = [], set()
    async with httpx.AsyncClient(timeout=15, follow_redirects=False) as client:
        for sheet in storyboard_manifest(spec, duration):
            async with client.stream("GET", sheet["url"]) as response:
                response.raise_for_status()
                content = bytearray()
                async for block in response.aiter_bytes():
                    content.extend(block)
                    if len(content) > 5_000_000:
                        raise ValueError("Storyboard sheet exceeds image budget")
            with Image.open(io.BytesIO(content)) as image:
                if image.width * image.height > 25_000_000:
                    raise ValueError("Storyboard dimensions exceed budget")
                for tile in sheet["tiles"]:
                    x, y = tile["x"] * sheet["width"], tile["y"] * sheet["height"]
                    frame = image.crop((x, y, x + sheet["width"], y + sheet["height"])).convert("RGB")
                    small = list(frame.resize((8, 8)).convert("L").getdata())
                    mean = sum(small) / 64
                    digest = sum((v >= mean) << i for i, v in enumerate(small))
                    duplicate = any((digest ^ old).bit_count() <= 3 for old in hashes)
                    hashes.add(digest)
                    if duplicate:
                        continue
                    output = io.BytesIO()
                    frame.save(output, "JPEG", quality=75)
                    results.append({"timestamp": tile["timestamp"], "image": "data:image/jpeg;base64," + base64.b64encode(output.getvalue()).decode(),
                                    "quality": "thumbnail", "isDuplicate": False})
    return results


async def ocr_tiles(tiles):
    """Run installed Tesseract in a separate bounded local process."""
    root = Path(__file__).resolve().parent.parent
    process = await asyncio.create_subprocess_exec("node", str(root / "workflow" / "ocr.mjs"),
        cwd=root, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.DEVNULL)
    try:
        output, _ = await asyncio.wait_for(process.communicate(json.dumps(tiles).encode()), timeout=180)
        if process.returncode:
            raise ValueError("Local OCR failed; confirm npm dependencies are installed")
        return json.loads(output)
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
