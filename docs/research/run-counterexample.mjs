import { chromium } from "@playwright/test";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
const challenge = process.argv.includes("--challenge");
const corpusText = await readFile(
    challenge ? "docs/research/counterexample-challenge.json" : "docs/research/counterexample-corpus.json",
    "utf8",
  ),
  corpus = JSON.parse(corpusText);
const profile = await mkdtemp(path.join(os.tmpdir(), "ytmind-ce-eval-")),
  dist = path.resolve("dist");
const browser = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath:
    process.env.TEST_BROWSER_EXE ||
    "C:/Users/Admin/Documents/projects/Yt_Mind/app/artifacts/browsers/chromium-1248/chrome-win64/chrome.exe",
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
try {
  const sw =
    browser.serviceWorkers()[0] ||
    (await browser.waitForEvent("serviceworker"));
  const page = await browser.newPage();
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
  const results = await page.evaluate(async (corpus) => {
    const { CounterexampleRunner } = await import("./counterexample-runner.js");
    const { runSearch } = await import("./counterexample-engine.js");
    const { runMutationAudit } = await import("./counterexample-mutations.js");
    const runner = new CounterexampleRunner();
    const runs = [];
    try {
      await runner.boot();
      for (const strategy of ["boundary", "random", "adaptive", "metamorphic"])
        for (const program of corpus.programs)
          for (const seed of corpus.seeds) {
            const report = await runSearch(
              {
                code: program.code,
                functionName: "solve",
                oracle: program.oracle,
                cases: [{ args: [[1, 2, 3]] }],
                budget: corpus.budget,
                seed,
                provenance: {
                  kind: "user",
                  label: `Frozen synthetic benchmark: ${program.id}`,
                },
              },
              { runner, approved: true, strategy },
            );
            runs.push({
              program: program.id,
              faulty: program.faulty,
              strategy,
              seed,
              detected: report.discoveries.some(
                (d) => d.kind === "oracle-mismatch" && d.reproduced,
              ),
              executions: report.executions,
              elapsedMs: report.elapsedMs,
              unsupported: report.trace.filter(
                (t) => t.result.status === "unsupported",
              ).length,
              timeouts: report.trace.filter((t) =>
                ["timeout", "resource-limit"].includes(t.result.status),
              ).length,
              report,
            });
          }
      const mutation = await runMutationAudit(
        {
          code: "def solve(xs):\n    return sorted(xs)\n",
          functionName: "solve",
          oracle: "sorted",
          cases: [
            { args: [[3, 1, 2]] },
            { args: [[]] },
            { args: [[1, 1, -1]] },
          ],
          budget: 24,
          seed: 42,
          provenance: { kind: "user", label: "Mutation smoke control" },
        },
        { runner, approved: true },
      );
      return { runs, mutation };
    } finally {
      runner.stop();
    }
  }, corpus);
  const summary = Object.fromEntries(
    ["boundary", "random", "adaptive", "metamorphic"].map((strategy) => {
      const rows = results.runs.filter((r) => r.strategy === strategy),
        tp = rows.filter((r) => r.faulty && r.detected).length,
        fp = rows.filter((r) => !r.faulty && r.detected).length,
        positives = rows.filter((r) => r.faulty).length,
        negative = rows.length - positives;
      return [
        strategy,
        {
          runs: rows.length,
          tp,
          fp,
          fn: positives - tp,
          tn: negative - fp,
          precision: tp + fp ? tp / (tp + fp) : null,
          recall: tp / positives,
          executions: rows.reduce((n, r) => n + r.executions, 0),
          meanMs: rows.reduce((n, r) => n + r.elapsedMs, 0) / rows.length,
        },
      ];
    }),
  );
  const result = {
    createdAt: new Date().toISOString(),
    corpusHash: createHash("sha256").update(corpusText).digest("hex"),
    scope: corpus.scope,
    summary,
    ...results,
  };
  await mkdir("docs/research/results", { recursive: true });
  await writeFile(
    challenge ? "docs/research/results/counterexample-challenge.json" : "docs/research/results/counterexample-benchmark.json",
    JSON.stringify(result, null, 2),
  );
  const lines = [
    "# Counterexample Lab — technical benchmark",
    `Corpus SHA-256: ${result.corpusHash}`,
    corpus.scope,
    "",
    `${corpus.programs.length} programs (${corpus.programs.filter(p=>p.faulty).length} deliberately faulty, ${corpus.programs.filter(p=>!p.faulty).length} controls), ${corpus.seeds.length} seeds, 4 strategies; at most ${corpus.budget} executions per program/seed including shrinking/replay. Same initial input [1,2,3]. No LLM calls. Programs are curated toy cases; repeated seeds are not independent participants.`,
    "",
    "| Strategy | TP / faulty runs | False positives / correct runs | Precision | Recall | Executions | Mean ms/run |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const [k, s] of Object.entries(summary))
    lines.push(
      `| ${k} | ${s.tp}/${s.tp + s.fn} | ${s.fp}/${s.fp + s.tn} | ${s.precision === null ? "undefined" : s.precision.toFixed(3)} | ${s.recall.toFixed(3)} | ${s.executions} | ${s.meanMs.toFixed(1)} |`,
    );
  lines.push(
    "",
    "## Interpretation",
    "These data measure oracle-backed fault discovery on a narrow synthetic corpus. They do not establish novelty, general tutorial performance, statistical superiority or learning benefit. Boundary-only search may exhaust its candidate pool before the budget; the execution column exposes actual use. Strategy order was fixed, so timing may include warm-cache/order effects. Metamorphic sum relations are supplemented by reference comparisons and are not an isolated metamorphic-only ablation.",
    "",
    "## Mutation smoke",
    ...results.mutation.mutants.map((m) => `- ${m.label}: ${m.status}.`),
    "",
    "## Outstanding evaluation",
    "- Freeze and independently annotate real tutorial extraction cases; prevent source leakage.",
    "- Evaluate AI-generated versus non-AI strategies with matched execution and model budgets.",
    "- Add harder independently reviewed domains; report unsupported and incorrect oracles.",
    "- Conduct the consented, counterbalanced three-condition learning pilot; no human results exist yet.",
  );
  await writeFile(challenge ? "docs/research/COUNTEREXAMPLE_CHALLENGE_RESULTS.md" : "docs/research/COUNTEREXAMPLE_RESULTS.md", lines.join("\n"));
  console.log(
    JSON.stringify(
      {
        status: "completed",
        runs: results.runs.length,
        summary,
        mutation: results.mutation.mutants.map((m) => ({
          label: m.label,
          status: m.status,
        })),
      },
      null,
      2,
    ),
  );
} finally {
  await browser.close();
  await rm(profile, { recursive: true, force: true });
}
