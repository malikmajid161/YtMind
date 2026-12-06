"""Loopback-only, paired-extension API for durable workflows and bounded SSE replay."""
import asyncio
import hmac
import json
import os
import re
import secrets
import time
import httpx
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse, HTMLResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from .store import RunStore, CapacityError
from .knowledge import Models, MODEL_ROOT, storyboard_tiles, ocr_tiles
from .engine import Engine, route
from .youtube import addressed_guest

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("YTMIND_WORKFLOW_DATA", ROOT / "artifacts" / "workflow"))
store = RunStore(DATA)
models = Models(DATA)
engine = Engine(store, models)
token = secrets.token_urlsafe(40)
visual_slots = asyncio.Semaphore(1)


def paired_id():
    value = os.environ.get("YTMIND_EXTENSION_ID", "")
    if not value:
        try:
            value = (ROOT / "artifacts" / "extension-id.txt").read_text().strip()
        except OSError:
            pass
    return value if re.fullmatch(r"[a-p]{32}", value) else None


@asynccontextmanager
async def lifespan(app):
    store.recover()
    store.purge()
    async def release_idle_models():
        while True:
            await asyncio.sleep(30)
            await asyncio.to_thread(models.release_if_idle)
    async def resume_rate_limited_runs():
        while True:
            if all(engine.access.values()) and len(engine.tasks) < 8:
                for run_id in store.queue_due_groq(8 - len(engine.tasks)):
                    engine.start(run_id)
            await asyncio.sleep(2)
    maintenance = asyncio.create_task(release_idle_models())
    retry_worker = asyncio.create_task(resume_rate_limited_runs())
    yield
    maintenance.cancel()
    retry_worker.cancel()
    await asyncio.gather(maintenance, retry_worker, return_exceptions=True)
    for task in list(engine.tasks.values()):
        task.cancel()
    await asyncio.gather(*list(engine.tasks.values()), return_exceptions=True)


app = FastAPI(title="YTMind workflow service", lifespan=lifespan, docs_url=None, redoc_url=None)


@app.middleware("http")
async def gateway(request: Request, call_next):
    host = request.headers.get("host", "").split(":")[0]
    extension = paired_id()
    origin = request.headers.get("origin")
    expected = "chrome-extension://" + extension if extension else None
    if host not in {"127.0.0.1", "localhost", "testserver"}:
        return JSONResponse({"error": "Invalid service host"}, 403)
    if request.url.path not in {"/", "/health", "/favicon.ico"}:
        if not extension or (origin != expected and (origin or request.headers.get("x-ytmind-extension") != extension)):
            return JSONResponse({"error": "Pair this extension using YTMIND_EXTENSION_ID"}, 403)
        if request.method != "OPTIONS" and request.url.path != "/session":
            supplied = request.headers.get("authorization", "")
            if not hmac.compare_digest(supplied, "Bearer " + token):
                return JSONResponse({"error": "Workflow session expired; reconnect"}, 401)
    if request.method == "OPTIONS":
        response = JSONResponse({})
    else:
        response = await call_next(request)
    if expected and origin == expected:
        response.headers["Access-Control-Allow-Origin"] = expected
        response.headers["Access-Control-Allow-Headers"] = "Authorization,Content-Type,X-YTMind-Extension,Last-Event-ID,Idempotency-Key"
        response.headers["Access-Control-Allow-Methods"] = "GET,POST,DELETE,OPTIONS"
        response.headers["Access-Control-Expose-Headers"] = "X-YTMind-Provider-Response,Retry-After"
        response.headers["Vary"] = "Origin"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


async def bounded_body(request, limit):
    content = bytearray()
    async for block in request.stream():
        if len(content) + len(block) > limit:
            raise HTTPException(413, "Payload exceeds workflow budget")
        content.extend(block)
    return bytes(content)


async def body(request, limit=3_000_000):
    content = await bounded_body(request, limit)
    try:
        return json.loads(content)
    except (ValueError, UnicodeError):
        raise HTTPException(400, "Invalid JSON")


class SourceRow(BaseModel):
    model_config = ConfigDict(extra="ignore")
    text: str = Field(max_length=12000)
    startTime: float = Field(default=0, ge=0, le=86400)
    endTime: float | None = Field(default=None, ge=0, le=86400)


