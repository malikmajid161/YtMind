# Yt Mind Product Requirements

## Objective and audience

Help students, researchers, and multilingual viewers understand a YouTube video, inspect supporting evidence, and return to interrupted work. The primary entry point is the workflow dashboard opened from a video workspace. The first release targets a single user with a paired Chrome extension and local service.

## Product requirements

| ID | User outcome | Acceptance |
| --- | --- | --- |
| P1 | Ask follow-up questions in the AI Assistant | Reopen a video and continue a selected conversation. English, Urdu, and Roman Urdu input and output preferences persist. A question never uses history from a different video or thread. The user can cancel and retry, and partial output carries a visible status. |
| P2 | Check how an answer is supported | Citations open the correct video and timestamp or the cited external document. Sources identify speech, OCR, visuals, metadata, documents, or notes. The workspace shows observed coverage and bounds claims to the available material. |
| P3 | Run focused Video Intelligence tasks | Key Moments, People and Entities, Fact Check, Related Discussions, Compare Perspectives, Language Analysis, and Sources and Evidence are accessible. Expensive tasks run on demand. Reused results show source revision and freshness. |
| P4 | Follow and recover a run in Live Summary | See the responsible component, completed stages, evidence coverage, and actual provider output. Workspace closure preserves service-side work. Missing browser input shows an actionable waiting state. Resume reuses completed stages. |
| P5 | Understand uncertainty | Entity ambiguity stays visible. Claim verdicts include dated passages and limitations. Comparisons cite accessible excerpts from each video. Contextual language findings identify quotation, reporting, criticism, and uncertain cases. |
| P6 | Control data and access | Users can inspect what will be sent to a provider, manage credentials, export or delete records, and disable access. MCP readers receive only the records and tools authorized for them. |
| P7 | Use the dashboard with assistive technology | Verify keyboard and screen-reader use, visible focus, both themes, long citations, and mixed-direction text and code at 320, 400, and 600 px across loading, streaming, and error states. |

## Release evidence

Require a real video-to-cited-answer run and a recovery exercise through the normal Chrome entry point. Track citation support, unsupported claims, task completion, first-output latency, total latency, storage, and provider cost. Compare with the current extension, BM25, and a plain model where applicable. Freeze the dataset, annotation rules, budgets, and numeric release thresholds before held-out measurement. Report fixture, mocked integration, and live results separately. Remote hosting requires its own identity, privacy, and deployment decision.

## Delivery phases

Each phase inherits the regression suite and requires an integrated demonstration before it can close. Progress and engineering exit gates are in [Technical Requirements](./YTMIND_TRD.md).
