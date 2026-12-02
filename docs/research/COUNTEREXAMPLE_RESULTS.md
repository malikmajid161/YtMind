# Counterexample Lab — technical benchmark
Corpus SHA-256: b127831b45478a30575c2d6d81085159bb27832ab44f1f1aefb7b69de61d4dac
Frozen synthetic pure-Python benchmark. Not real tutorial extraction or participant evidence.

12 programs (8 deliberately faulty, 4 controls), 3 seeds, 4 strategies; at most 24 executions per program/seed including shrinking/replay. Same initial input [1,2,3]. No LLM calls. Programs are curated toy cases; repeated seeds are not independent participants.

| Strategy | TP / faulty runs | False positives / correct runs | Precision | Recall | Executions | Mean ms/run |
| --- | --- | --- | --- | --- | --- | --- |
| boundary | 24/24 | 0/12 | 1.000 | 1.000 | 579 | 88.5 |
| random | 24/24 | 0/12 | 1.000 | 1.000 | 864 | 84.1 |
| adaptive | 24/24 | 0/12 | 1.000 | 1.000 | 864 | 87.8 |
| metamorphic | 24/24 | 0/12 | 1.000 | 1.000 | 864 | 84.2 |

## Interpretation
These data measure oracle-backed fault discovery on a narrow synthetic corpus. They do not establish novelty, general tutorial performance, statistical superiority or learning benefit. Boundary-only search may exhaust its candidate pool before the budget; the execution column exposes actual use. Strategy order was fixed, so timing may include warm-cache/order effects. Metamorphic sum relations are supplemented by reference comparisons and are not an isolated metamorphic-only ablation.

## Mutation smoke
- remove sorting: detected by reviewed suite.

## Outstanding evaluation
- Freeze and independently annotate real tutorial extraction cases; prevent source leakage.
- Evaluate AI-generated versus non-AI strategies with matched execution and model budgets.
- Add harder independently reviewed domains; report unsupported and incorrect oracles.
- Conduct the consented, counterbalanced three-condition learning pilot; no human results exist yet.