class FrameMatch(BaseModel):
    title: str = Field(max_length=300)
    url: str = Field(max_length=2000, pattern=r"^https://[^\s]+$")


class FrameSearch(BaseModel):
    timestamp: float = Field(ge=0, le=86400, allow_inf_nan=False)
    matches: list[FrameMatch] = Field(default_factory=list, max_length=5)
    limitation: str = Field(default="", max_length=200)


class SpeakerLabel(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    timestamp: float = Field(ge=0, le=86400, allow_inf_nan=False)


class SpeakerSuggestionRequest(BaseModel):
    title: str = Field(default="", max_length=500)
    videoId: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9_-]{11}$")
    captions: list[str] = Field(default_factory=list, max_length=12)
    nameplate: str = Field(default="", max_length=300)
    frameSearch: FrameSearch


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    videoId: str = Field(pattern=r"^[a-zA-Z0-9_-]{11}$")
    title: str = Field(default="", max_length=500)
    mode: str = Field(pattern=r"^(summary|notes|chat|entities|claims|related|compare|language|full|interviews)$")
    frameSearch: FrameSearch | None = None
    speakerLabels: list[SpeakerLabel] = Field(default_factory=list, max_length=8)
    question: str = Field(default="", max_length=8000)
    threadId: str | None = Field(default=None, pattern=r"^[a-f0-9-]{36}$")
    language: str = Field(default="English", max_length=50)
    transcript: list[SourceRow] = Field(default_factory=list, max_length=20000)
    ocr: list[SourceRow] = Field(default_factory=list, max_length=500)
    coverage: dict = Field(default_factory=dict)
    semantic: bool = False
    nli: bool = False
    fetchCaptions: bool = True
    relatedTranscripts: bool = False


class StoryboardRequest(BaseModel):
    spec: str = Field(default="", max_length=16000)
    duration: float = Field(default=0, ge=0, le=86400, allow_inf_nan=False)
    videoId: str | None = None


class VisualRequest(BaseModel):
    image: str = Field(max_length=1_000_000, pattern=r"^data:image/jpeg;base64,[A-Za-z0-9+/=]+$")
    timestamp: float = Field(default=0, ge=0, le=86400, allow_inf_nan=False)


class NameplateRequest(VisualRequest):
    x: float = Field(ge=0, le=1, allow_inf_nan=False)
    y: float = Field(ge=0, le=1, allow_inf_nan=False)


@app.get("/health")
async def health():
    return {"ready": True, "paired": bool(paired_id()), "version": 1, "protocolVersion": 3,
            "models": {kind: (MODEL_ROOT / kind / "ready.json").exists() for kind in ("embedding", "nli")}}


@app.get("/", response_class=HTMLResponse)
async def home():
    return """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>YTMind local service</title><style>body{font:16px/1.7 system-ui,sans-serif;margin:0;background:#f5f7fb;color:#182230}main{max-width:640px;margin:10vh auto;padding:24px}h1{font-size:28px;line-height:1.3}p{margin:20px 0}a{color:#224cad}</style>
    <main><h1>YTMind local service is running</h1><p>Open a YouTube video, then choose Workspace → YouTube workflow dashboard in the YTMind extension.</p>
    <p>In the dashboard, open connection settings and connect the local service. Your saved workflow records remain on this computer.</p><a href="/health">Check service health</a></main></html>"""


@app.get("/favicon.ico")
async def favicon():
    return Response(status_code=204)


@app.post("/session")
async def session():
    return {"token": token}


GROQ_OPERATIONS = {
    "models": ("GET", "models", 0, ""),
    "chat": ("POST", "chat/completions", 3_000_000, "application/json"),
    "audio": ("POST", "audio/transcriptions", 25 * 1024 * 1024, "multipart/form-data"),
}
provider_slots = asyncio.Semaphore(3)

def groq_cooldown_response():
    retry_seconds = max(1, int(engine.groq_retry_at - time.time()) + 1)
    return JSONResponse({"error": {"code": "rate_limit_exceeded"}}, status_code=429,
                        headers={"X-YTMind-Provider-Response": "groq", "Retry-After": str(retry_seconds)})


