import { chromium, expect } from "@playwright/test";
import path from "node:path";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { providerStep } from "../agents/browser-agent.js";
import { captureEditorContext } from "../shared/editor-context.js";
const dist = path.resolve("dist");
const localBrowser = path.resolve(
  "artifacts/browsers/chromium-1248/chrome-win64/chrome.exe",
);
const context = await chromium.launchPersistentContext(
  path.resolve(`artifacts/agent-profile-${Date.now()}`),
  {
    executablePath:
      process.env.TEST_BROWSER_EXE ||
      (existsSync(localBrowser) ? localBrowser : chromium.executablePath()),
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
    viewport: { width: 460, height: 950 },
  },
);
try {
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent("serviceworker"));
  await worker.evaluate(async () => { await chrome.storage.local.set({ settings: { privacy: { youtube: true, web: true, desktop: false, cloud: true } } }); });
  const id = new URL(worker.url()).host;
  await context.route("https://claude.ai/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html><body><div contenteditable="true" class="ProseMirror" style="min-height:40px;border:1px solid"></div><input type="file"><button aria-label="Send" disabled><svg></svg></button><script>
 document.querySelector('[contenteditable]').addEventListener('input',()=>setTimeout(()=>{document.querySelector('button').disabled=false;},500));
 document.querySelector('input').onchange=e=>{const p=document.createElement('p');p.textContent=e.target.files[0].name;document.body.append(p);};
 document.querySelector('button').onclick=()=>{const received=document.createElement('pre');received.id='received-prompt';received.textContent=document.querySelector('[contenteditable]').innerText;document.body.append(received);const p=document.createElement('p');p.className='font-claude-response';p.textContent='Assignment draft based on the uploaded lecture.';document.body.append(p);document.querySelector('[contenteditable]').remove();};
 </script></body></html>`,
    }),
  );
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${id}/panel.html`);
  await expect(panel.locator("#settings-dialog")).toBeVisible();
  await panel.evaluate(() =>
    document.querySelector("#settings-dialog")?.close(),
  );
  await context.route("https://source.example.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<title>Source code</title><main><div class="output_area"><pre>Gen 01/20 best_fit=0.4251 features_selected=888/1764</pre></div><div class="monaco-editor" contenteditable="true"><div class="view-lines"><div class="view-line">function add(a, b) {</div><div class="view-line">  return a + b;</div><div class="view-line">}</div></div></div></main>',
    }),
  );
  const source = await context.newPage();
  await source.goto("https://source.example.test/code");
  await expect
    .poll(() =>
      panel.evaluate(
        async () =>
          (await chrome.runtime.sendMessage({ type: "STATE" })).data.pages
            ?.length || 0,
      ),
    )
    .toBe(1);
  const sourceTab = await worker.evaluate(
    async () =>
      (await chrome.tabs.query({ url: "https://source.example.test/*" }))[0],
  );
  await panel.evaluate((tab) => {
    chrome.tabs.query = async () => [tab];
    document.dispatchEvent(new Event("visibilitychange"));
  }, sourceTab);
  await panel.bringToFront();
  await expect(panel.locator("body")).toHaveAttribute(
    "data-context",
    "reading",
  );
  await panel.locator("#workspace-open").click();
  await panel.locator("#browser-agent-open").click();
  await expect(panel.locator("#browser-agent-dialog")).toBeVisible();
  await panel.locator("#agent-prompt").fill("Keep this draft when closed");
  await panel
    .getByRole("button", { name: "Close browser agent", exact: true })
    .click();
  await expect(panel.locator("#browser-agent-dialog")).not.toBeVisible();
  await panel.locator("#workspace-open").click();
  await panel.locator("#browser-agent-open").click();
  await expect(panel.locator("#agent-prompt")).toHaveValue(
    "Keep this draft when closed",
  );
  await panel.keyboard.press("Escape");
  await expect(panel.locator("#browser-agent-dialog")).not.toBeVisible();
  await panel.locator("#workspace-open").click();
  await panel.locator("#browser-agent-open").click();

  await panel
    .locator("#agent-prompt")
    .fill("Create an assignment from this lecture, using clear sections.");
  await expect(panel.locator("#agent-include-page")).toBeChecked();
  await panel.locator("#agent-file").setInputFiles({
    name: "lecture.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Lecture on software reliability and testing."),
  });
  const newTabPromise = context.waitForEvent("page");
  await panel.locator("#agent-run").click();
  const provider = await newTabPromise;
  // Extension-created tabs may begin their first navigation before Playwright
  // attaches network interception. Reload through the controlled fixture.
  await provider.goto("https://claude.ai/new");
  await expect(provider.locator(".ProseMirror")).toBeVisible();
  await panel.bringToFront();
  await panel
    .locator("#agent-continue")
    .click({ timeout: 10000 })
    .catch(() => {});
  await expect
    .poll(async () => await panel.locator("#agent-status").textContent(), {
      timeout: 45000,
    })
    .toMatch(/Response captured/);
  await expect(panel.locator("#agent-messages")).toContainText(
    "Assignment draft",
  );
  await expect(panel.locator("#agent-export")).toBeVisible();
  assert.equal(await provider.locator(".font-claude-response").count(), 1);
  await expect(provider.locator("#received-prompt")).toContainText(
    "function add(a, b)",
  );
  await expect(provider.locator("#received-prompt")).toContainText(
    "https://source.example.test/code",
  );
  await expect(provider.locator("#received-prompt")).not.toContainText(
    "Gen 01/20",
  );
  await expect(provider.locator("#received-prompt")).toContainText(
    "rendered editor lines only",
  );
  await expect(panel.locator("#provider-answer-text")).toContainText(
    "Assignment draft",
  );
  await provider.evaluate(() => {
    const reply = document.createElement("div");
    reply.dataset.testid = "assistant-message";
    reply.innerHTML =
      '<div class="font-claude-response">Latest code explanation only.</div>';
    document.body.append(reply);
  });
  const providerTab = await worker.evaluate(
    async () => (await chrome.tabs.query({ url: "https://claude.ai/*" }))[0],
  );
  await panel.evaluate((tab) => {
    chrome.tabs.query = async () => [tab];
    document.dispatchEvent(new Event("visibilitychange"));
  }, providerTab);
  await expect(panel.locator("#provider-read-latest")).toBeVisible();
  await panel.locator("#browser-agent-close").click();
  await expect(panel.locator("#provider-answer-text")).toHaveText(
    "Latest code explanation only.",
  );
  await expect(panel.locator("#source-status")).toContainText(
    "Provider conversation",
  );
  assert.equal(await provider.locator("#received-prompt").count(), 1);
  // Provider DOM structure must reach the same safe reader used by study notes.
  await provider.evaluate(() => {
    document.querySelectorAll('.font-claude-response').forEach(node=>node.remove());
    const answer=document.createElement('section');answer.className='font-claude-response';
    answer.innerHTML='<h2>Summary</h2><p>This explanation contains enough source detail for a readable overview excerpt without invented claims.</p><ul><li>Keep the indentation</li><li>Check the reference</li></ul><pre><code class="language-python">if ready:\n    print("safe")\n</code></pre><table><tr><th>Item</th><th>Result</th></tr><tr><td>Capture</td><td>Ready</td></tr></table><a href="https://example.test/source">Original source</a><a href="javascript:alert(1)">Unsafe link</a><img src="x" onerror="window.providerInjected=true">';
    document.body.append(answer);
  });
  await panel.locator('#provider-read-latest').click();
  await expect(panel.locator('#provider-answer-text h2')).toHaveText('Summary');
  await expect(panel.locator('#provider-answer-text table')).toHaveCount(1);
  await expect(panel.locator('#provider-answer-text pre code')).toHaveText('if ready:\n    print("safe")\n');
  assert.equal(await panel.locator('#provider-answer-text pre code').textContent(),'if ready:\n    print("safe")\n');
  await expect(panel.locator('#provider-answer-text a[href^="javascript:"]')).toHaveCount(0);
  await expect(panel.locator('#provider-answer-text img')).toHaveCount(0);
  await expect(panel.locator('#provider-overview')).toBeVisible();
  await expect(panel.locator('#provider-overview-excerpts')).toContainText('This explanation contains enough source detail');
  const fallback = await context.newPage();
  await fallback.setContent(
    '<div class="notebook"><div class="output_area"><pre>OUTPUT_LOG_ONLY</pre></div></div>',
  );
  const emptyNotebook = await fallback.evaluate(captureEditorContext);
  assert.equal(emptyNotebook.notebook, true);
  assert.deepEqual(emptyNotebook.blocks, []);
  const pageErrors = [];
  fallback.on("pageerror", (error) => pageErrors.push(error.message));
  await fallback.addScriptTag({ path: path.join(dist, "web-content.js") });
  assert.deepEqual(pageErrors, []);
  assert.equal(await fallback.locator("#ytmind-page-launcher").count(), 0);
  await fallback.setContent(
    `<form><div contenteditable="true" class="ProseMirror" style="min-height:40px"></div><button type="submit"><svg></svg></button></form><p id="submissions">0</p><script>document.querySelector('form').onsubmit=e=>{e.preventDefault();document.querySelector('#submissions').textContent=String(Number(document.querySelector('#submissions').textContent)+1);};</script>`,
  );
  const sent = await fallback.evaluate(providerStep, {
    provider: "claude",
    phase: "send",
    prompt: "Explain this code",
    baseline: 0,
  });
  assert.equal(sent.status, "sent");
  await expect(fallback.locator("#submissions")).toHaveText("1");
  await fallback.close();
  await panel.bringToFront();
  await panel.screenshot({
    path: "artifacts/browser-agent-ui.png",
    fullPage: true,
  });
  await panel.setViewportSize({ width: 320, height: 900 });
  assert.ok(
    await panel.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth + 1,
    ),
  );
  console.log(
    "Browser Agent passed: Menu entry, document upload, provider task submission, response capture, export button and 320px layout. Provider HTML fixture; no live AI account used.",
  );
} finally {
  await context.close();
}
