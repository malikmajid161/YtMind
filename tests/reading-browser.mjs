import { chromium, expect } from "@playwright/test";
import path from "node:path";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
const dist = path.resolve("dist");
const localBrowser = path.resolve(
  "artifacts/browsers/chromium-1248/chrome-win64/chrome.exe",
);
const context = await chromium.launchPersistentContext(
  path.resolve(`artifacts/reading-profile-${Date.now()}`),
  {
    executablePath:
      process.env.TEST_BROWSER_EXE ||
      (existsSync(localBrowser) ? localBrowser : chromium.executablePath()),
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  },
);
try {
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  const id = new URL(worker.url()).host;
  await worker.evaluate(async () => { await chrome.storage.local.set({ settings: { privacy: { youtube: true, web: true, desktop: false, cloud: false } } }); });
  await context.route("https://reading.example.test/**", async (route) => {
    const sensitive = route.request().url().includes("private-form");
    await route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><head><title>Reading fixture</title></head><body><nav>Navigation marker</nav><article><h1>Learning from evidence</h1><p>${"Compare sources and check the explanation against the original material. ".repeat(8)}</p><form><input value="FORM_SECRET"><textarea>TEXTAREA_SECRET</textarea>${sensitive ? '<input type="password" value="PASSWORD_SECRET">' : ""}</form><div contenteditable="true">EDITOR_SECRET</div><p hidden>HIDDEN_SECRET</p></article></body></html>`,
    });
  });
  const article = await context.newPage();
  await article.goto("https://reading.example.test/article?token=private");
  await article.bringToFront();
  await expect(
    article
      .locator("#ytmind-page-launcher")
      .getByRole("button", { name: "YTMind", exact: true }),
  ).toBeVisible();
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/panel.html`);
  const state = () =>
    panel.evaluate(async () => {
      const reply = await chrome.runtime.sendMessage({ type: "STATE" });
      if (reply.error) throw Error(reply.error);
      return reply.data;
    });
  await article.bringToFront();
  await expect
    .poll(async () => (await state()).pages.length, { timeout: 15000 })
    .toBe(1);
  let pages = (await state()).pages;
  assert.equal(pages[0].url, "https://reading.example.test/article");
  assert.match(pages[0].text, /Compare sources/);
  assert.doesNotMatch(pages[0].text, /SECRET|Navigation marker/);
  await context.route("https://quiz.example.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<form><p>Solve 2x + 3 = 11.</p><img alt="Equation diagram" src="quiz.png"><label><input type="radio" value="INTERNAL_ID"><span aria-hidden="true">E.</span>x = 4</label><textarea>PRIVATE_DRAFT</textarea><p hidden>HIDDEN_ANSWER</p></form>',
    }),
  );
  await article.evaluate(() => {
    const frame = document.createElement("iframe");
    frame.src = "https://quiz.example.test/question";
    document.body.prepend(frame);
  });
  await expect(article.frameLocator("iframe").getByText("Solve 2x + 3 = 11.")).toBeVisible();
  const quizTabId = await worker.evaluate(async () =>
    (await chrome.tabs.query({ url: "https://reading.example.test/*" }))[0].id,
  );
  const quizCapture = await panel.evaluate(async (tabId) => {
    const reply = await chrome.runtime.sendMessage({ type: "REFRESH_PAGE", tabId, forQuestion: true });
    if (reply.error) throw new Error(reply.error);
    return reply.data;
  }, quizTabId);
  assert.match(quizCapture.text, /Solve 2x \+ 3 = 11/);
  assert.match(quizCapture.text, /E\.\s+x = 4/);
  assert.match(quizCapture.text, /Equation diagram/);
  assert.doesNotMatch(quizCapture.text, /PRIVATE_DRAFT|HIDDEN_ANSWER|INTERNAL_ID|SECRET/);
  await article.locator("iframe").evaluate((frame) => frame.remove());
  await article.evaluate(() => {
    const button = document.createElement("button");
    button.textContent = "Expand lesson details";
    button.onclick = () => {
      const aside = document.createElement("aside");
      aside.textContent =
        "Expanded lesson details outside the original article.";
      document.body.append(aside);
    };
    document.body.append(button);
  });
  await article.getByRole("button", { name: "Expand lesson details" }).click();
  await expect
    .poll(async () => (await state()).pages[0].capturedText, { timeout: 15000 })
    .toContain("Expanded lesson details outside the original article.");
  await expect
    .poll(
      async () =>
        (await state()).pages[0].activities.some(
          (a) => a.label === "Expand lesson details",
        ),
      { timeout: 15000 },
    )
    .toBe(true);

  await panel.bringToFront();
  await panel.evaluate(() =>
    document.querySelector("#settings-dialog")?.close(),
  );
  // A tab-hosted test panel would otherwise see itself as the active tab.
  // Simulate Chrome's side-panel context using the real article tab identity.
  const articleTab = await worker.evaluate(
    async () =>
      (await chrome.tabs.query({ url: "https://reading.example.test/*" }))[0],
  );
  await panel.evaluate((tab) => {
    chrome.tabs.query = async () => [tab];
    document.dispatchEvent(new Event("visibilitychange"));
  }, articleTab);
  await expect(panel.locator("body")).toHaveAttribute(
    "data-context",
    "reading",
  );
  await expect(panel.locator('[data-tab="notes"]')).toHaveText("Summary");
  await expect(panel.locator('[data-tab="vera"]')).toBeHidden();
  await expect(panel.locator('[data-tab="lab"]')).toBeHidden();
  await panel.locator('[data-tab="chat"]').click();
  await expect(
    panel.getByRole("button", { name: "Help me with this page", exact: true }),
  ).toBeVisible();
  await panel.locator('[data-tab="library"]').click();
  await expect(panel.locator("#show-chrome-history")).toBeVisible();
  await expect(panel.locator("[data-export-page-json]").first()).toBeVisible();

  await panel.locator("[data-reading-page] summary").first().click();
  await expect(panel.locator(".reading-page-body").first()).toContainText(
    "Compare sources",
  );
  await panel.locator("#page-search").fill("not-present-anywhere");
  assert.equal(await panel.locator("[data-page-id]:visible").count(), 0);
  await panel.locator("#page-search").fill("");
  await panel.locator("#reading-toggle").click();
  assert.equal((await state()).readingEnabled, false);
  await article.goto("https://reading.example.test/second");
  await article.bringToFront();
  await article.waitForTimeout(3200);
  assert.equal((await state()).pages.length, 1);
  await panel.bringToFront();
  await panel.locator("#reading-toggle").click();
  await article.reload();
  await article.bringToFront();
  await expect
    .poll(async () => (await state()).pages.length, { timeout: 15000 })
    .toBe(2);
  await article.goto("https://reading.example.test/private-form");
  await article.bringToFront();
  await article.waitForTimeout(3200);
  assert.equal((await state()).pages.length, 2);
  console.log(
    "Native reading history passed: automatic capture, input/editor exclusion, query removal, pause/resume and password-form exclusion. Isolated Chromium profile; no AI calls.",
  );
} finally {
  await context.close();
}