@app.api_route("/provider/groq/{operation}", methods=["GET", "POST"])
async def local_groq(operation: str, request: Request):
    if operation not in GROQ_OPERATIONS:
        raise HTTPException(404, "Unknown Groq operation")
    if not engine.access["cloud"]:
        raise HTTPException(403, "Cloud AI access is disabled")
    method, resource, limit, media_type = GROQ_OPERATIONS[operation]
    if request.method != method:
        raise HTTPException(405, "Method unavailable for this operation")
    key = os.environ.get("GROQ_API_KEY")
    if not key:
        raise HTTPException(503, "Set GROQ_API_KEY in .env.local and restart the service")
    headers = {"Authorization": "Bearer " + key}
    if media_type:
        supplied_type = request.headers.get("content-type", "")
        if supplied_type.split(";", 1)[0].lower() != media_type:
            raise HTTPException(415, "Unexpected payload format")
        headers["Content-Type"] = supplied_type
    async with provider_slots:
        if operation == "chat" and engine.groq_retry_at > time.time():
            return groq_cooldown_response()
        content = await bounded_body(request, limit)
        try:
            async with httpx.AsyncClient(timeout=110, follow_redirects=False) as client:
                async with client.stream(method, "https://api.groq.com/openai/v1/" + resource,
                                         content=content, headers=headers) as upstream:
                    if operation == "chat" and upstream.status_code == 429:
                        retry_after = upstream.headers.get("retry-after", "")
                        delay = int(retry_after) if re.fullmatch(r"[0-9]{1,10}", retry_after) else 60
                        engine.groq_retry_at = max(engine.groq_retry_at, time.time() + max(1, delay))
                        return groq_cooldown_response()
                    result = bytearray()
                    async for block in upstream.aiter_bytes():
                        if len(result) + len(block) > 5_000_000:
                            raise HTTPException(502, "Groq response exceeds the local limit")
                        result.extend(block)
                    if upstream.is_success:
                        return Response(bytes(result), media_type="application/json")
                    try:
                        code = json.loads(result).get("error", {}).get("code")
                    except (ValueError, AttributeError):
                        code = None
                    safe_code = code if isinstance(code, str) and re.fullmatch(r"[a-z_]{1,80}", code) else "provider_error"
                    return JSONResponse({"error": {"code": safe_code}},
                                        status_code=upstream.status_code,
                                        headers={"X-YTMind-Provider-Response": "groq"})
        except httpx.HTTPError:
            raise HTTPException(502, "Groq could not be reached")


@app.post("/credentials")
async def credentials(request: Request):
    values = await body(request, 6000)
    if not isinstance(values, dict) or set(values) - {"groq", "youtube", "model", "wikimediaUserAgent", "wikimediaToken"}:
        raise HTTPException(400, "Unsupported credential fields")
    if any(not isinstance(v, str) or len(v) > (4096 if k == "wikimediaToken" else 500) for k, v in values.items()):
        raise HTTPException(400, "Invalid credential value")
    if any("\r" in value or "\n" in value for value in values.values()):
        raise HTTPException(400, "Credential headers cannot contain line breaks")
    engine.credentials.update(values)
    if "wikimediaUserAgent" in values or "wikimediaToken" in values:
        engine.wikimedia_blocked_until = 0
    return {"configured": {k: bool(v) for k, v in engine.credentials.items()}}


@app.post("/access")
async def access(request: Request):
    values = await body(request, 200)
    if not isinstance(values, dict) or set(values) != {"youtube", "cloud"} or any(type(value) is not bool for value in values.values()):
        raise HTTPException(422, "Choose explicit YouTube and Cloud AI access")
    engine.access = values
    if not all(values.values()):
        tasks = list(engine.tasks.items())
        for run_id, task in tasks:
            store.status(run_id, "cancelled")
            store.event(run_id, "run.cancelled", "Stopped because YouTube or Cloud AI access was disabled", status="cancelled")
            task.cancel()
        await asyncio.gather(*(task for _, task in tasks), return_exceptions=True)
        engine.credentials.pop("groq", None)
    return {"access": engine.access}


def require_workflow_access():
    if not all(engine.access.values()):
        raise HTTPException(403, "YouTube or Cloud AI access is disabled in the extension")


