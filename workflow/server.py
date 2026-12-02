"""Loopback-only, paired-extension API for durable workflows and bounded SSE replay."""
import asyncio
import hmac
import json
import os
import re
import secrets
import httpx
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, StreamingResponse, HTMLResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from .store import RunStore, CapacityError
from .knowledge import Models, MODEL_ROOT, storyboard_tiles, ocr_tiles
from .engine import Engine, route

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
    maintenance = asyncio.create_task(release_idle_models())
    yield
    maintenance.cancel()
    await asyncio.gather(maintenance, return_exceptions=True)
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
        response.headers["Vary"] = "Origin"
    response.headers["Cache-Control"] = "no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


async def body(request, limit=3_000_000):
    content = bytearray()
    async for block in request.stream():
        content.extend(block)
        if len(content) > limit:
            raise HTTPException(413, "Payload exceeds workflow budget")
    try:
        return json.loads(content)
    except (ValueError, UnicodeError):
        raise HTTPException(400, "Invalid JSON")


class SourceRow(BaseModel):
    model_config = ConfigDict(extra="ignore")
    text: str = Field(max_length=12000)
    startTime: float = Field(default=0, ge=0, le=86400)
    endTime: float | None = Field(default=None, ge=0, le=86400)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    videoId: str = Field(pattern=r"^[a-zA-Z0-9_-]{11}$")
    title: str = Field(default="", max_length=500)
    mode: str = Field(pattern=r"^(summary|notes|chat|entities|claims|related|compare|language|full)$")
    question: str = Field(default="", max_length=8000)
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


@app.get("/health")
async def health():
    return {"ready": True, "paired": bool(paired_id()), "version": 1, "protocolVersion": 2,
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
    return store.list(videoId)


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
    return result


@app.post("/runs/{run_id}/resume")
async def resume(run_id: str):
    require_workflow_access()
    value = record(run_id)
    if value["status"] == "cancelled":
        raise HTTPException(409, "Cancelled runs require a new execution")
    if value["status"] in {"failed", "interrupted"}:
        if len(engine.tasks) >= 8:
            raise HTTPException(429, "Workflow queue is full")
        store.status(run_id, "queued")
        engine.start(run_id)
    return {"runId": run_id}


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
    store.status(run_id, "cancelled")
    store.event(run_id, "run.cancelled", "Cancelled by user; saved stages retained", status="cancelled")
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
            if not batch and record(run_id)["status"] in {"completed", "failed", "cancelled", "interrupted"}:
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
