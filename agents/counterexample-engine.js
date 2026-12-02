import {
  validateExperiment,
  classifyExecution,
  fingerprint,
} from "./counterexample-contract.js";
export function seededRandom(seed) {
  let x = seed >>> 0;
  return () => {
    x += 0x6d2b79f5;
    let t = Math.imul(x ^ (x >>> 15), 1 | x);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function candidates(experiment, strategy = "boundary", proposed = []) {
  const e = validateExperiment(experiment),
    out = [...e.cases];
  if (e.oracle === "examples") return out; // Never invent expected values for new inputs.
  const initial = e.cases[0].args,
    first = initial[0];
  const add = (value) =>
    out.push({ args: [value, ...structuredClone(initial.slice(1))] });
  if (
    ["boundary", "adaptive", "differential", "metamorphic"].includes(strategy)
  ) {
    if (Array.isArray(first))
      for (const x of [
        [],
        [0],
        [1],
        [-1],
        [1, 1],
        [2, 1],
        [1, 2, 3],
        [3, 2, 1],
        [0, -1, 1],
        [9, 0, -9, 9],
        first.slice(0, 1),
        first.slice().reverse(),
      ])
        add(x);
    else if (typeof first === "string")
      for (const x of ["", "a", "aa", "é", "🙂", "hello world", "  "]) add(x);
    else if (typeof first === "number")
      for (const x of [0, 1, -1, 2, 100, -100, 0.5]) add(x);
  }
  if (
    ["random", "adaptive", "differential", "metamorphic"].includes(strategy)
  ) {
    const rng = seededRandom(e.seed);
    for (let i = 0; i < 100; i++) {
      if (Array.isArray(first))
        add(
          Array.from(
            { length: Math.floor(rng() * 15) },
            () => Math.floor(rng() * 21) - 10,
          ),
        );
      else if (typeof first === "number") add(Math.floor(rng() * 200) - 100);
      else if (typeof first === "string")
        add(
          Array.from(
            { length: Math.floor(rng() * 20) },
            () => "abc é🙂"[Math.floor(rng() * 6)],
          ).join(""),
        );
    }
  }
  if (["llm", "adaptive"].includes(strategy))
    out.splice(
      e.cases.length,
      0,
      ...proposed.slice(0, 20).filter((c) => {
        try {
          validateExperiment({ ...e, cases: [c] });
          return true;
        } catch {
          return false;
        }
      }),
    );
  const seen = new Set();
  return out.filter((c) => {
    const s = JSON.stringify(c);
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}
export function shrinkCandidates(testCase) {
  const first = testCase.args[0],
    tail = testCase.args.slice(1),
    values = [];
  if (Array.isArray(first) || typeof first === "string") {
    values.push(
      first.slice(0, 0),
      first.slice(0, Math.floor(first.length / 2)),
      first.slice(Math.floor(first.length / 2)),
    );
    for (let i = 0; i < Math.min(first.length, 12); i++)
      values.push(
        typeof first === "string"
          ? first.slice(0, i) + first.slice(i + 1)
          : first.filter((_, j) => i !== j),
      );
    if (
      Array.isArray(first) &&
      first.some((x) => typeof x === "number" && x !== 0)
    )
      values.push(first.map((x) => (typeof x === "number" ? Math.sign(x) : x)));
  } else if (typeof first === "number")
    values.push(0, Math.sign(first), Math.trunc(first / 2));
  return values
    .map((v) => ({ args: [v, ...tail] }))
    .filter((c) => JSON.stringify(c).length < JSON.stringify(testCase).length);
}
export async function runSearch(
  raw,
  {
    runner,
    approved = false,
    strategy = "adaptive",
    proposed = [],
    signal,
    onProgress = () => {},
    minimize = true,
    refine,
  } = {},
) {
  const e = validateExperiment(raw),
    started = performance.now(),
    trace = [],
    discoveries = [];
  const queue = candidates(e, strategy, proposed),
    seen = new Set();
  const checkStop = () => {
    if (signal?.aborted) throw new Error("cancelled");
  };
  async function execute(testCase, phase) {
    checkStop();
    if (trace.length >= e.budget) return null;
    const start = performance.now();
    const result = await runner.run({
      code: e.code,
      functionName: e.functionName,
      oracle: approved ? e.oracle : "none",
      case: testCase,
    });
    checkStop();
    const entry = {
      index: trace.length + 1,
      phase,
      case: testCase,
      result,
      label: classifyExecution(result, approved, e.oracle),
      ms: performance.now() - start,
    };
    trace.push(entry);
    onProgress({ executions: trace.length, budget: e.budget, entry });
    return entry;
  }
  for (let i = 0; i < queue.length && trace.length < e.budget; i++) {
    const c = queue[i],
      key = JSON.stringify(c);
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = await execute(c, "search");
    if (entry.result.status === "unsupported") break;
    const mismatch =
      approved &&
      entry.result.status === "ok" &&
      entry.result.oracleApplicable &&
      !entry.result.matches;
    if (mismatch || ["exception", "timeout"].includes(entry.result.status)) {
      let minimal = c;
      // Preserve the exception identity or the same approved oracle disagreement.
      const retains = (r) =>
        mismatch
          ? r.status === "ok" && r.oracleApplicable && !r.matches
          : r.status === entry.result.status &&
            (r.status !== "exception" ||
              r.exception === entry.result.exception);
      if (
        minimize &&
        e.oracle !== "examples" &&
        discoveries.length === 0 &&
        trace.length < e.budget - 2
      ) {
        for (
          let attempt = 0;
          attempt < 12 && trace.length < e.budget - 2;
          attempt++
        ) {
          let smaller = false;
          for (const candidate of shrinkCandidates(minimal)) {
            if (trace.length >= e.budget - 2) break;
            const shrunk = await execute(candidate, "minimize");
            if (retains(shrunk.result)) {
              minimal = candidate;
              smaller = true;
              break;
            }
          }
          if (!smaller) break;
        }
      }
      const replay = await execute(minimal, "replay");
      discoveries.push({
        original: c,
        minimal,
        kind: mismatch ? "oracle-mismatch" : entry.result.status,
        exception: entry.result.exception || null,
        reproduced: replay ? retains(replay.result) : false,
        replayIndex: replay?.index || null,
      });
      if (strategy === "adaptive" && Array.isArray(minimal.args[0])) {
        const x = minimal.args[0];
        queue.splice(
          i + 1,
          0,
          { args: [[...x, 0], ...minimal.args.slice(1)] },
          { args: [x.slice().reverse(), ...minimal.args.slice(1)] },
        );
      }
    }
    if (
      strategy === "metamorphic" &&
      approved &&
      e.oracle === "sum" &&
      entry.result.status === "ok" &&
      Array.isArray(c.args[0]) &&
      c.args[0].every((x) => typeof x === "number") &&
      c.args[0].length <= 100 &&
      trace.length < e.budget
    ) {
      const related = await execute(
        { args: [[...c.args[0], ...c.args[0]], ...c.args.slice(1)] },
        "metamorphic-double",
      );
      if (related.result.status === "ok")
        related.relation = {
          name: "sum(x+x) = 2 * sum(x)",
          holds: related.result.actual === 2 * entry.result.actual,
          approval: "Derived from the reviewed sum contract",
        };
    }
    if (
      strategy === "adaptive" &&
      refine &&
      e.oracle !== "examples" &&
      (i + 1) % 6 === 0 &&
      trace.length < e.budget
    ) {
      const extra = await refine(trace.slice(-8));
      checkStop();
      const retained = extra.slice(0, 12).filter((c) => {
        try {
          validateExperiment({ ...e, cases: [c] });
          return true;
        } catch {
          return false;
        }
      });
      queue.splice(i + 1, 0, ...retained);
    }
  }
  const report = {
    version: 1,
    id: crypto.randomUUID(),
    createdAt: Date.now(),
    mode: "counterexample",
    experiment: e,
    codeHash: await fingerprint(e.code),
    contractHash: await fingerprint(e),
    runtime: runner.runtime || "unknown",
    strategy,
    approved,
    trace,
    discoveries,
    elapsedMs: performance.now() - started,
    executions: trace.length,
    scope:
      "Bounded executions of the supplied function only; not a proof of correctness.",
    limitations: [
      "Restricted pure-Python subset; unsupported code is not analyzed.",
      "Timeout is a budget outcome, not proof of an algorithmic bug.",
      "No hard per-worker memory quota.",
    ],
  };
  report.answer = reportMarkdown(report);
  return report;
}
export function reportMarkdown(r) {
  const lines = [
    "## Counterexample Lab",
    `Strategy: ${r.strategy}. Executions: ${r.executions}/${r.experiment.budget}. Runtime: Pyodide ${r.runtime}.`,
    r.scope,
    `Source: ${r.experiment.provenance.label}`,
    `Oracle: ${r.experiment.oracle} · ${r.approved ? "reviewed for this code revision" : "not approved; observation only"}`,
    "",
    `### Findings (${r.discoveries.length})`,
  ];
  if (r.experiment.provenance.videoId)
    lines.splice(
      5,
      0,
      `[Open captured source moment](https://www.youtube.com/watch?v=${r.experiment.provenance.videoId}&t=${Math.floor(r.experiment.provenance.startTime || 0)})`,
    );
  if (!r.discoveries.length)
    lines.push(
      "No failure was found within this budget. This does not establish correctness.",
    );
  for (const d of r.discoveries)
    lines.push(
      `- ${d.kind}${d.exception ? ` (${d.exception})` : ""}: input ${JSON.stringify(d.minimal.args)}. Replay: ${d.reproduced ? "reproduced" : "not established"}.`,
    );
  lines.push(
    "",
    "### Execution trail",
    "| # | Phase | Input arguments | Outcome |",
    "| --- | --- | --- | --- |",
  );
  for (const t of r.trace)
    lines.push(
      `| ${t.index} | ${t.phase} | ${JSON.stringify(t.case.args).replace(/\|/g, "\\|").replace(/\n/g, " ")} | ${t.label} |`,
    );
  lines.push(
    "",
    "### Limits",
    ...r.limitations.map((x) => "- " + x),
    "",
    "### Source code",
    "```python",
    r.experiment.code,
    "```",
    "",
    "Code SHA-256: " + r.codeHash,
  );
  return lines.join("\n");
}