@app.post("/runs")
async def create(request: Request):
    require_workflow_access()
    from pydantic import ValidationError
    try:
        value = RunRequest.model_validate(await body(request)).model_dump(exclude_none=True)
        key = request.headers.get("idempotency-key", "")
        if not re.fullmatch(r"[a-zA-Z0-9_-]{16,100}", key):
            raise HTTPException(400, "A valid idempotency key is required")
        run_id, created = store.create(value, key, allow_create=len(engine.tasks) < 8)
    except CapacityError:
        raise HTTPException(429, "Workflow queue is full")
    except ValidationError:
        raise HTTPException(422, "Invalid workflow input")
    except ValueError as error:
        raise HTTPException(409, str(error))
    if created:
        store.event(run_id, "run.created", "Video evidence saved; workflow queued", status="queued")
        engine.start(run_id)
    return {"runId": run_id, "created": created}


@app.get("/runs")
async def runs(videoId: str | None = None):
    return store.list(videoId, include_chat=True)


def record(run_id):
    try:
        return store.get(run_id)
    except KeyError:
        raise HTTPException(404, "Run not found")


@app.get("/runs/{run_id}")
async def run(run_id: str):
    result = record(run_id)
    result.pop("idempotency", None)
    result["plan"] = route(result["request"]["mode"], result["request"].get("question", ""))
    result["retryAt"] = store.groq_retry_at(run_id)
    return result


@app.post("/runs/{run_id}/resume")
async def resume(run_id: str):
    require_workflow_access()
    value = record(run_id)
    retry_at = store.groq_retry_at(run_id)
    if retry_at is not None:
        engine.publish_preview(run_id)
        return {"runId": run_id, "retryAt": retry_at}
    if value["status"] == "failed":
        event = store.latest_event(run_id)
        if event.get("type") == "run.failed":
            wait = re.fullmatch(r"Groq rate limit reached \(429\)\. Retry after (\d+) seconds\.", event["detail"])
            if wait:
                retry_at = event["at"] / 1000 + int(wait[1])
                if retry_at > time.time():
                    engine.groq_retry_at = max(engine.groq_retry_at, retry_at)
                    store.defer_groq(run_id, retry_at, "Waiting for Groq cooldown; workflow will resume automatically.",
                                     from_status="failed")
                    engine.publish_preview(run_id)
                    return {"runId": run_id, "retryAt": retry_at}
    if value["status"] == "cancelled":
        raise HTTPException(409, "Cancelled runs require a new execution")
    if value["status"] in {"failed", "interrupted", "paused"}:
        task = engine.tasks.get(run_id)
        if task and not task.done():
            raise HTTPException(409, "The previous attempt is finishing. Try resume again shortly.")
        if len(engine.tasks) >= 8:
            raise HTTPException(429, "Workflow queue is full")
        if store.transition(run_id, "queued", "run.status_changed",
                            "Resume queued; completed checkpoints retained",
                            from_statuses={"failed", "interrupted", "paused"}):
            engine.start(run_id)
    return {"runId": run_id}


@app.post("/runs/{run_id}/stages/{agent}/retry")
async def retry_stage(run_id: str, agent: str):
    require_workflow_access()
    record(run_id)
    if agent not in {"entities", "claims", "related", "language"}:
        raise HTTPException(422, "Choose a failed specialist stage")
    task = engine.tasks.get(run_id)
    if task and not task.done():
        raise HTTPException(409, "The previous attempt is finishing. Try again shortly.")
    if len(engine.tasks) >= 8:
        raise HTTPException(429, "Workflow queue is full")
    if not store.retry_stage(run_id, agent):
        raise HTTPException(409, "This stage is no longer available to retry")
    engine.start(run_id)
    return {"runId": run_id, "status": "queued"}


@app.post("/runs/{run_id}/pause")
async def pause(run_id: str):
    record(run_id)
    if store.transition(run_id, "paused", "run.status_changed",
                        "Workflow paused; completed checkpoints retained",
                        from_statuses={"queued", "running"}):
        task = engine.tasks.get(run_id)
        if task:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
    return {"status": record(run_id)["status"]}


