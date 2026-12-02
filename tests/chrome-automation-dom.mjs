import { chromium, expect } from "@playwright/test";
import { build } from "esbuild";
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { browserObservation, browserScroll } from "../agents/chrome-automation.js";
const browser = await chromium.launch({
  executablePath:
    process.env.TEST_BROWSER_EXE ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
  headless: true,
});
const results = [];
try {
  const source = await browser.newPage({
    viewport: { width: 900, height: 700 },
  });
  await source.setContent(
    '<title>Public fixture</title><main style="min-height:3000px"><p>Visible automation evidence</p><p hidden>HIDDEN_SECRET</p><form><textarea>FORM_SECRET</textarea></form></main>',
  );
  const observed = await source.evaluate(browserObservation);
  assert.match(observed.text, /Visible automation evidence/);
  assert.doesNotMatch(observed.text, /SECRET/);
  const position = await source.evaluate(browserScroll, {
    direction: "bottom",
    expectedURL: "about:blank",
  });
  assert.ok(position.position > 1000);
  assert.equal(position.position, position.target);
  const verified = await source.evaluate(browserScroll, {
    direction: "top",
    expectedURL: "about:blank",
  });
  assert.equal(verified.position, 0);
  results.push("DOM read excludes hidden/form values");
  await source.setContent('<input type="password"><p>Never captured</p>');
  await assert.rejects(source.evaluate(browserObservation), /Sensitive/);
  results.push("Password page rejected");
  await source.close();
  const bundle = await build({
    stdin: {
      contents: `import {installChromeAutomation} from './ui/chrome-automation-ui.js';installChromeAutomation({api:(type,m)=>window.fixtureCall(type,m)});`,
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
  });
  const css = await readFile("ui/panel.css", "utf8");
  for (const width of [320, 460, 1000]) {
    const p = await browser.newPage({ viewport: { width, height: 900 } });
    let job;
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.exposeFunction("fixtureCall", async (type, m) => {
      assert.equal(type, "CHROME_AUTOMATION");
      if (m.operation === "create") {
        job = {
          id: "chrome-job",
          plan: { action: m.action, url: m.url },
          planHash: "fixture",
          status: "ready",
        };
        return job;
      }
      if (m.operation === "run") {
        job = {
          ...job,
          status: "succeeded",
          result: { verification: "Fixture URL verified" },
        };
        return job;
      }
      if (m.operation === "status") return job;
      if (m.operation === "history") return [job];
      throw Error(m.operation);
    });
    await p.setContent('<div class="workspace-menu-items"></div>');
    await p.addStyleTag({ content: css });
    await p.addScriptTag({ content: bundle.outputFiles[0].text });
    await p.locator("#chrome-automation-open").click();
    await p.locator("#chrome-task-url").fill("https://example.com/");
    await p.locator("#chrome-task-form button[type=submit]").click();
    await expect(p.locator("#chrome-task-run")).toBeVisible();
    await p.locator("#chrome-task-run").click();
    await expect(p.locator("#chrome-task-result")).toContainText("succeeded");
    await p.screenshot({ path: `artifacts/chrome-automation-ui-${width}.png` });
    assert.deepEqual(errors, []);
    await p.close();
  }
  results.push("UI prepare/review/run/status at 320/460/1000px");
  console.log("PASS", results.join("; "));
} finally {
  await browser.close();
}
