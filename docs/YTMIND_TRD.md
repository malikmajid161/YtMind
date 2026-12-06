# Yt Mind Technical Requirements and Delivery Plan

## Architecture and deployment

Use the existing Chrome MV3 extension, IndexedDB, FastAPI, SQLite WAL, Chroma, and LangGraph. The extension owns player capture, local permissions, and rendering. The service owns accepted run inputs, server execution, checkpoints, credentials, and authoritative replay. A closed dashboard disconnects its stream. Losing player access affects only browser-dependent work. Use a paired loopback service for the first release. A hosted service adds TLS, user identity, tenant-scoped storage, operating costs, and data residency decisions. Choose it only with an approved deployment scope.

## Contracts and recovery

Version Run, RunEvent, StageCheckpoint, EvidenceItem, Artifact, Citation, EntityMention, ResolvedEntity, Claim, VerificationAssessment, ConversationMessage, and ToolInvocation. Runs carry owner, video, input revision, stage, status, timestamps, and last event sequence. Evidence carries a stable ID, video, source kind, time range, language, quality flags, content hash, source revision, and optional artifact reference. Keep media outside events and require citations to resolve to a matching evidence revision.

Validate transitions across queued, running, waiting_for_input, interrupted, completed, failed, and cancelled. Distinguish retryable and terminal errors. Persist successful work with its replay event atomically. Resume from durable checkpoints. An external call interrupted before it commits may require another request. Capture submissions must be bounded and idempotent and match the expected video and input revision. Use a single service worker until run ownership can be enforced across processes.

Publish authenticated create, get, list, audit, subscribe, cancel, retry, resume, artifact, and delete contracts with limits, error codes, ownership, compatibility, and idempotency. SSE uses ordered IDs, replay cursors, heartbeat, duplicate suppression, bounded buffering, and snapshot fallback when history expires. Define retention and tested migration recovery before changing the schema.

## Sequential implementation

| Phase | Dependency | Deliverable and exit gate | Status |
| --- | --- | --- | --- |
| 0. Product and architecture | Audit | Agree on requirements, scope and deployment. Record the baseline and test entry points. | Drafts delivered with local-first assumption |
| 1. Durable run recovery | 0 | Atomically persist transitions and stage outcomes. Add durable browser-input waiting, validated stage retries, safe checkpoint reuse, and interruption recovery. Exercise player loss, browser closure, service restart, duplicate requests, and cancellation in Chrome and backend tests. | Started with atomic writes and truthful stage events |
| 2. Three-tab dashboard | 1 | Finish conversation threads, evidence browsing, freshness, partial-answer and interruption states. Exercise all seven intelligence views and dashboard accessibility. | Existing baseline |
| 3. Service contracts and access | 1–2 | Publish and test the API, artifact lifecycle, bounded SSE replay and snapshot, migration, privacy settings, retention and authorization. Verify reconnect, rejection, deletion, and legacy migration. | Existing baseline |
| 4. Multimodal evidence | 3 | Preserve timed and revised sources, OCR quality and disagreement. Verify bounded storyboards, captured frames, translations and ASR provenance using real videos and navigation changes. | Existing baseline |
| 5. Retrieval | 4 | Finish versioned indexing, deletion, rebuild and corruption recovery. Compare multilingual hybrid retrieval and BM25 on a fixed query set. | Existing baseline |
| 6. Entity linking | 4–5 | Add contextual linking, aliases, language variants, ambiguity and freshness. Measure mention precision, recall, and link accuracy. | Existing baseline |
| 7. Claim verification | 5–6 | Add source/date assessment, explicit relationships and model versions, then validate four verdicts on annotated claims across languages. | Existing baseline |
| 8. Related content | 5–6 | Deduplicate and cache searches under quota. Rank relevant results, report empty transcripts, and validate cited agreements and disagreements on real results. | Existing baseline |
| 9. Multilingual analysis | 4, 6–8 | Evaluate script, code-switching, ASR/OCR errors, negation, sarcasm, quotations, and political criticism. Report errors by category. | Existing baseline |
| 10. Supervisor hardening | 6–9 | Validate typed agent inputs and outputs, budget and cancellation propagation, partial success, artifact reuse, and complete audit outcomes. | Existing baseline |
| 11. Read-only MCP | 3, 10 | Apply scopes, provenance, output limits, pagination, timeouts, and audits to six tools. Exercise allow and deny paths over stdio. | Existing baseline |
| 12. Release | 1–11 | Run integrated Chrome/provider checks and held-out evaluation. Publish metric denominators, failure cases, cost, resource budgets, and measured thresholds. | Pending |

## Verification and operating limits

Run `npm run check`, `npm run test:workflow`, and the Chrome QA suite at affected gates. Keep workflow time, token and source budgets configurable. Record stage latency, first progress and answer times, retries, cache hits, replay counts, recovery, storage, and cost. Redact secrets and sanitize generated output. Use explicit consent for provider-bound evidence. Keep remote calls within permitted destinations and bound uploads, downloads, parsing, and image decoding.
