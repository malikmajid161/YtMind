import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { previewServer } from "../shared/tooling/preview.mjs";
import { mkdir, writeFile } from "node:fs/promises";

const server = await previewServer(4177);
const browser = await chromium.launch({
  headless: true,
  ...(process.env.TEST_BROWSER_EXE
    ? { executablePath: process.env.TEST_BROWSER_EXE }
    : {}),
});
const context = await browser.newContext({
  viewport: { width: 320, height: 900 },
});
const page = await context.newPage();
const findings = [];
async function inspect(view) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  findings.push(
    ...result.violations.map((violation) => ({
      view,
      id: violation.id,
      impact: violation.impact,
      description: violation.description,
      nodes: violation.nodes.map((node) => ({
        target: node.target,
        reason: node.failureSummary,
      })),
    })),
  );
}
try {
  await page.goto("http://127.0.0.1:4177/panel.html?preview");
  await page.getByText("YOUR STUDY NOTES", { exact: true }).waitFor();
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
    await inspect(tab);
  }
  await page.locator("#workspace-open").click();
  await inspect("workspace dialog");
  await page.locator("#workspace-hub-close").click();
  await page.locator("#settings-open").click();
  await inspect("settings dialog");
  await mkdir("artifacts", { recursive: true });
  await writeFile(
    "artifacts/accessibility-results.json",
    JSON.stringify(findings, null, 2),
  );
  console.log(
    JSON.stringify(
      findings.map(({ view, id, nodes }) => ({
        view,
        id,
        targets: nodes.map((node) => node.target),
      })),
    ),
  );
  assert.equal(
    findings.length,
    0,
    "Accessibility violations are recorded in artifacts/accessibility-results.json",
  );
} finally {
  await browser.close();
  server.close();
}
