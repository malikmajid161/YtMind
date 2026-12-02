# Workflow implementation and verification

Verified on 2 December 2026.

| Area | Implemented | Verification and remaining dependency |
| --- | --- | --- |
| Run persistence | Transactional SQLite requests, ordered events, checkpoints, cancellation, restart recovery, replay and deletion | Backend tests and real loopback API lifecycle passed |
| Dashboard | Three tabs, live execution nodes, responsive answers, source links, saved runs and audit export | Chrome integration passed with mocked provider/service responses |
| Supervisor | Six actual LangGraph agent nodes and conditional intent routing | Graph execution, routing and checkpoint reuse tests passed |
| Transcript evidence | Complete stored transcript upload, bounded context selection, public caption adapter | 240-segment retention regression passed; public-video retrieval remains dependent on source availability |
| Visual evidence | Storyboard parsing, timed tile extraction, perceptual deduplication, external-process English/Urdu OCR and player-frame fallback | Parser/origin tests passed; actual authored English OCR fixture returned exact text at engine confidence 95; representative live-video coverage remains unverified |
| Vector retrieval | Persistent Chroma index, stable IDs, incremental updates, stale-chunk removal and hybrid ranking | Actual Chroma query/deletion smoke passed with fixture vectors; multilingual weights installed and SHA-256 verified; actual Roman Urdu semantic-search smoke passed |
| Entity discovery | Source-checked mentions, Wikipedia candidates, Wikidata disambiguation and visible uncertainty | Live Wikipedia/Wikidata retrieval passed through the real LangGraph entity workflow after correcting app identification and interactive request handling; provider extraction used a fixture |
| Claim assessment | Factual-claim extraction, evidence retrieval, optional multilingual NLI and four verdicts | Verdict and insufficient-evidence regressions passed; NLI weights installed and SHA-256 verified; actual English support/contradiction and Urdu support fixtures passed; held-out quality evaluation remains pending |
| Related content | YouTube Data API search, local daily budget, saved-library reuse and optional caption comparison | Provider key and representative live searches remain required |
| Language analysis | Source-checked contextual findings, neutral categories and explicit English/Urdu/Roman Urdu answer preference | Source validation covered; multilingual quality targets require annotated clips |
| MCP | Six read-only stdio tools with per-process scope controls | Real MCP initialize/list/call and denied-scope tests passed |
| Evaluation | Annotated observation reader, WER, entities, claim confusion, precision@5, citation support, timing and cost metrics | Metric tests passed; independent annotations and actual baseline observations remain required |

## Verification totals

- 180 JavaScript tests passed.
- 22 Python/backend/MCP/download recovery tests passed.
- Standard extension build passed at approximately 0.86 MB unpacked.
- Source credential scan passed.
- Duplicate-file check passed.
- Chrome workflow test passed, including 160–320px legacy views, 320/400/600px dashboard checks, streamed answers, citation links and reload restoration.
- Actual local HTTP authentication, run creation, failure audit and deletion passed without provider calls.
- Actual Tesseract OCR and actual Chroma persistence/query/deletion were checked separately.

## Operating state

The workflow service is installed in the project-local virtual environment and listens on `127.0.0.1:7432` when started with `npm run start:workflow`. It accepts only the paired extension and authenticated requests. Provider credentials must be configured through the dashboard or service environment. Model weights are installed explicitly with `npm run setup:workflow:models`; runtime requests do not initiate downloads.

The implementation uses a local service to keep models, orchestration, indexing and dashboard OCR outside Chrome. Remote multi-user hosting and an HTTP MCP deployment would require their own identity and deployment configuration. The current MCP transport is stdio under the local user's process permissions.

The numerical entity, claim, language and research targets have not been established by these engineering tests. Authored fixtures and mocked providers do not measure held-out real-video accuracy.

## Senior QA and UI review

The six-agent process graph draws measured SVG connections, animates packets only on active backend stages, stops packet motion on terminal or disconnected states, and honors reduced-motion preferences. The existing font families were retained. Controls reflow to complete rows and node cards stack at narrow widths. Settings checkboxes and complete source titles no longer rely on clipped labels.

Automated accessibility checks cover the seven study tabs, workspace/settings dialogs, and the workflow dashboard in light and dark modes. Layout tests cover 320, 360, 400, 460, 600 and 900px, with additional legacy workspace checks at 160 and 240px. These tests assess their fixture states rather than every possible user document or third-party page.

Regression coverage includes expired sessions, protocol mismatch, split CRLF/Unicode SSE, duplicate event suppression, run switching, active-stage animation, reduced motion, missing runs, queue admission, invalid visual inputs, privacy cancellation, and sanitization of generated answer HTML. A compatible dependency update resolved the reported npm advisory; the latest npm audit reported zero vulnerabilities.

Real Groq answers still require the user's configured provider key. The local service had no Groq key configured during this review, so provider generation tests used deterministic fixtures. Live Wikimedia retrieval, model loading/inference, Chroma persistence, OCR, MCP and local API behavior were tested separately. Independent real-video accuracy, annotated research targets and million-user scale remain unverified.

Run `npm run test:qa` for the consolidated regression suite after installing workflow dependencies and the test browser. The existing extended-build UI integration suite was also exercised, then the standard lightweight build was restored.
