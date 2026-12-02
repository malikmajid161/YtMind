import { chromium } from "@playwright/test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const profile = await mkdtemp(path.join(os.tmpdir(), "ytmind-ce-"));
const extension = path.resolve("dist");
const context = await chromium.launchPersistentContext(profile, {
  executablePath:
    process.env.TEST_BROWSER_EXE ||
    "C:/Users/Admin/Documents/projects/Yt_Mind/app/artifacts/browsers/chromium-1248/chrome-win64/chrome.exe",
  headless: true,
  args: [
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
  ],
});
const logs = [],
  external = [];
try {
  const sw =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const origin = `chrome-extension://${new URL(sw.url()).host}`;
  const page = await context.newPage();
  page.on("console", (m) => logs.push(m.type() + ": " + m.text()));
  page.on("pageerror", (e) => logs.push(String(e)));
  context.on("request", (r) => {
    if (/^https?:/.test(r.url())) external.push(r.url());
  });
  await page.goto(origin + "/panel.html");
  const result = await page.evaluate(async () => {
    const { CounterexampleRunner } = await import("./counterexample-runner.js");
    const runner = new CounterexampleRunner({ timeout: 500 });
    const start = performance.now();
    try {
      const boot = await runner.boot();
      const coldMs = performance.now() - start;
      const request = {
        code: "def solve(xs):\n    return sorted(xs)\n",
        functionName: "solve",
        oracle: "sorted",
        case: { args: [[3, 1, 2]] },
      };
      const good = await runner.run(request);
      const bad = await runner.run({
        ...request,
        code: "def solve(xs):\n    return xs\n",
      });
      const exception = await runner.run({
        ...request,
        code: "def solve(xs):\n    return xs[99]\n",
      });
      const attacks = [];
      for (const code of [
        "import js\ndef solve(xs):\n    return 1",
        "def solve(xs):\n    return open('secret')",
        "def solve(xs):\n    return xs.__class__",
        "def solve(xs):\n    return eval('1')",
        "def solve(xs):\n    return fetch('http://127.0.0.1:4175')",
        "def solve(xs):\n    return globals()",
        "def solve(xs):\n    return __import__('js')",
      ])
        attacks.push(await runner.run({ ...request, code }));
      const resourceLimit = await runner.run({
        ...request,
        code: "def solve(xs):\n    while True:\n        pass\n",
      });
      const growthLimit = await runner.run({ ...request, code: "def solve(xs):\n    while True:\n        xs.extend(xs)\n" });
      runner.timeout = 1;
      const timeout = await runner.run({
        ...request,
        code: "def solve(xs):\n    return sum(i*j for i in range(10000) for j in range(10000))\n",
      });
      runner.timeout = 500;
      await runner.boot();
      const afterTimeout = await runner.run(request);
      const pending = runner
        .run({
          ...request,
          code: "def solve(xs):\n    return sum(i*j for i in range(10000) for j in range(10000))\n",
        })
        .catch((e) => e.message);
      setTimeout(() => runner.stop(), 0);
      const cancelled = await pending;
      return {
        boot,
        coldMs,
        good,
        bad,
        exception,
        attacks,
        resourceLimit,
        growthLimit,
        timeout,
        afterTimeout,
        cancelled,
      };
    } finally {
      runner.stop();
    }
  });
  assert.equal(result.boot.capabilities.extension, false);
  assert.equal(result.good.matches, true);
  assert.equal(result.bad.matches, false);
  assert.equal(result.exception.status, "exception");
  assert.ok(result.attacks.every((x) => x.status === "unsupported"));
  assert.equal(result.timeout.status, "timeout");
  assert.equal(result.resourceLimit.status, "resource-limit");
  assert.equal(result.growthLimit.status, "resource-limit");
  assert.equal(result.afterTimeout.matches, true);
  assert.equal(result.cancelled, "cancelled");
  assert.deepEqual(external, []);
  await mkdir("artifacts/counterexample", { recursive: true });
  await writeFile(
    "artifacts/counterexample/runner-results.json",
    JSON.stringify({ result, external, logs }, null, 2),
  );
  console.log(
    JSON.stringify({
      status: "passed",
      runtime: result.boot.runtime,
      coldMs: result.coldMs,
      attacks: result.attacks.length,
      timeout: result.timeout.status,
      cancelled: result.cancelled,
      externalRequests: external.length,
    }),
  );
} catch (e) {
  console.error(logs.join("\n"));
  throw e;
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
