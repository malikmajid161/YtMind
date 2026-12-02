import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile, access } from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const executablePath =
  process.env.TEST_BROWSER_EXE ||
  "C:/Users/Admin/AppData/Local/ms-playwright/chromium-1243/chrome-win64/chrome.exe";
await access(executablePath);
const directory = path.resolve("artifacts/chrome-automation-" + Date.now());
await mkdir(directory, { recursive: true });
const dist = path.resolve("dist");
const context = await chromium.launchPersistentContext(
  path.join(directory, "profile"),
  {
    executablePath,
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    viewport: { width: 1100, height: 900 },
  },
);
const results = [];
try {
  await context.route("https://automation.example.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><title>Automation fixture</title><main style="min-height:3000px"><h1>Verified browser evidence</h1><p>YTMind reads this public fixture locally.</p><span hidden>HIDDEN_SECRET</span></main>',
    }),
  );
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker", { timeout: 20000 }));
  const id = new URL(worker.url()).host;
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await panel.evaluate(() =>
    document.querySelector("#settings-dialog")?.close(),
  );
  const request = (m) =>
    panel.evaluate(async (m) => {
      const result = await chrome.runtime.sendMessage({
        type: "CHROME_AUTOMATION",
        ...m,
      });
      if (result.error) throw Error(result.error);
      return result.data;
    }, m);
  const prepare = async (action, args = {}) =>
    request({
      operation: "create",
      action,
      url: "https://automation.example.test/",
      requestKey: crypto.randomUUID(),
      ...args,
    });
  const run = async (job) => {
    await request({
      operation: "run",
      jobId: job.id,
      planHash: job.planHash,
      confirmed: true,
    });
    let done;
    await expect
      .poll(async () => {
        done = await request({ operation: "status", jobId: job.id });
        return done.status;
      })
      .not.toBe("running");
    return done;
  };
  const opened = await run(await prepare("open"));
  assert.equal(opened.status, "succeeded");
  const tabId = opened.result.tabId;
  const tab = context
    .pages()
    .find((p) => p.url() === "https://automation.example.test/");
  assert.ok(tab);
  await tab.waitForLoadState();
  results.push({ task: "open", status: "passed" });
  const read = await run(await prepare("read", { tabId }));
  assert.equal(read.status, "succeeded");
  assert.match(read.result.text, /Verified browser evidence/);
  assert.doesNotMatch(read.result.text, /HIDDEN_SECRET/);
  results.push({
    task: "read",
    status: "passed",
    coverage: read.result.coverage,
  });
  const scrolled = await run(await prepare("scroll-bottom", { tabId }));
  assert.equal(scrolled.status, "succeeded");
  assert.ok(scrolled.result.position > 1000);
  results.push({ task: "scroll-bottom", status: "passed" });
  const denied = await panel.evaluate(async (tabId) => {
    const [value] = await chrome.scripting.executeScript({
      target: { tabId },
      func: async () =>
        chrome.runtime.sendMessage({
          type: "CHROME_AUTOMATION",
          operation: "history",
        }),
    });
    return value.result;
  }, tabId);
  assert.match(denied.error, /Unsupported content request/);
  results.push({ task: "content-script-denied", status: "passed" });
  await panel.locator("#workspace-open").click();
  await panel.locator("#chrome-automation-open").click();
  await expect(panel.locator("#chrome-automation-dialog")).toBeVisible();
  await panel.locator("#chrome-task-tabs").click();
  await expect(panel.locator("#chrome-task-tab")).toContainText(
    "Automation fixture",
  );
  await panel.screenshot({ path: path.join(directory, "chrome-tasks.png") });
  results.push({ task: "real-extension-ui", status: "passed" });
  console.log(JSON.stringify({ directory, results }, null, 2));
  await writeFile(
    path.join(directory, "results.json"),
    JSON.stringify(results, null, 2),
  );
} finally {
  await context.close();
}
