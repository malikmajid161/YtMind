import test from "node:test";
import assert from "node:assert/strict";
import {
  validateExperiment,
  boundedJSON,
  createApprovalGate,
  classifyExecution,
} from "../agents/counterexample-contract.js";
import {
  candidates,
  shrinkCandidates,
  runSearch,
} from "../agents/counterexample-engine.js";
import { validateProposals } from "../agents/counterexample-ai.js";
const example = () => ({
  code: "def solve(xs):\n    return xs\n",
  functionName: "solve",
  oracle: "sorted",
  cases: [{ args: [[3, 2, 1]] }],
  seed: 42,
  budget: 12,
  provenance: { kind: "user", label: "Test fixture" },
});
test("counterexample contract rejects malformed, oversized, sensitive and source-forged inputs", () => {
  assert.equal(validateExperiment(example()).version, 1);
  for (const change of [
    { code: "" },
    { functionName: "__import__" },
    { cases: [] },
    { oracle: "eval" },
    {
      provenance: {
        kind: "source",
        label: "fake",
        sourceId: "1",
        exactCode: "different",
      },
    },
    { oracle: "examples", cases: [{ args: [1] }] },
  ])
    assert.throws(() => validateExperiment({ ...example(), ...change }));
  for (const v of [
    { password: "x" },
    { cookie: "x" },
    [Infinity],
    { a: () => 1 },
    "x".repeat(2001),
    Array(201).fill(0),
  ])
    assert.throws(() => boundedJSON(v));
});
test("approval binds to the full code and contract revision, not a model approval flag", async () => {
  const gate = createApprovalGate(),
    e = example();
  assert.equal(await gate.accepts({ ...e, approved: true }), false);
  await gate.approve(e);
  assert.equal(await gate.accepts(e), true);
  for (const update of [
    { code: e.code + "\n" },
    { oracle: "identity" },
    { cases: [{ args: [[]] }] },
    { seed: 43 },
  ])
    assert.equal(await gate.accepts({ ...e, ...update }), false);
  gate.clear();
  assert.equal(await gate.accepts(e), false);
});
test("execution observations never become unapproved correctness claims", () => {
  assert.equal(
    classifyExecution({ status: "exception" }, true, "sorted"),
    "Observed exception",
  );
  assert.equal(
    classifyExecution({ status: "timeout" }, true, "sorted"),
    "timeout",
  );
  assert.match(
    classifyExecution(
      { status: "ok", oracleApplicable: true, matches: false },
      false,
      "sorted",
    ),
    /no applicable/,
  );
  assert.equal(
    classifyExecution(
      { status: "ok", oracleApplicable: true, matches: false },
      true,
      "sorted",
    ),
    "Reproduced oracle mismatch",
  );
});
test("seeded generators replay exactly; example oracles never invent expected outputs", () => {
  assert.deepEqual(
    candidates(example(), "random"),
    candidates(example(), "random"),
  );
  assert.notDeepEqual(
    candidates(example(), "random"),
    candidates({ ...example(), seed: 7 }, "random"),
  );
  const e = {
    ...example(),
    oracle: "examples",
    cases: [{ args: [[1]], expected: [1] }],
  };
  assert.deepEqual(candidates(e, "adaptive"), e.cases);
  assert.ok(
    shrinkCandidates({ args: [[4, 2, 1]] }).every(
      (x) =>
        JSON.stringify(x).length < JSON.stringify({ args: [[4, 2, 1]] }).length,
    ),
  );
});
test("search accounts for minimization/replay within the same execution budget", async () => {
  let count = 0;
  const runner = {
    runtime: "fixture-only",
    async run({ case: c }) {
      count++;
      return {
        status: "ok",
        actual: c.args[0],
        expected: [...c.args[0]].sort((a, b) => a - b),
        oracleApplicable: true,
        matches:
          JSON.stringify(c.args[0]) ===
          JSON.stringify([...c.args[0]].sort((a, b) => a - b)),
      };
    },
  };
  const r = await runSearch(example(), { runner, approved: true });
  assert.equal(r.executions, count);
  assert.ok(count <= 12);
  assert.ok(r.discoveries.some((d) => d.reproduced));
  assert.ok(r.trace.some((t) => t.phase === "replay"));
});
test("AI proposals cannot grant approval or carry executable or secret-bearing inputs", () => {
  const p = validateProposals({
    claim: "Sorts",
    cases: [{ args: [[1, 0]] }],
    approved: true,
  });
  assert.equal(p.status, "unverified");
  assert.equal(p.approved, undefined);
  assert.throws(() =>
    validateProposals({ claim: "x", cases: [{ args: [{ token: "x" }] }] }),
  );
});
