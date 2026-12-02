# Counterexample Lab — research protocol and claim boundaries

Date: 2026-10-27. Status: protocol prepared; no human study has been conducted.

## Research questions

RQ1: Under matched execution/model budgets, does execution-feedback-guided search discover more independently adjudicated failures than deterministic boundaries, random generation and non-adaptive LLM proposals?

RQ2: Do approved-oracle counterexamples improve unseen-code edge-case reasoning more than equally timed notes plus unverified examples? Ordinary notes provide a third reference condition.

RQ3: Can users select collection scopes while the system prevents excluded-module writes and cloud-off egress, without damaging existing YouTube workflows?

## Existing work and proposed contribution

Property-based generation/shrinking, metamorphic testing and execution-feedback agents already exist. Do not claim these methods were invented by YTMind:

- [Hypothesis documentation](https://hypothesis.readthedocs.io/en/latest/settings.html): generation and shrinking machinery.
- [The Oracle Problem in Software Testing: A Survey](https://discovery.ucl.ac.uk/id/eprint/1471263/): specification/oracle uncertainty is an established research problem.
- [A Survey on Metamorphic Testing](https://eprints.whiterose.ac.uk/id/eprint/110335/): relations between executions can supplement exact-output oracles.
- [Reflexion](https://arxiv.org/abs/2303.11366): language agents can use execution/environment feedback to improve subsequent attempts.
- [Finding bugs with Claude and property-based testing](https://www.anthropic.com/research/property-based-testing): directly relevant existing AI testing work. A broad claim that agentic edge-case testing is novel would be indefensible.

Potential contribution to investigate: timestamped tutorial-source provenance + explicit human-approved oracle lineage + small reproducible failures + constrained local execution + measured learner transfer. This is a proposed combination and evaluation target, not an established novelty claim. Complete a reproducible related-work search before writing a contribution claim; log queries, dates, inclusion/exclusion and close comparisons.

## Technical evaluation

Freeze development versus held-out programs before tuning. Independent reviewers annotate valid input domains, correct behavior, extraction fidelity, fault presence and oracle validity; resolve disagreements with an adjudication log. Include correct programs, intentional input rejection, unsupported syntax and ambiguous tutorials. Stratify extraction and execution results: an extraction failure is not an execution success.

Compare boundary, seeded random, non-adaptive LLM, adaptive LLM, reference, metamorphic and selected combinations under matched execution limits. Charge shrink/replay calls to the same budget. Account for AI request/token/cost separately; absent token metadata is unavailable, not zero. Keep model/version/prompt/code/corpus hashes and all seeds. Include a no-shrink ablation and an oracle-unverified baseline. Fixed reference comparisons must use the same domain across strategies.

Primary technical outcome: independently validated fault detection at a frozen budget. Secondary: false positives on correct code, yield per execution, replay stability, shrink ratio, unsupported/resource-limit rates, latency and cost. Group observations by program; repeated seeds are not independent programs. Report paired program-level differences and uncertainty, including zero/negative improvements. Do not stop collecting when significance appears.

Current [technical results](COUNTEREXAMPLE_RESULTS.md) use 12 synthetic programs and show a ceiling on this easy corpus. They are a smoke benchmark, not evidence of strategy superiority, real tutorial accuracy or learning improvement. Add separately frozen harder test sets rather than retroactively tuning the original benchmark and presenting it as untouched held-out evidence.

## Learning pilot

Conditions: N ordinary notes; U notes plus unverified LLM edge cases; V notes plus approved-oracle reproduced examples. Each participant studies matched, different topic tasks under counterbalanced condition/topic/order assignments. Use a six-order Latin-square-like schedule for three conditions, counterbalance topics separately, and disclose remaining carryover. Target feasibility around 20–30 participants, with a prospective power/sensitivity justification; do not declare this number sufficient by assumption.

Study time: 600 seconds per condition. Match reading load, example count, interface and active task time as far as practical. Record actual durations and protocol deviations. Same pre-test and unseen post-test scoring rubric across conditions, independently blinded scoring and inter-rater agreement on a subset. Primary outcome: improvement in unseen-code reasoning score (post minus pre, normalized to [0,1]); define the rubric and freeze tasks first. Optional delayed transfer/retention is secondary.

Primary planned contrast: V versus U. N comparisons contextualize added examples. Use an appropriate repeated-measures omnibus analysis plus prespecified paired comparisons and correction for additional tests. Report paired rank-biserial effect sizes and participant-level uncertainty, not p-values alone. Small-sample findings are pilot evidence. Condition content may differ after verification; this design cannot isolate a pure verification-label effect. That would require a separately consented matched-content study.

Unverified examples may be wrong. Consent must disclose this, and participants receive corrected examples/debrief afterward. No participant identity, passwords, sign-in cookies or sensitive browsing history belongs in the research dataset. Participation is voluntary and withdrawal procedures must be defined. Obtain required institution/ethics approval before recruitment.

## Data template

Use a JSON array of real anonymized rows with fields: participant, condition (N/U/V), topic, order (1/2/3), pre, post (0–1), studySeconds. Do not fill it with fabricated participants. Analyze with `node research/analyze-counterexample-study.mjs path/to/real-data.json`. The script rejects incomplete/duplicate three-condition records. Exact/permutation methods and deterministic seeds are stated in its output. Human scoring and study conduct remain external inputs, not model-generated results.

## Privacy threat model and tests

Protected: excluded-source content, provider credentials, browser sign-in state, non-approved desktop folders/apps. Adversaries: hostile source text/code, malformed content messages, unintended module capture and accidental provider upload. Excluded threat: malware with the same OS account, browser compromise or malicious extension; local extension-ID pairing is not strong authentication against local processes.

Test each access preset at the backend as well as UI. Disabled web must reject page/event/history/editor/agent operations; disabled YouTube must reject transcript/frame/import/audio operations; disabled desktop must reject bridge operations and stop the independent companion after acknowledged policy synchronization. Cloud-off must block before chat/audio fetch. Existing history is retained until a separate deletion/retention action; disabling a module does not erase data.

Exercise prompt injection in source/code, unsupported imports/introspection, network attempts, filesystem attempts, invalid oracle approval, edited-code approval invalidation, timeout/resource limits, cancellation and recovery. Verify actual extension sandbox execution and count external requests. Test privacy changes during queued/in-flight operations. Already sent requests cannot be recalled; an unreachable independent helper cannot be truthfully reported stopped.

Chrome host grants remain broader than application scope toggles. Existing installations preserve previously authorized scopes until explicitly changed. Permissions in Chrome can be restricted separately. APIs must enforce application scopes; UI hiding alone is insufficient. Saved provider keys and local history are not an encrypted vault. Heuristic exclusion/redaction cannot guarantee recognition of every sensitive string.

## Publication gates

1. Independent audit of oracle and sandbox/permission boundaries.
2. Real held-out tutorial/code annotations and hard-case benchmark, including negative results.
3. Live configured-model comparison; local mocks are not AI-quality evidence.
4. Consented pilot with real blinded scoring and reproducible analysis.
5. Reproduction bundle with licenses, data consent and anonymization review.

No best-paper award, absolute security, universal video support or world-first claim is promised.