@app.post("/runs/{run_id}/supply")
async def supply(run_id: str, request: Request):
    require_workflow_access()
    value = record(run_id)
    if value["status"] != "waiting_for_input":
        raise HTTPException(409, "Run is not waiting for video evidence")
    source = await body(request)
    if len(engine.tasks) >= 8:
        raise HTTPException(429, "Workflow queue is full")
    task = engine.tasks.get(run_id)
    if task and not task.done():
        raise HTTPException(409, "The previous attempt is finishing. Try again shortly.")
    if not isinstance(source, dict):
        raise HTTPException(422, "Invalid video evidence")
    if source.get("videoId") != value["video"]:
        raise HTTPException(409, "Open the source video before supplying evidence")
    from pydantic import ValidationError
    if not isinstance(source.get("transcript", []), list) or not isinstance(source.get("ocr", []), list):
        raise HTTPException(422, "Invalid video evidence")
    if len(source.get("transcript", [])) > 20000 or len(source.get("ocr", [])) > 500:
        raise HTTPException(413, "Video evidence exceeds the source limit")
    try:
        rows = {
            "title": str(source.get("title", ""))[:500],
            "transcript": [row.model_dump(exclude_none=True) for row in
                           [SourceRow.model_validate(item) for item in source.get("transcript", [])[:20000]]],
            "ocr": [row.model_dump(exclude_none=True) for row in
                    [SourceRow.model_validate(item) for item in source.get("ocr", [])[:500]]],
            "coverage": source.get("coverage", {}),
        }
    except (TypeError, ValueError, ValidationError):
        raise HTTPException(422, "Invalid video evidence")
    if not rows["transcript"] and not rows["ocr"]:
        raise HTTPException(422, "Capture or import readable evidence first")
    if not store.supply(run_id, value["video"], rows):
        raise HTTPException(409, "Run state changed; reload its status")
    engine.start(run_id)
    return {"runId": run_id, "status": "queued"}


@app.get("/runs/{run_id}/audit")
async def audit(run_id: str, after: int = 0):
    record(run_id)
    batch = store.events(run_id, max(0, after))
    cursor = batch[-1]["sequence"] if batch else after
    return {"events": batch, "nextAfter": cursor if store.events(run_id, cursor, 1) else None}


@app.post("/runs/{run_id}/cancel")
async def cancel(run_id: str):
    value = record(run_id)
    if value["status"] in {"completed", "cancelled"}:
        return {"status": value["status"]}
    store.transition(run_id, "cancelled", "run.cancelled",
                     "Cancelled by user; saved stages retained",
                     from_statuses={"queued", "running", "failed", "interrupted", "waiting_for_input", "paused"})
    task = engine.tasks.get(run_id)
    if task:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
    return {"status": "cancelled"}


@app.delete("/runs/{run_id}")
async def delete(run_id: str):
    value = record(run_id)
    if value["status"] in {"running", "queued"}:
        raise HTTPException(409, "Cancel the run before deleting it")
    task = engine.tasks.get(run_id)
    if task and not task.done():
        raise HTTPException(409, "Cancellation is finishing. Retry deletion shortly")
    # A vector collection is shared by all runs for this video.
    remaining = [r for r in store.list(value["video"], 100) if r["id"] != run_id]
    if not remaining:
        await asyncio.to_thread(models.delete_video, value["video"])
    store.delete(run_id)
    return {"deleted": True}


@app.get("/runs/{run_id}/events")
async def events(run_id: str, request: Request, after: int = 0):
    record(run_id)
    try:
        cursor = max(after, int(request.headers.get("last-event-id", "0")))
    except ValueError:
        raise HTTPException(400, "Invalid event cursor")
    async def stream():
        nonlocal cursor
        idle = 0
        while not await request.is_disconnected():
            batch = store.events(run_id, cursor)
            for event in batch:
                cursor = event["sequence"]
                yield f"id: {cursor}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"
            if not batch and record(run_id)["status"] in {"completed", "failed", "cancelled", "interrupted", "waiting_for_input", "paused"} and store.groq_retry_at(run_id) is None:
                return
            idle += 1
            if idle % 20 == 0:
                yield ": heartbeat\n\n"
            await asyncio.sleep(.3)
    return StreamingResponse(stream(), media_type="text/event-stream", headers={"X-Accel-Buffering": "no"})


