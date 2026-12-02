import { chromium, expect } from "@playwright/test";
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
const profile = await mkdtemp(path.join(os.tmpdir(), "ytmind-ce-ui-")),
  dist = path.resolve("dist");
const context = await chromium.launchPersistentContext(profile, {
  headless: true,
  executablePath:
    process.env.TEST_BROWSER_EXE ||
    "C:/Users/Admin/Documents/projects/Yt_Mind/app/artifacts/browsers/chromium-1248/chrome-win64/chrome.exe",
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  viewport: { width: 460, height: 950 },
});
const errors = [];
try {
  const sw =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  await sw.evaluate(() => {
    const actual = globalThis.fetch;
    globalThis.fetch = (input, options) => String(input).startsWith("http://127.0.0.1:4175")
      ? Promise.reject(new Error("Isolated fixture: real Windows helper is not contacted"))
      : actual(input, options);
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`chrome-extension://${new URL(sw.url()).host}/panel.html`);
  await expect(page.locator("#settings-dialog")).toBeVisible();
  await page.selectOption("#access-preset", "youtube");
  await page.uncheck("#access-cloud");
  await page.click("#save-access");
  await expect(page.locator("#access-status")).toContainText("applied");
  const p = await page.evaluate(
    async () =>
      (await chrome.runtime.sendMessage({ type: "PRIVACY_STATUS" })).data,
  );
  assert.deepEqual(p, {
    youtube: true,
    web: false,
    desktop: false,
    cloud: false,
  });
  const blocked = await page.evaluate(async () =>
    chrome.runtime.sendMessage({
      type: "PAGE_CAPTURE",
      url: "https://example.test/",
      title: "blocked",
      text: "must not be saved",
    }),
  );
  assert.match(blocked.error, /Web access is off/);
  await page.click("#settings-close");
  await page.click("#workspace-open");
  await page.click("#open-counterexample-lab-menu");
  await page.fill("#ce-code", "def solve(xs):\n    return xs\n");
  await page.selectOption("#ce-oracle", "sorted");
  await page.fill("#ce-budget", "16");
  await page.check("#ce-approve");
  await page.click('[data-ce="run"]');
  await expect(page.locator("#ce-status")).toContainText("Finished", {
    timeout: 60000,
  });
  await expect(page.locator("#ce-results")).toContainText("oracle-mismatch");
  const bundle = page.waitForEvent("download");
  await page.click('[data-ce="export"]');
  const exported = await bundle;
  assert.equal(
    exported.suggestedFilename(),
    "ytmind-counterexample-replay.json",
  );
  await page.setViewportSize({ width: 320, height: 800 });
  assert.equal(
    await page
      .locator("#counterexample-dialog")
      .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    true,
  );
  await mkdir("artifacts/counterexample", { recursive: true });
  await page.screenshot({ path: "artifacts/counterexample/lab-320.png" });
  await page.click('[data-ce="close"]');
  await expect(page.locator("#counterexample-dialog")).toHaveCount(0);
  await page.click("#settings-open");
  await expect(page.locator("#access-web")).not.toBeChecked();
  await expect(page.locator("#access-cloud")).not.toBeChecked();
  await page.click("#settings-close");
  // Real service persistence using an isolated profile; no tutorial/model calls.
  const stored = await page.evaluate(async () => {
    const session = await chrome.runtime.sendMessage({
      type: "SESSION",
      videoId: "abcdefghijk",
      title: "Isolated experiment fixture",
    });
    if (session.error) throw new Error(session.error);
    const report = {
      version: 1,
      id: crypto.randomUUID(),
      mode: "counterexample",
      createdAt: Date.now(),
      answer: "Execution report fixture",
      trace: [],
      experiment: {
        code: "def solve(xs):\n    return xs\n",
        functionName: "solve",
        oracle: "none",
        cases: [{ args: [[1]] }],
        provenance: { kind: "user", label: "Persistence fixture" },
      },
    };
    const save = await chrome.runtime.sendMessage({
      type: "CE_SAVE",
      videoId: "abcdefghijk",
      report,
    });
    if (save.error) throw new Error(save.error);
    return (
      await chrome.runtime.sendMessage({ type: "STATE" })
    ).data.sessions.find((s) => s.id === "abcdefghijk").outputs.length;
  });
  assert.equal(stored, 1);
  await page.reload();
  assert.equal(
    await page.evaluate(
      async () =>
        (
          await chrome.runtime.sendMessage({ type: "STATE" })
        ).data.sessions.find((s) => s.id === "abcdefghijk").outputs.length,
    ),
    1,
  );
  assert.deepEqual(errors, []);
  await writeFile(
    "artifacts/counterexample/ui-results.json",
    JSON.stringify(
      {
        passed: true,
        privacy: p,
        narrowLayout: 320,
        persistence: true,
        errors,
      },
      null,
      2,
    ),
  );
  console.log(
    "Counterexample UI passed: real Python search, oracle review, export, 320px layout, close, persisted access choices, blocked web capture and saved report reload. No AI calls.",
  );
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true });
}
