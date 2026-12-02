import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { previewServer } from "../shared/tooling/preview.mjs";
import { mkdir } from "node:fs/promises";

const server = await previewServer(4176);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.TEST_BROWSER_EXE
    ? { executablePath: process.env.TEST_BROWSER_EXE }
    : {}),
});
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (error) => errors.push(error.message));
async function check(label) {
  const problems = await page.evaluate(() => {
    const visible = (el) =>
      el.getClientRects().length &&
      getComputedStyle(el).visibility !== "hidden";
    const issues = [];
    if (document.documentElement.scrollWidth > innerWidth + 1)
      issues.push("document overflow");
    for (const button of document.querySelectorAll("button")) {
      if (!visible(button)) continue;
      if (
        button.scrollWidth > button.clientWidth + 2 ||
        button.scrollHeight > button.clientHeight + 2
      )
        issues.push(`clipped button ${button.textContent.trim().slice(0, 60)}`);
    }
    for (const selector of [
      ".topbar-controls",
      ".tabs",
      ".hub-navigation",
      ".workspace-feature-grid",
      ".dialog-header",
    ]) {
      for (const group of document.querySelectorAll(selector)) {
        const items = [...group.children].filter(visible);
        for (let i = 0; i < items.length; i++)
          for (let j = i + 1; j < items.length; j++) {
            const a = items[i].getBoundingClientRect(),
              b = items[j].getBoundingClientRect();
            if (
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
            )
              issues.push(`overlap in ${selector}`);
          }
      }
    }
    return issues;
  });
  assert.deepEqual(problems, [], label);
}
try {
  await mkdir("artifacts", { recursive: true });
  await page.goto("http://127.0.0.1:4176/panel.html?preview");
  await page.getByText("YOUR STUDY NOTES", { exact: true }).waitFor();
  for (const width of [320, 360, 400, 460, 600, 900]) {
    await page.setViewportSize({ width, height: 900 });
    for (const tab of [
      "notes",
      "chat",
      "actions",
      "graph",
      "vera",
      "library",
      "lab",
    ]) {
      await page.locator(`[data-tab="${tab}"]`).click();
      await check(`${tab} at ${width}`);
    }
    await page.locator("#workspace-open").click();
    await check(`workspace dialog at ${width}`);
    if ([320, 600].includes(width))
      await page.screenshot({
        path: `artifacts/workspace-layout-${width}.png`,
      });
    await page.locator("#workspace-hub-close").click();
    await page.locator("#settings-open").click();
    await check(`settings dialog at ${width}`);
    if (width === 320)
      await page.screenshot({ path: "artifacts/settings-layout-320.png" });
    await page.locator("#settings-close").click();
  }
  assert.deepEqual(errors, []);
  console.log(
    "Layout passed at 320, 360, 400, 460, 600 and 900px across seven tabs and both dialogs",
  );
} finally {
  await browser.close();
  server.close();
}
