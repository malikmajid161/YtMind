# Counterexample Lab — revised build and research plan

2026-10-27. Replaces the proposed Watch Once, Do Forever workstream. The existing YouTube, webpage and desktop features remain in place. Context Engine and Memex are deferred independent workstreams; they are not prerequisites for this experiment.

## Product outcome

From captured Python tutorial code and its source timestamps, identify a testable claim, search for a failure, reduce it to a small reproducible input, explain the boundary of the claim, and optionally propose and re-test a repair. The interface must distinguish actual execution from a model suggestion. Ambition is broad; supported execution remains explicit and measurable.

The agent loop is: source → candidate specification → oracle approval → test strategy → execution → inspect outcome → refine input → minimize failure → replay → explain. A repair is a candidate until it passes independent checks. It is never written over a user's project or run on the desktop automatically.

## Truth labels

- **Observed exception / timeout:** actual execution outcome. A crash may be intended input rejection; a timeout establishes only that a configured budget was exceeded.
- **Specification mismatch:** observed result differs from a human-approved assertion. Show the assertion, approval, source, input, output and error.
- **Reference disagreement:** result differs from a versioned reference on its documented valid domain. A reference can itself be unsuitable or wrong.
- **Metamorphic violation:** a specified relation fails across related executions. The relation requires provenance/approval; failure is not automatically algorithmic incorrectness.
- **Unverified candidate:** model suggestion not established by execution and an adequate oracle.
- **Unsupported / inconclusive:** missing source, rejected code, ambiguous contract, resource failure or unavailable runtime. Never relabel these as success.

“Verified” always names the approved property and observed reproduction, not universal correctness. Keep exact source evidence separate from inferred prerequisites and explanations.

## Experiment matrix: different approaches, equal opportunity

| Technique | What it adds | Main failure mode | Measurement |
| --- | --- | --- | --- |
| Fixed boundary cases | Empty, singleton, duplicates, negatives, Unicode, type/domain boundaries | Mostly invalid inputs if the contract is unclear | Confirmed failures per execution, invalid-input rate |
| Seeded random / property-based generation | Broader input distributions with reproducible seeds | Bad generator/property; dependency compatibility | Yield, coverage of predefined input partitions, replay rate |
| LLM edge-case proposal | Uses transcript/code semantics | Invented expected behavior, repetition | Oracle validity, unique confirmed failures, tokens/cost |
| Metamorphic testing | Checks relations without knowing every exact output | Invalid relation | Approved relations violated, false-positive rate |
| Differential testing | Compares suitable reference implementations | Domain/version mismatch or shared bug | Confirmed discrepancies under reference contract |
| Mutation-guided testing | Measures whether tests detect deliberately altered programs | Equivalent/invalid mutants; inflated scores | Kill rate excluding independently adjudicated equivalent mutants |
| Adaptive agent search | Uses previous traces/results to choose the next input | Extra compute masquerading as intelligence | Improvement over budget-matched non-adaptive search |
| Failure minimization | Shrinks the input while retaining the same failure/property | Changes failure cause or invalidates domain | Size reduction, replay stability, added executions |
| Repair and independent re-test | Produces a candidate fix and checks regression cases | Overfitting to discovered example | Held-out pass rate, regressions, behavioral diff |

Try combinations only after measuring individual strategies. Begin with deterministic local generators; evaluate Hypothesis compatibility separately before choosing it. Never install a dependency merely because the plan mentions it.

Out-of-box extensions to investigate after baseline: disagreement-guided input selection, uncertainty-triggered human oracle questions, a map of where a tutorial claim stops holding, counterexample transfer between related implementations, and a compact reproducibility bundle linking code/input/assertion/runtime/source. These are hypotheses to test, not promised contributions.

## Execution boundary and feasibility gate

Use an isolated browser runner prototype, targeting locally packaged Pyodide in a disposable worker. **A worker alone is not a security boundary.** First demonstrate that executed code cannot reach extension APIs/storage, provider keys, cookies, local helper endpoints, arbitrary network, parent-page objects or real filesystem mounts. Use a separately constrained runner context; do not execute tutorial code directly in a privileged panel worker. Disabling a Python import or replacing fetch alone is insufficient isolation.