@app.post("/storyboards")
async def storyboards(request: Request):
    if not engine.access["youtube"]:
        raise HTTPException(403, "YouTube access is disabled")
    try:
        value = StoryboardRequest.model_validate(await body(request, 20000))
    except ValidationError:
        raise HTTPException(422, "Invalid storyboard input")
    try:
        tiles = await storyboard_tiles(value.spec, value.duration)
    except (ValueError, OSError, httpx.HTTPError):
        return {"rows": [], "samples": 0, "limitation": "Storyboard unavailable; use live capture"}
    async with visual_slots:
        result = await ocr_tiles(tiles) if tiles else {"rows": [], "samples": 0}
    return {**result, "coverage": "Up to 48 deduplicated thumbnail samples"}


@app.post("/frame-matches")
async def frame_matches(request: Request):
    if not engine.access["youtube"] or not engine.access["cloud"]:
        raise HTTPException(403, "YouTube and Cloud AI access are required")
    try:
        value = VisualRequest.model_validate(await body(request, 1_100_000))
    except ValidationError:
        raise HTTPException(422, "Invalid visual frame or timestamp")
    key = os.environ.get("GOOGLE_VISION_API_KEY")
    if not key:
        return FrameSearch(timestamp=value.timestamp, limitation="Google Vision is not configured")
    async with visual_slots:
        try:
            async with httpx.AsyncClient(timeout=12) as client:
                response = await client.post("https://vision.googleapis.com/v1/images:annotate",
                    headers={"x-goog-api-key": key}, json={"requests": [{
                        "image": {"content": value.image.split(",", 1)[1]},
                        "features": [{"type": "WEB_DETECTION", "maxResults": 10}],
                    }]})
                response.raise_for_status()
                result = next(iter(response.json().get("responses", [])), {})
                if result.get("error"):
                    return FrameSearch(timestamp=value.timestamp, limitation="Google Vision could not search this frame")
        except (httpx.HTTPError, ValueError):
            return FrameSearch(timestamp=value.timestamp, limitation="Google Vision search unavailable")
    matches = []
    seen = set()
    for page in result.get("webDetection", {}).get("pagesWithMatchingImages", []):
        if not (page.get("fullMatchingImages") or page.get("partialMatchingImages")):
            continue
        url = page.get("url", "")
        title = re.sub(r"<[^>]*>", "", page.get("pageTitle", "")).strip()
        if title and url not in seen and re.fullmatch(r"https://[^\s]{1,1992}", url):
            matches.append(FrameMatch(title=title[:300], url=url))
            seen.add(url)
        if len(matches) == 5:
            break
    return FrameSearch(timestamp=value.timestamp, matches=matches,
                       limitation="" if matches else "No web page matching the frame was found")


@app.post("/speaker-suggestion")
async def speaker_suggestion(request: Request):
    require_workflow_access()
    try:
        value = SpeakerSuggestionRequest.model_validate(await body(request, 24000))
    except ValidationError:
        raise HTTPException(422, "Invalid speaker lookup evidence")
    credits = [title for title in [value.title, *(page.title for page in value.frameSearch.matches)]
               if re.search(r"\b(?:interview with|speaks on|says|speaking|guest|hosted by|debate with)\b", title, re.I)]
    evidence = [*credits, value.nameplate, *(line[:500] for line in value.captions)]
    tags = []
    youtube_key = os.environ.get("YOUTUBE_API_KEY") or engine.credentials.get("youtube")
    if value.videoId and youtube_key:
        try:
            async with httpx.AsyncClient(timeout=6) as client:
                lookup = await client.get("https://www.googleapis.com/youtube/v3/videos", params={
                    "part": "snippet", "id": value.videoId, "key": youtube_key, "fields": "items(id,snippet(tags))",
                })
                if lookup.is_success:
                    tags = [str(tag)[:150] for item in lookup.json().get("items", []) if item.get("id") == value.videoId
                            for tag in item.get("snippet", {}).get("tags", [])][:40]
        except (httpx.HTTPError, ValueError):
            pass
    if not any(evidence):
        return {"name": "", "source": ""}
    addressed = addressed_guest(value.captions, tags)
    if addressed:
        return addressed
    try:
        result = await engine.complete("", 'Return JSON {"name":"","source":""}. Identify only an explicitly named '
            "speaker in nearby captions, an explicit speaker credit, or a person explicitly labeled by the selected "
            "on-screen Urdu nameplate. Nameplates and captions can contain spelling errors. Use publisher tags to "
            "normalize a name when the selected nameplate or a caption address followed by a reply corroborates it. "
            "An honorific address followed directly by the person's reply counts as corroboration. "
            "Tags, party badges, topic mentions, and a matching image alone are insufficient. Copy an exact evidence string "
            "containing the returned name, or leave both fields empty.", {"frameEvidence": evidence, "publisherTags": tags})
    except (ValueError, httpx.HTTPError) as error:
        raise HTTPException(502, "Speaker suggestion provider unavailable") from error
    name, source = result.get("name"), result.get("source")
    if isinstance(name, str) and isinstance(source, str) and 0 < len(name.strip()) <= 100 and (
        (source in evidence and name in source) or (source in tags and name.strip().casefold() == source.casefold())
    ):
        return {"name": name.strip(), "source": source}
    return {"name": "", "source": ""}


