# YouTube workflow runtime

The workflow dashboard is available from **Workspace → YouTube workflow dashboard** on a YouTube video. It opens a dedicated extension workspace with Live Summary, AI Assistant and Video Intelligence.

## Start locally

Run from `app` with Node 22+ and Python 3.12+.

```powershell
npm ci
npm run setup:workflow
npm run build
# Configure .env.local before starting the service.
npm run start:workflow
```

Keep the workflow service configuration in the ignored `.env.local` file in the same folder as `package.json`:

```dotenv
YTMIND_EXTENSION_ID=your-32-character-extension-id
GROQ_API_KEY=your-groq-key
YOUTUBE_API_KEY=your-youtube-data-api-key
```

Load `app/dist` from Chrome's Extensions page with Developer mode enabled. Copy the loaded ID into the environment file and restart the local service after changing configuration. Open the dashboard and choose **Reconnect service** to open a local session. Connecting also makes extension study tools use the local service for Groq requests. Keep the service running for those tools. `GROQ_MODEL`, `WIKIMEDIA_USER_AGENT`, and `WIKIMEDIA_ACCESS_TOKEN` are optional.

Public related-video discovery uses `YOUTUBE_API_KEY`. Search requests have a transactional local budget of 80 calls per UTC day. Other applications using the same provider project can consume additional quota.

**Research speaker & interviews** in Video Intelligence checks speaker credits and opening captions, reviews factual claims and government criticism in context, and searches YouTube for interviews on the topic. It attempts to retrieve captions for up to three related results so any attributed perspectives can be cited. Set `GOOGLE_VISION_API_KEY` in `app/.env.local` to enable Google Cloud Vision Web Detection for the current frame. Run records retain matching page links and the frame timestamp. The frame image itself is sent to Google only when this action is used with the key configured.

## Execution and recovery

One loopback-only FastAPI process on port 7432 owns runs. SQLite WAL transactions store source requests, per-agent artifacts and ordered events under `artifacts/workflow`. LangGraph routes through six implemented agent functions. Each completed node is a durable checkpoint. Restarted runs remain interrupted until resumed, then reuse saved successful node results. Pause and resume use the same checkpoints. A completed run with a failed specialist can retry that specialist and regenerate synthesis while keeping the other checkpoints. A partially completed model stage may need another provider request.

Closing the workspace disconnects its stream while service-side work continues. If public captions are unavailable and there is no usable saved evidence, the service stores a waiting run. Capture or import evidence in the source video workspace and choose **Supply saved evidence** to continue. Cancellation stops asynchronous orchestration and active HTTP requests. An already-running local model inference or indexing thread may finish its current bounded operation.

SSE uses bearer-authenticated fetch streaming, ordered event IDs, replay, heartbeat comments and duplicate suppression. A service restart invalidates the in-memory session token. The client reconnects and offers resume when execution was interrupted. Event retention currently follows run retention. Cancelled runs are purged after seven days on service startup. Other runs persist until deleted.

## Sources and coverage

The dashboard uploads the complete stored transcript rather than the legacy runner's 100-row sample. When missing, the service attempts publicly accessible captions through the existing media tools. Unsupported, unavailable and challenged sources remain unavailable. The workflow has no access-control evasion behavior. Existing audio transcription remains available in YTMind when captions cannot be obtained.

Model context remains bounded. Summaries use at most 32 time-distributed chunks. Questions use lexical retrieval or opt-in multilingual hybrid retrieval. The UI reports selected and total chunks. Captured and imported sources can cover only part of the video.

Storyboard manifests come from the current player response. The adapter accepts fixed YouTube image hosts, samples at most 48 tiles from at most 16 sheets, maps available timing metadata, and deduplicates perceptual hashes. OCR uses the installed English/Urdu Tesseract assets in a separate Node process. Missing storyboards use one live frame. Thumbnail quality can limit text recognition.

Entity names and content-analysis quotes must match supplied evidence. Wikipedia and Wikidata return candidate identities with visible ambiguity. Claim assessments stay insufficient when NLI or relevant evidence is unavailable. NLI scores describe passage relationships and are uncalibrated. Related-video metadata is distinguished from retrieved transcript evidence. Comparison can fetch at most three public related caption tracks when enabled.

## Browser resource budget

