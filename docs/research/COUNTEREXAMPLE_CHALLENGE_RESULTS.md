# Counterexample Lab — technical benchmark
Corpus SHA-256: 35eed743eebfb2815ddca98e1180e2cb565fb55f1ad3165cd160297ab6ac796e
Post-smoke diagnostic challenge probes, frozen before this execution. Constructed after inspecting the easy benchmark; not an independently held-out dataset. Designed to expose generator blind spots, not support a superiority claim.

8 programs (6 deliberately faulty, 2 controls), 3 seeds, 4 strategies; at most 24 executions per program/seed including shrinking/replay. Same initial input [1,2,3]. No LLM calls. Programs are curated toy cases; repeated seeds are not independent participants.

| Strategy | TP / faulty runs | False positives / correct runs | Precision | Recall | Executions | Mean ms/run |
| --- | --- | --- | --- | --- | --- | --- |
| boundary | 0/18 | 0/6 | undefined | 0.000 | 240 | 35.2 |
| random | 9/18 | 0/6 | 1.000 | 0.500 | 576 | 89.5 |
| adaptive | 9/18 | 0/6 | 1.000 | 0.500 | 576 | 80.6 |
| metamorphic | 8/18 | 0/6 | 1.000 | 0.444 | 576 | 90.7 |

## Interpretation
These data measure oracle-backed fault discovery on a narrow synthetic corpus. They do not establish novelty, general tutorial performance, statistical superiority or learning benefit. Boundary-only search may exhaust its candidate pool before the budget; the execution column exposes actual use. Strategy order was fixed, so timing may include warm-cache/order effects. Metamorphic sum relations are supplemented by reference comparisons and are not an isolated metamorphic-only ablation.

## Mutation smoke
- remove sorting: detected by reviewed suite.

## Outstanding evaluation
- Freeze and independently annotate real tutorial extraction cases; prevent source leakage.
- Evaluate AI-generated versus non-AI strategies with matched execution and model budgets.
- Add harder independently reviewed domains; report unsupported and incorrect oracles.
- Conduct the consented, counterbalanced three-condition learning pilot; no human results exist yet.