@app.post("/speaker-nameplate")
async def speaker_nameplate(request: Request):
    if not engine.access["youtube"]:
        raise HTTPException(403, "YouTube access is disabled")
    import base64
    import io
    from PIL import Image, ImageOps
    try:
        value = NameplateRequest.model_validate(await body(request, 1_100_000))
        with Image.open(io.BytesIO(base64.b64decode(value.image.split(",", 1)[1], validate=True))) as frame:
            width, height = frame.size
            if width * height > 8_000_000:
                raise HTTPException(413, "Image dimensions exceed OCR budget")
            x, y = round(value.x * width), round(value.y * height)
            tiles = []
            for dx, dy in ((max(1, width // 13), max(1, height // 34)), (max(1, width // 11), max(1, height // 27))):
                tile = frame.crop((max(0, x - dx), max(0, y - dy), min(width, x + dx), min(height, y + dy))).convert("L")
                tile = ImageOps.autocontrast(tile).resize((max(320, tile.width * 4), max(80, tile.height * 4)))
                for variant in (tile, ImageOps.invert(tile)):
                    image = io.BytesIO()
                    ImageOps.expand(variant, 18, fill=variant.getpixel((0, 0))).convert("RGB").save(image, "JPEG", quality=95)
                    tiles.append({"image": "data:image/jpeg;base64," + base64.b64encode(image.getvalue()).decode(),
                                  "timestamp": value.timestamp, "nameplate": True})
    except (ValueError, OSError):
        raise HTTPException(422, "Unreadable nameplate crop")
    try:
        async with visual_slots:
            result = await ocr_tiles(tiles)
    except (ValueError, OSError, asyncio.TimeoutError) as error:
        raise HTTPException(502, "Urdu nameplate OCR unavailable") from error
    candidates = []
    for language, pattern in (("eng", r"[A-Za-z]{2}"), ("urd", r"[\u0600-\u06ff]{2}")):
        rows = [row for row in result["rows"] if row["language"] == language and re.search(pattern, row["text"])]
        best = max(rows, key=lambda row: row["confidence"], default=None)
        if best:
            candidates.append({"text": best["text"][:150].strip(), "confidence": best["confidence"], "language": language})
    return {"text": " / ".join(row["text"] for row in candidates if row["confidence"] >= 55)[:300],
            "candidates": candidates}


@app.post("/visual-text")
async def visual_text(request: Request):
    if not engine.access["youtube"]:
        raise HTTPException(403, "YouTube access is disabled")
    try:
        value = VisualRequest.model_validate(await body(request, 1_100_000))
    except ValidationError:
        raise HTTPException(422, "Invalid visual frame or timestamp")
    image = value.image
    import base64, io
    from PIL import Image
    try:
        with Image.open(io.BytesIO(base64.b64decode(image.split(",")[1], validate=True))) as frame:
            if frame.width * frame.height > 8_000_000:
                raise HTTPException(413, "Image dimensions exceed OCR budget")
    except (ValueError, OSError):
        raise HTTPException(400, "Unreadable frame")
    async with visual_slots:
        return await ocr_tiles([{"image": image, "timestamp": value.timestamp}])


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=7432, workers=1)