- Standard extension has no bundled model weights or Python runtime.
- Models, Chroma, LangGraph and dashboard OCR run outside Chrome.
- Two backend workflows may run concurrently, with at most eight queued/active tasks.
- Torch inference uses two CPU threads and a model lock. Model weights are released after five minutes of inactivity.
- OCR uses one local batch at a time.
- The dashboard retains at most 150 event rows.
- Provider deltas are persisted in batches and rendered once per animation frame.
- Repeated Markdown parsing is avoided during streaming.
- Saved visual evidence is projected from IndexedDB cursors without retaining image collections.

Semantic retrieval and NLI are opt-in. Install model weights explicitly with `npm run setup:workflow:models`. Downloads use bounded range requests and checksum verification under `artifacts/workflow-models`. Runtime inference uses installed local files and never starts automatic weight downloads. These models consume memory in the local service. Default workflows use lexical retrieval and skip NLI loading.

## Vector index

The optional index uses Chroma with `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2`. Stable evidence hashes permit incremental upserts. Superseded chunks are removed after replacement indexing. Deleting the last run for a video removes its loaded vector entries. Store migrations currently initialize schema version 1. Provider and model failures retain the lexical path and disclose unavailable analysis.

## MCP

```powershell
npm run start:mcp
```

The MCP server uses stdio under the local user's process permissions. It exposes six read-only tools for saved videos, transcripts, entity results, claim results, evidence search and run status. `YTMIND_MCP_SCOPES` restricts granted scopes. Default scopes are `library,transcript,entities,claims,evidence,runs`. It does not expose arbitrary file or network operations. Remote MCP hosting requires a separate authenticated deployment design.

## Verification and evaluation

```powershell
npm run check
npm run test:workflow
$env:TEST_BROWSER_EXE = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
node tests/video-workspace.mjs
python -m workflow.evaluate annotations.json --output artifacts/workflow-evaluation.json
```

The annotation JSON includes `dataset`, `annotationProtocol`, and `cases` with unique `id` values. Each case may include reference transcripts, entity IDs, claim verdicts, relevant evidence IDs, and `ytmind`/`baseline` observations. Observations may include transcript text, resolved entity IDs, claim verdicts, retrieved evidence IDs, human `citationSupport` booleans, `latencyMs`, `firstTokenMs` and measured `costUSD`. Missing measurements remain null. Test fixtures establish software behavior. Held-out Urdu/English accuracy and research claims require independently annotated data.

## Wikimedia access errors

An early request returned HTTP 403 because the app identification was incomplete. The default now identifies the actual YTMind project at `https://github.com/malikmajid161/YtMind`. Live Wikipedia and Wikidata retrieval passed with this identity. OAuth is optional for authorized account access. Set `WIKIMEDIA_USER_AGENT` or `WIKIMEDIA_ACCESS_TOKEN` only when overriding the default or adding account access. Credentials remain in service memory and are excluded from run records.

User-triggered lookups follow Wikimedia's interactive API guidance. Background callers can request `interactive=False`, which enables `maxlag=5`. API-level errors inside HTTP 200 responses are checked explicitly rather than reported as empty successful results.

An upstream 403 or rate-limit response produces an actionable limitation. The engine pauses Wikimedia requests for five minutes after such a response. Updating Wikimedia credentials clears that cooldown. An existing network-level block may still require the operator to contact `bot-traffic@wikimedia.org`. App configuration cannot guarantee upstream approval.

The official operator guidance is at https://wikitech.wikimedia.org/wiki/Robot_policy.

## Interrupted model downloads

`npm run setup:workflow:models` resumes completed weight-file ranges. A sidecar ledger records committed ranges. Older partial files are provisionally reused and accepted only after full SHA-256 verification against the repository metadata. Corrupt partial seeds trigger a complete bounded retry. Connection failures retain the partial file for another resume attempt. Ready markers are created only after all required model files have been installed.

## Backend compatibility and access changes

The dashboard requires workflow protocol version 2, reported by `/health`. A stale service produces a clear restart message before a new workflow starts. The service root provides a status page and favicon requests are handled explicitly. Removed runs are removed from the active view with an actionable history message.

Once a dashboard connection is configured, extension access changes are forwarded to the local runtime. Disabling YouTube or Cloud AI access cancels queued/active backend jobs and blocks new execution. Saved records remain available. Closing a dashboard disconnects monitoring while server-capable work continues.
