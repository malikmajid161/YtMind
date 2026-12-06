import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";

const dist = path.resolve("dist");
const profile = await mkdtemp(path.join(tmpdir(), "ytmind-workspace-"));
const context = await chromium.launchPersistentContext(profile, {
  channel: "chromium",
  headless: true,
  ...(process.env.TEST_BROWSER_EXE
    ? { executablePath: process.env.TEST_BROWSER_EXE }
    : {}),
  ignoreDefaultArgs: ["--disable-extensions"],
  args: process.env.TEST_BROWSER_EXE
    ? ["--enable-unsafe-extension-debugging"]
    : [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
});
try {
  await mkdir("artifacts", { recursive: true });
  let extensionId;
  if (process.env.TEST_BROWSER_EXE) {
    const session = await context.browser().newBrowserCDPSession();
    ({ id: extensionId } = await session.send("Extensions.loadUnpacked", {
      path: dist,
    }));
    await session.detach();
  } else {
    const worker =
      context.serviceWorkers()[0] ??
      (await context.waitForEvent("serviceworker"));
    extensionId = new URL(worker.url()).host;
  }
  const origin = `chrome-extension://${extensionId}`;
  const videoId = "abcdefghijk";
  const videoURL = `https://www.youtube.com/watch?v=${videoId}`;
  await context.route("https://www.youtube.com/**", async (route) => {
    if (route.request().url() !== videoURL)
      return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<title>Pipeline fixture - YouTube</title>
      <div id="movie_player"><video class="html5-main-video" muted autoplay playsinline></video></div>
      <script>
        const canvas = document.createElement("canvas");
        canvas.width = 320; canvas.height = 180;
        const ctx = canvas.getContext("2d");
        const draw = () => {
          ctx.fillStyle = Date.now() % 8000 < 4000 ? "white" : "navy";
          ctx.fillRect(0,0,320,180);
          ctx.fillStyle = "orange";
          ctx.fillRect(50,30,100,70);
        };
        draw();
        document.querySelector("video").srcObject = canvas.captureStream(8);
        setInterval(draw, 125);
      </script>`,
    });
  });
  const source = await context.newPage();
  await source.goto(videoURL);
  await source.waitForFunction(
    () => document.querySelector("video").readyState >= 2,
  );
  const extensionPage = await context.newPage();
  await extensionPage.goto(`${origin}/panel.html`);
  const tabId = await extensionPage.evaluate(
    async (url) => (await chrome.tabs.query({ url }))[0].id,
    videoURL,
  );
  await extensionPage.bringToFront();
  await extensionPage.locator("#intelligence-open").evaluate((button) => button.click());
  await expect(extensionPage.locator("#notice")).toContainText("Open a YouTube video");
  await source.bringToFront();
  await extensionPage.locator("#intelligence-open").evaluate((button) => button.click());
  await expect(extensionPage.locator("#notice")).toBeHidden();
  await expect(extensionPage.locator("#intelligence-frame")).toHaveAttribute(
    "src", new RegExp(`tab=${tabId}&video=${videoId}&dashboard=1`),
  );
  assert.equal(
    await extensionPage.evaluate(
      () => chrome.runtime.getManifest().action.default_popup,
    ),
    undefined,
  );
  const workspace = await context.newPage();
  const errors = [];
  workspace.on("pageerror", (error) => errors.push(error.message));
  await workspace.goto(`${origin}/video-workspace.html?tab=${tabId}`);
  await expect(workspace.locator("#source")).toContainText("Pipeline fixture");
  await workspace.selectOption("#task", "scenes");
  await workspace.getByRole("button", { name: "Run agent" }).click();
  await expect(workspace.locator("#status")).toHaveText("Complete", {
    timeout: 20000,
  });
  assert.equal(await workspace.locator("#thumbnails img").count(), 6);
  assert.ok((await workspace.locator("#scenes article").count()) >= 1);
  await expect(workspace.locator("#scenes")).toContainText("layout confidence");
  await workspace.getByRole("button", { name: "Video agents" }).click();
  await expect(workspace.locator("#answer")).toContainText("6 samples");
  for (const width of [320, 240, 160]) {
    await workspace.setViewportSize({ width, height: 720 });
    for (const [name, section] of [
      ["Computer vision", "#vision"],
      ["Settings", "#settings"],
      ["Video agents", "#agent"],
    ]) {
      await workspace.getByRole("button", { name, exact: true }).click();
      await expect(workspace.locator(section)).toBeVisible();
      assert.equal(
        await workspace.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        true,
        `${section} at width ${width}`,
      );
    }
  }
  await workspace.getByRole("button", { name: "Run agent" }).click();
  await workspace.getByRole("button", { name: "Video agents" }).click();
  await workspace.getByRole("button", { name: "Cancel" }).click();
  await expect(workspace.locator("#status")).toHaveText("Cancelled");
  await workspace.setViewportSize({ width: 1000, height: 720 });
  await workspace.evaluate(async (id) => {
    await chrome.storage.local.set({
      settings: {
        apiKey: "fixture",
        privacy: { youtube: true, web: false, cloud: true, desktop: false },
      },
    });
    const result = await chrome.runtime.sendMessage({
      type: "IMPORT_SEGMENTS",
      videoId: id,
      segments: [{ startTime: 3, text: "A prism disperses white light." }],
    });
    if (!result?.ok)
      throw new Error(result?.error || "Transcript setup failed");
  }, videoId);
  const calls = [];
  await workspace.route("https://api.groq.com/**", (route) => {
    const body = route.request().postDataJSON();
    const system = body.messages[0].content;
    let content;
    if (system.startsWith("Identify prominent")) {
      assert.ok(
        body.messages[1].content[1].image_url.url.startsWith("data:image/jpeg"),
      );
      calls.push("vision");
      content = JSON.stringify({
        objects: [{ label: "Prism", confidence: 0.91 }],
      });
    } else if (system.startsWith("Extract at most")) {
      assert.ok(body.messages[1].content.includes('"startTime":3'));
      calls.push("claims");
      content = JSON.stringify({ queries: ["prism dispersion"] });
    } else {
      assert.ok(body.messages[1].content.includes("Encyclopedia evidence"));
      calls.push("assessment");
      content = "Supported at 3 seconds by the retrieved evidence.";
    }
    return route.fulfill({ json: { choices: [{ message: { content } }] } });
  });
  await workspace.route("https://en.wikipedia.org/**", (route) => {
    const query = new URL(route.request().url()).searchParams.get("gsrsearch");
    assert.equal(query, "prism dispersion");
    calls.push("lookup");
    return route.fulfill({
      json: {
        query: {
          pages: {
            1: {
              title: "Prism",
              fullurl: "https://en.wikipedia.org/wiki/Prism",
              extract: "Encyclopedia evidence",
            },
          },
        },
      },
    });
  });
  await workspace.selectOption("#task", "facts");
  await workspace.locator("#detect-objects").check();
  await workspace.getByRole("button", { name: "Run agent" }).click();
  await expect(workspace.locator("#status")).toHaveText("Complete", {
    timeout: 20000,
  });
  await expect(workspace.locator("#answer")).toContainText(
    "Supported at 3 seconds",
  );
  await expect(workspace.getByRole("link", { name: "Prism" })).toHaveAttribute(
    "href",
    "https://en.wikipedia.org/wiki/Prism",
  );
  assert.ok(calls.includes("vision"));
  assert.deepEqual(calls.slice(-3), ["claims", "lookup", "assessment"]);
  await workspace.getByRole("button", { name: "Computer vision" }).click();
  await expect(workspace.locator("#scenes")).toContainText(
    "91% model confidence",
  );
  await workspace
    .getByRole("button", { name: "Workflow dashboard", exact: true })
    .click();
  await expect(
    workspace.getByRole("tab", { name: "Live Summary", exact: true }),
  ).toBeVisible();
  await workspace
    .getByRole("tab", { name: "AI Assistant", exact: true })
    .click();
  await expect(workspace.locator("#workflow-question")).toBeVisible();
  await workspace
    .getByRole("tab", { name: "Video Intelligence", exact: true })
    .click();
  await expect(
    workspace.getByRole("button", { name: "Fact check", exact: true }),
  ).toBeVisible();
  for (const width of [320, 400, 600]) {
    await workspace.setViewportSize({ width, height: 800 });
    assert.equal(
      await workspace.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
      true,
      `dashboard width ${width}`,
    );
  }
  await workspace.setViewportSize({ width: 1000, height: 1000 });
  const workflowId = "11111111-1111-4111-8111-111111111111";
  let workflowCreated = false;
  let workflowCompletes = false;
  const alternateRunId = "22222222-2222-4222-8222-222222222222";
  let showAlternateRun = false,
    delayOriginalSnapshot = false;
  let releaseOriginalSnapshot;
  const originalSnapshotGate = new Promise((resolve) => {
    releaseOriginalSnapshot = resolve;
  });
  const alternateAnswer = "The newer saved run remains selected [E1].";
  const citation = {
    citation: "[E1]",
    evidenceId: "fixture",
    startTime: 3,
    sourceKind: "caption",
    sourceTitle: "Prism demonstration",
    text: "A prism separates light.",
    sourceUrl: `${videoURL}&t=3s`,
  };
  const workflowResult = {
    answer: "A prism separates light [E1].",
    citations: [citation],
  };
  const serviceEvents = [
    {
      type: "stage.started",
      agent: "video",
      detail: "Reading full stored transcript",
    },
    {
      type: "stage.completed",
      agent: "video",
      detail: "Evidence saved",
      result: {
        transcriptSegments: 1,
        selectedChunks: 1,
        totalChunks: 1,
        coverage: {},
      },
    },
    {
      type: "stage.completed",
      agent: "claims",
      detail: "Claims checked",
      result: { claims: [{
        claim: "प्रिज़्म प्रकाश को अलग करता है।",
        quote: "प्रिज़्म प्रकाश को अलग करता है।",
        englishQuote: "A prism separates light.",
        timestamp: 4,
        verdict: "INSUFFICIENT_EVIDENCE",
        evidence: [],
      }] },
    },
    { type: "stage.started", agent: "response", detail: "Answer synthesis" },
    {
      type: "answer.delta",
      agent: "response",
      detail: "Writing answer",
      text: workflowResult.answer,
    },
    {
      type: "stage.completed",
      agent: "response",
      detail: "Answer saved",
      result: workflowResult,
    },
    { type: "run.completed", detail: "Workflow complete", status: "completed" },
  ].map((event, index) => ({ ...event, sequence: index + 1, at: Date.now() }));
  await workspace.route("http://127.0.0.1:7432/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const headers = {
      "access-control-allow-origin": origin,
      "access-control-allow-headers":
        "authorization,content-type,x-ytmind-extension,idempotency-key",
      "access-control-allow-methods": "GET,POST,DELETE,OPTIONS",
    };
    if (request.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    if (path === "/health")
      return route.fulfill({ headers, json: { protocolVersion: 3 } });
    if (path === "/session")
      return route.fulfill({ headers, json: { token: "fixture-session" } });
    if (path === "/credentials")
      return route.fulfill({ headers, json: { configured: true } });
    if (path === "/runs" && request.method() === "POST") {
      const data = request.postDataJSON();
      assert.equal(data.videoId, videoId);
      assert.ok(data.transcript.length > 0);
      assert.equal(data.semantic, false);
      assert.equal(data.nli, false);
      workflowCreated = true;
      return route.fulfill({
        headers,
        json: { runId: workflowId, created: true },
      });
    }
    if (path === "/runs")
      return route.fulfill({
        headers,
        json: workflowCreated
          ? [
              {
                id: workflowId,
                status: "completed",
                updated: Date.now() / 1000,
              },
              ...(showAlternateRun
                ? [
                    {
                      id: alternateRunId,
                      status: "completed",
                      updated: Date.now() / 1000,
                    },
                  ]
                : []),
            ]
          : [],
      });
    if (path.startsWith(`/runs/${alternateRunId}`)) {
      const result = { answer: alternateAnswer, citations: [citation] };
      if (path.endsWith("/events"))
        return route.fulfill({
          headers,
          contentType: "text/event-stream",
          body: serviceEvents
            .map((event) => {
              const value =
                event.type === "answer.delta"
                  ? { ...event, text: alternateAnswer }
                  : event.agent === "response" &&
                      event.type === "stage.completed"
                    ? { ...event, result }
                    : event;
              return `id: ${value.sequence}\ndata: ${JSON.stringify(value)}\n\n`;
            })
            .join(""),
        });
      return route.fulfill({
        headers,
        json: {
          id: alternateRunId,
          status: "completed",
          plan: ["video", "response"],
          artifacts: { response: result },
        },
      });
    }
    if (path === `/runs/${workflowId}` && delayOriginalSnapshot)
      await originalSnapshotGate;
    if (path.endsWith("/events"))
      return route.fulfill({
        headers,
        contentType: "text/event-stream",
        body: (workflowCompletes ? serviceEvents : serviceEvents.slice(0, 1))
          .map(
            (event) =>
              `id: ${event.sequence}\ndata: ${JSON.stringify(event)}\n\n`,
          )
          .join(""),
      });
    return route.fulfill({
      headers,
      json: {
        id: workflowId,
        status: workflowCompletes ? "completed" : "running",
        request: { mode: "summary" },
        plan: ["video", "response"],
        artifacts: { response: workflowResult },
      },
    });
  });
  await workspace.reload();
  await workspace.getByRole("button", { name: "Workflow dashboard", exact: true }).click();
  await expect(workspace.locator("#workflow-connection")).toContainText(
    "Local workflow service connected",
  );
  await expect(workspace.getByRole("tab", { name: "Live Summary", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(
    workspace.locator('.workflow-connections path[data-state="running"]'),
  ).toHaveCount(1);
  await expect(workspace.locator(".workflow-packet")).toHaveCount(1);
  const videoStage = workspace.getByRole("button", { name: /^Video evidence/ });
  await videoStage.press("Enter");
  const stageDetails = workspace.getByRole("region", { name: "Video evidence" });
  await expect(stageDetails).toContainText("timestamped evidence");
  await expect(stageDetails).toContainText("Recorded steps");
  await expect(videoStage).toHaveAttribute("aria-expanded", "true");
  await workspace.keyboard.press("Escape");
  await expect(stageDetails).toBeHidden();
  await expect(videoStage).toBeFocused();
  await workspace.screenshot({
    path: "artifacts/workflow-running.png",
    fullPage: true,
  });
  await workspace.emulateMedia({ reducedMotion: "reduce" });
  await expect(workspace.locator(".workflow-packet")).toHaveCount(0);
  await workspace.emulateMedia({ reducedMotion: "no-preference" });
  await expect(workspace.locator(".workflow-packet")).toHaveCount(1);
  workflowCompletes = true;
  await expect(workspace.locator("#workflow-answer")).toContainText(
    workflowResult.answer.replace("[E1]", citation.sourceTitle),
  );
  await expect(
    workspace.locator('#workflow-graph [data-agent="response"]'),
  ).toHaveAttribute("data-state", "completed");
  await expect(workspace.locator(".workflow-packet")).toHaveCount(0);
  await expect(workspace.locator("#workflow-citations a")).toHaveAttribute(
    "href",
    citation.sourceUrl,
  );
  await workspace.getByText("Claim Evidence Report · 1 checked", { exact: true }).click();
  await expect(workspace.locator("#workflow-claim-cards")).toContainText("Evidence status: Insufficient evidence");
  await expect(workspace.locator("#workflow-claim-cards")).toContainText("Video time: 0:04");
  await expect(workspace.locator("#workflow-claim-cards")).toContainText("A prism separates light.");
  await expect(workspace.locator("#workflow-claim-cards")).not.toContainText("प्रिज़्म");
  await expect(workspace.locator("#workflow-claim-cards a")).toHaveCount(0);
  await workspace.evaluate(async ({ videoId }) => {
    await chrome.storage.local.set({ [`speakerSnapshots:${videoId}`]: [{
      id: "fixture-frame", image: "data:image/jpeg;base64,AA==", name: "Original Name", timestamp: 3,
    }] });
  }, { videoId });
  await workspace.reload();
  await workspace
    .getByRole("button", { name: "Workflow dashboard", exact: true })
    .click();
  await expect(workspace.locator("#workflow-answer")).toContainText(
    workflowResult.answer.replace("[E1]", citation.sourceTitle),
  );
  await workspace.getByText("Speaker snapshots", { exact: true }).click();
  const speakerName = workspace.getByRole("textbox", { name: "Speaker name" });
  await expect(speakerName).toHaveValue("Original Name");
  await speakerName.fill("Corrected Name");
  await workspace.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(workspace.getByAltText("Video frame labeled Corrected Name")).toBeVisible();
  const updateRequest = workspace.waitForRequest((request) =>
    request.method() === "POST" && new URL(request.url()).pathname === "/runs");
  await workspace.getByRole("button", { name: "Update summary", exact: true }).click();
  const updated = (await updateRequest).postDataJSON();
  assert.equal(updated.mode, "summary");
  assert.deepEqual(updated.speakerLabels, [{ name: "Corrected Name", timestamp: 3 }]);
  await workspace.getByText("Speaker snapshots", { exact: true }).click();
  await workspace.locator(".workflow-config").evaluate((details) => {
    details.open = false;
  });
  for (const width of [320, 360, 400, 460, 600, 900]) {
    await workspace.setViewportSize({ width, height: 900 });
    const layoutIssues = await workspace.evaluate(() => {
      const issues = [];
      if (document.documentElement.scrollWidth > innerWidth + 1)
        issues.push("page overflow");
      for (const button of document.querySelectorAll("#dashboard button")) {
        if (!button.getClientRects().length) continue;
        if (
          button.scrollWidth > button.clientWidth + 1 ||
          button.scrollHeight > button.clientHeight + 1
        )
          issues.push(`clipped ${button.textContent}`);
      }
      for (const group of document.querySelectorAll(
        ".workflow-tabs,.workflow-controls,.analysis-actions,.workflow-graph",
      )) {
        const children = [...group.children].filter(
          (el) => el.getClientRects().length,
        );
        for (let i = 0; i < children.length; i++)
          for (let j = i + 1; j < children.length; j++) {
            const a = children[i].getBoundingClientRect(),
              b = children[j].getBoundingClientRect();
            if (
              Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
              Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1
            )
              issues.push("overlapping dashboard elements");
          }
      }
      return issues;
    });
    assert.deepEqual(layoutIssues, [], `dashboard spacing at ${width}px`);
    if ([320, 600, 900].includes(width))
      await workspace.screenshot({
        path: `artifacts/dashboard-layout-${width}.png`,
        fullPage: true,
      });
  }
  await workspace.screenshot({
    path: "artifacts/workflow-dashboard.png",
    fullPage: true,
  });
  for (const colorScheme of ["light", "dark"]) {
    await workspace.emulateMedia({ colorScheme });
    const accessibility = await new AxeBuilder({ page: workspace })
      .include("#dashboard")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    if (accessibility.violations.length)
      await writeFile(
        `artifacts/dashboard-accessibility-${colorScheme}.json`,
        JSON.stringify(accessibility.violations, null, 2),
      );
    assert.deepEqual(
      accessibility.violations.map((item) => ({
        id: item.id,
        nodes: item.nodes.map((node) => node.target),
      })),
      [],
      `dashboard accessibility in ${colorScheme} mode`,
    );
  }
  showAlternateRun = true;
  await workspace.locator(".workflow-config summary").click();
  await workspace
    .getByRole("button", { name: "Connect local service", exact: true })
    .click();
  await expect(workspace.locator("#workflow-history option")).toHaveCount(3);
  await expect(workspace.locator("#workflow-answer")).toContainText(
    workflowResult.answer.replace("[E1]", citation.sourceTitle),
  );
  delayOriginalSnapshot = true;
  try {
    const pendingOriginal = workspace.waitForRequest((request) =>
      request.url().endsWith(`/runs/${workflowId}`),
    );
    await workspace.selectOption("#workflow-history", workflowId);
    await pendingOriginal;
    await workspace.selectOption("#workflow-history", alternateRunId);
    await expect(workspace.locator("#workflow-answer")).toContainText(
      alternateAnswer.replace("[E1]", citation.sourceTitle),
    );
  } finally {
    delayOriginalSnapshot = false;
    releaseOriginalSnapshot();
  }
  await expect(workspace.locator("#workflow-history")).toHaveValue(
    alternateRunId,
  );
  workflowResult.answer =
    'A prism separates light [E1]. <img src="https://unexpected.invalid/track" onerror="window.unsafeAnswer=true"><script>window.unsafeAnswer=true</script><p style="position:fixed;inset:0">Sanitized answer test</p>\n\n| Speaker | Evidence |\n| --- | --- |\n| Example Guest | Publisher credit [E1] |';
  await workspace
    .getByRole("button", { name: "Analyze saved evidence", exact: true })
    .click();
  await expect(workspace.locator("#workflow-answer")).toContainText(
    "Sanitized answer test",
  );
  await expect(
    workspace.locator(
      "#workflow-answer img, #workflow-answer script, #workflow-answer [style]",
    ),
  ).toHaveCount(0);
  assert.equal(await workspace.evaluate(() => window.unsafeAnswer), undefined);
  await expect(workspace.locator("#workflow-answer .workflow-source-badge").first()).toHaveText("Prism demonstration");
  await expect(workspace.locator("#workflow-answer .workflow-answer-cards")).toContainText("Example Guest");
  await expect(workspace.locator("#workflow-answer table")).toHaveCount(0);
  await expect(workspace.locator('#workflow-answer a[href*="&t="]')).toHaveCount(0);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      mockedFactCheckAndObjectDetection: true,
      samples: 6,
      responsiveWidths: [320, 240, 160],
      cancellation: true,
    }),
  );
} finally {
  await context.close();
}