Official Pyodide docs describe JavaScript interoperability and filesystem options, so browser-hosted Python must not be assumed incapable of accessing host capabilities: [FAQ](https://github.com/pyodide/pyodide/blob/main/docs/usage/faq.md). Its interrupt setup has specific worker/shared-buffer requirements: [interrupt documentation](https://pyodide.org/en/0.27.7/usage/keyboard-interrupts.html). This plan instead requires parent-controlled worker termination as the hard wall-clock stop; graceful interrupts can be an additional mechanism after compatibility testing.

Prototype scope: small pure Python functions, explicit inputs, JSON-compatible bounded results. No arbitrary packages, filesystem/network tasks, GUI, native subprocesses or external credentials. Bound source/input/output sizes, executions and wall time. Measure cold startup separately from warm execution. Browser workers do not provide a reliable per-worker hard memory quota: report this limitation, test bounded workloads, reject allocation-heavy unsupported programs, and do not claim protection against every malicious program. If the isolation gate fails, stop runner integration and revise architecture rather than silently broadening permissions.

## Numbered implementation steps — one per approval

### CL-1 — Execution/claim contract, no runtime dependency

Proposed files: `docs/COUNTEREXAMPLE_CONTRACT.md`, `agents/counterexample-contract.js`, `tests/counterexample-contract.test.js`.

Define versioned in-memory request/result validation, source provenance, oracle kind/approval, outcomes, limits and cancellation states. This is not an IndexedDB migration. Reject executable assertion strings as trusted oracles, missing provenance, forged approved states and non-finite/unbounded payloads. Human approval must bind to a hash of the specification, code and revision; edited content invalidates approval. Specify the trusted approval boundary before implementing it.

Acceptance: valid and invalid fixtures; changed-contract approval invalidation; crash/timeout never automatically means incorrect; no unexecuted candidate may be labeled reproduced; existing tests and build. No Pyodide install or manifest change in this step.

### CL-2 — Runner isolation feasibility spike

Before implementation, explicitly approve exact Pyodide version, packaging size/license and any CSP/sandbox manifest change. Proposed files: runner adapter, constrained sandbox page, worker, build integration and real browser security tests; exact paths finalized in the step plan.

Acceptance: actual Python result, exception, endless-loop termination, bounded output, cancellation, clean fresh-run state, denial of network/helper/key/storage/parent access, UI responsive during execution. Record blocked attack attempts as well as successful ones. Real runtime required; mocks cannot establish isolation. No production UI integration if any critical boundary fails.

### CL-3 — Deterministic search and minimizer

Reuse [code extraction](../src/code.js) and [source handling](../src/source.js), without weakening exact-source validation. Add deterministic seeded generators, domain checks, approved reference/property registry, case deduplication and shrinking that preserves failure identity. Explicitly pasted code is labeled user-provided, not video-extracted.

Acceptance: known-correct and seeded faulty functions, intentional rejection cases, same seed replay, reproducible minimal cases, budget limits, no false mismatch for allowed rejection. No model call required.

### CL-4 — Adaptive AI strategy and source-backed claims

Reuse [provider adapter](../src/groq.js) and [service orchestration](../src/service.js). Model emits bounded candidate inputs/specifications only. Approval precedes using generated properties as correctness oracles. Persist no model-supplied approval field. Compare adaptive, non-adaptive and deterministic strategies under identical budgets.

Acceptance: real selected-provider experiments where configured; malformed/adversarial responses rejected; source-supported claim distinguished from inferred contract; complete trace/cost/seeds logged. No fabricated live success when credentials or service are unavailable.

### CL-5 — Lab interface and reproducibility export

Integrate through existing [Lab](../src/lab.js), [panel](../src/panel.js) and source-reference UI. Show code provenance, claim review, Run/Stop, strategy, input/expected/actual, oracle label and source moment. Export Markdown plus machine-readable experiment bundle with code/runtime hashes and replay instructions. Keep raw source unchanged; English explanations, questions accepted in other languages. Any persisted schema requires explicit approval and migration tests before implementation.

Acceptance: no-source/unsupported/loading/error/cancel/success states; narrow/wide keyboard-accessible UI; reload/history behavior documented and tested; no privileged capability in runner; original YouTube workflows pass regression.

### CL-6 — Research ablations, held-out evaluation and optional repair

Freeze code corpus, properties, valid domains, seeds, budgets and scoring before evaluating held-out cases. Separate development and held-out code/tutorial sources; deduplicate related examples to avoid leakage. Initially use manually adjudicated small functions, including correct programs and intentional exceptions. Review extraction accuracy separately from testing quality.

Measure fault detection precision/recall against labeled faults, false positives on correct programs, unique confirmed failures, replay success, minimization ratio, timeout/unsupported rates, cold/warm latency, execution count and AI tokens/cost. Report all denominators and failure logs. Use paired repeated seeds with uncertainty intervals; do not select only the best run. Mutation score is supplemental, not proof of real-world fault detection.

Only then trial repair, with tests withheld from the repair agent and independent regression assessment. A fixed discovered case is not evidence of general repair correctness.

### CL-7 — Learning pilot and paper artifacts

Three conditions: ordinary notes, notes plus unverified LLM edge cases, notes plus verified counterexamples. Equal study duration and comparable example counts/reading load. Use matched but non-identical topic tasks; counterbalance order and topic assignment, use pre-test and unseen post-test, and optional delayed retention. Control carryover and disclose residual confounds. Verification can change example quality/content: do not interpret condition differences as a pure label effect. If investigating trust in the verification label itself, use a separate matched-content experiment.

Recruit with consent and anonymous identifiers; no fabricated human judgments. Determine sample size feasibility/power before strong claims. Predefine one primary learning outcome and compare verified versus unverified as the primary contrast. For three within-subject conditions, use an appropriate omnibus/repeated-measures analysis and corrected planned pairwise tests; Wilcoxon paired contrasts where assumptions warrant, paired effect size and uncertainty intervals. Label small-sample work a pilot. Mixed/negative findings remain reportable. Optional expert review evaluates oracle validity separately from learner scores.

Acceptance: frozen protocol, genuine participant annotations, complete anonymized results, reproducible analysis, limitations and literature-grounded contribution. No “first ever” claim without a documented systematic search.

## Working rules retained

One numbered step per turn: PLAN → IMPLEMENT → actual tests → regression → report → STOP. Update [PROGRESS.md](PROGRESS.md) each step. New dependency, persistence schema and permission changes need explicit approval. No destructive workflow, provider message or external side effect inherits approval from a model-generated plan. Keep credentials/sign-in cookies out of prompts and exports. Selected AI operations send only necessary source content. Existing architecture risks remain visible in [ARCHITECTURE_MAP.md](ARCHITECTURE_MAP.md).

Current completion: revised plan only. CL-1 through CL-7 are not implemented. Next proposed step: **CL-1**, after APPROVED.
