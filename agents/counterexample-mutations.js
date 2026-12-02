import {
  validateExperiment,
  fingerprint,
  classifyExecution,
} from "./counterexample-contract.js";
import { reportMarkdown } from "./counterexample-engine.js";
export function generateMutants(code) {
  const rules = [
    [/\bsorted\(/, "list(", "remove sorting"],
    [/\bsum\(/, "len(", "replace sum by length"],
    [/\[::\s*-1\]/, "[:]", "remove reversal"],
    [/\breturn\s+xs\b/, "return xs[1:]", "drop first element"],
    [/>=/, "<", "invert comparison"],
    [/<=/, ">", "invert comparison"],
    [/\s>\s/, " < ", "invert greater-than"],
    [/\s<\s/, " > ", "invert less-than"],
    [/\s\+\s/, " - ", "replace addition"],
    [/\[0\]/, "[-1]", "change index"],
  ];
  return rules
    .filter(([pattern]) => pattern.test(code))
    .map(([pattern, replacement, label], i) => ({
      id: `mutant-${i + 1}`,
      label,
      code: code.replace(pattern, replacement),
    }));
}
export async function runMutationAudit(
  raw,
  { runner, approved, signal, onProgress = () => {} },
) {
  const e = validateExperiment(raw);
  if (!approved || e.oracle === "none")
    throw new Error("Mutation testing needs a reviewed oracle.");
  const start = performance.now(),
    trace = [],
    mutants = generateMutants(e.code),
    findings = [];
  const cases = e.cases.slice(0, 12);
  async function run(code, c, variant) {
    if (signal?.aborted) throw new Error("cancelled");
    if (trace.length >= e.budget) return null;
    const t = performance.now();
    const result = await runner.run({
      code,
      functionName: e.functionName,
      oracle: e.oracle,
      case: c,
    });
    if (signal?.aborted) throw new Error("cancelled");
    trace.push({
      index: trace.length + 1,
      phase: variant,
      case: c,
      result,
      label: classifyExecution(result, true, e.oracle),
      ms: performance.now() - t,
    });
    onProgress({ executions: trace.length, budget: e.budget });
    return result;
  }
  let originalPasses = true;
  for (const c of cases) {
    const r = await run(e.code, c, "original-control");
    if (!r || r.status !== "ok" || !r.oracleApplicable || !r.matches)
      originalPasses = false;
  }
  if (originalPasses)
    for (const mutant of mutants) {
      let killed = false,
        unsupported = false,
        tested = 0;
      for (const c of cases) {
        const r = await run(mutant.code, c, mutant.id);
        if (!r) break;
        tested++;
        if (r.status === "unsupported") {
          unsupported = true;
          break;
        }
        if (
          (r.status === "ok" && r.oracleApplicable && !r.matches) ||
          r.status === "exception"
        ) {
          killed = true;
          break;
        }
      }
      findings.push({
        ...mutant,
        killed,
        unsupported,
        tested,
        status: unsupported
          ? "invalid/unsupported"
          : !tested
            ? "not tested"
            : killed
              ? "detected by reviewed suite"
              : "survived; equivalence unknown",
      });
    }
  const report = {
    version: 1,
    id: crypto.randomUUID(),
    mode: "counterexample",
    createdAt: Date.now(),
    experiment: e,
    codeHash: await fingerprint(e.code),
    contractHash: await fingerprint(e),
    runtime: runner.runtime || "unknown",
    strategy: "mutation",
    approved: true,
    trace,
    discoveries: [],
    elapsedMs: performance.now() - start,
    executions: trace.length,
    originalPasses,
    mutants: findings,
    scope:
      "Test-suite sensitivity to candidate textual mutations; not an estimate of real-world correctness.",
    limitations: [
      "Textual mutants may be invalid or equivalent; surviving mutants need human adjudication.",
      "The original must pass the reviewed cases before a kill score is meaningful.",
      "Timeouts/resource limits are inconclusive, not mutant kills.",
    ],
  };
  report.answer =
    reportMarkdown(report) +
    "\n\n### Mutation audit\nOriginal control: " +
    (originalPasses
      ? "passed reviewed cases"
      : "did not pass; mutants not scored") +
    "\n" +
    findings
      .map((m) => `- ${m.label}: ${m.status} (${m.tested} executions)`)
      .join("\n");
  return report;
}
