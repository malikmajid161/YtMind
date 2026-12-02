/** Lightweight dashboard over the local durable runtime.
 * DOM and event history are bounded. Models, retrieval and execution run outside Chrome.
 */
import { WorkflowClient } from "../shared/workflow-client.js";
import { WorkflowGraph } from "./workflow-graph.js";
import { marked } from "marked";
import DOMPurify from "dompurify";

const agents = {
  video: "Video evidence",
  entities: "People & entities",
  claims: "Claim verification",
  related: "Related research",
  language: "Language context",
  response: "Answer synthesis",
};
const element = (tag, text) => {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = text;
  return item;
};

export function installIntelligenceDashboard({ api, tabId, videoId }) {
  const root = document.querySelector("#dashboard");
  const client = new WorkflowClient();
  let runId,
    streaming,
    connected = false,
    answer = "",
    frameRequest = null,
    launching = false;
  let storyboardOCR = [];
  const $ = (query) => root.querySelector(query);
  root.innerHTML = `<div class="workflow-heading"><h2>YouTube intelligence</h2><span id="workflow-connection" role="status">Local service disconnected</span></div>
    <details class="workflow-config"><summary>Workflow connection &amp; resource settings</summary>
      <p>Heavy analysis runs in the local service. Start it with <code>npm run start:workflow</code>. Pair using the extension ID shown at chrome://extensions.</p>
      <label>YouTube search API key <input id="workflow-youtube-key" type="password" autocomplete="off" maxlength="200"></label>
      <label>Wikimedia app identity <input id="workflow-wikimedia-agent" maxlength="500" placeholder="Uses the YTMind project identity by default"></label>
      <label>Wikimedia OAuth access token <input id="workflow-wikimedia-token" type="password" autocomplete="off" maxlength="4096"></label>
      <p>The YTMind project identity is configured automatically. An OAuth token is optional for authorized account access. Access denials pause requests for five minutes.</p>
      <label class="check"><input id="workflow-semantic" type="checkbox">Multilingual vector retrieval (loads a local model)</label>
      <label class="check"><input id="workflow-nli" type="checkbox">Local NLI claim scoring (loads a larger model)</label>
      <label class="check"><input id="workflow-related-transcripts" type="checkbox">Retrieve up to three related public caption tracks for comparison</label>
      <button type="button" id="workflow-connect">Connect local service</button>
      <p>Connect shares your configured Groq key with this computer's workflow process for the current service session. Keys are kept out of run records.</p>
    </details>
    <nav class="workflow-tabs" role="tablist" aria-label="Intelligence tools">
      <button role="tab" aria-selected="true" aria-controls="workflow-live" id="tab-live" data-workflow-tab="live">Live Summary</button>
      <button role="tab" aria-selected="false" aria-controls="workflow-chat" id="tab-chat" data-workflow-tab="chat" tabindex="-1">AI Assistant</button>
      <button role="tab" aria-selected="false" aria-controls="workflow-analysis" id="tab-analysis" data-workflow-tab="analysis" tabindex="-1">Video Intelligence</button>
    </nav>
    <section id="workflow-live" role="tabpanel" aria-labelledby="tab-live">
      <div class="workflow-controls"><label>Workflow<select id="workflow-mode"><option value="summary">Video summary</option><option value="notes">Study notes</option><option value="full">Full intelligence review</option></select></label>
      <label>Answer language<select id="workflow-language"><option>English</option><option>Urdu</option><option>Roman Urdu</option></select></label>
      <button id="workflow-start" type="button">Analyze saved evidence</button></div>
      <p id="workflow-coverage">Caption and frame coverage will be measured when a workflow starts.</p>
    </section>
    <section id="workflow-chat" role="tabpanel" aria-labelledby="tab-chat" hidden>
      <label for="workflow-question">Ask about this video</label><textarea id="workflow-question" dir="auto" maxlength="8000" rows="4"></textarea>
      <button id="workflow-ask" type="button">Ask with evidence</button>
    </section>
    <section id="workflow-analysis" role="tabpanel" aria-labelledby="tab-analysis" hidden>
      <div class="analysis-actions"><button data-analysis="entities">People &amp; entities</button><button data-analysis="claims">Fact check</button><button data-analysis="related">Related discussions</button><button data-analysis="compare">Compare perspectives</button><button data-analysis="language">Language analysis</button><button data-analysis="notes">Key moments</button></div>
      <button id="workflow-storyboard" type="button">Extract storyboard text</button>
      <p id="workflow-storyboard-status">English/Urdu OCR runs outside Chrome. Unavailable storyboards fall back to one live player frame.</p>
      <div id="workflow-findings"></div>
    </section>
    <section aria-label="Live workflow graph"><div class="workflow-graph-shell"><div id="workflow-graph" class="workflow-graph"></div></div>
      <p id="workflow-status" role="status" aria-live="polite">Choose an analysis to begin.</p>
      <div class="workflow-controls"><button id="workflow-cancel" disabled>Cancel workflow</button><button id="workflow-resume" disabled>Resume interrupted run</button><button id="workflow-export" disabled>Export execution record</button><button id="workflow-delete" disabled>Delete saved run</button></div>
      <details><summary>Execution record</summary><ol id="workflow-events"></ol></details>
    </section>
    <article id="workflow-answer" aria-label="Source-grounded answer" dir="auto" hidden></article>
    <details><summary>Sources &amp; evidence</summary><div id="workflow-citations"></div></details>
    <label>Saved workflows<select id="workflow-history"><option value="">Choose a saved run</option></select></label>`;

  const origin = element("article");
  origin.className = "workflow-origin";
  origin.dataset.agent = "source";
  origin.dataset.state = "completed";
  origin.append(
    element("strong", "YouTube source"),
    element("span", "Video selected"),
  );
  $("#workflow-graph").append(origin);
  for (const [id, name] of Object.entries(agents)) {
    const card = element("article");
    card.dataset.agent = id;
    card.dataset.state = "waiting";
    card.append(element("strong", name), element("span", "Waiting"));
    $("#workflow-graph").append(card);
  }
  const graph = new WorkflowGraph(
    $(".workflow-graph-shell"),
    $("#workflow-graph"),
  );
  const status = (text) => {
    if ($("#workflow-status").textContent !== text)
      $("#workflow-status").textContent = text;
  };
  const reveal = (target) => {
    if (!matchMedia("(prefers-reduced-motion: reduce)").matches) {
      target.animate(
        [
          { opacity: 0, transform: "translateY(6px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 180, easing: "ease-out" },
      );
    }
  };
  const guard = (action) => async () => {
    try {
      await action();
    } catch (error) {
      if (error.name === "AbortError") return;
      status(error.message || "Local service unavailable");
    }
  };
  const setAgent = (id, state, text) => {
    const card = $(`[data-agent="${id}"]`);
    if (!card) return;
    card.dataset.state = state;
    card.querySelector("span").textContent = text;
    graph.schedule();
  };
  const renderAnswer = () => {
    frameRequest = null;
    const target = $("#workflow-answer");
    target.hidden = false;
    // Streaming stays plain text. Markdown is rendered once at completion.
    target.textContent = answer;
  };
  const showCitations = (citations) => {
    $("#workflow-citations").replaceChildren();
    for (const item of citations || []) {
      const link = element(
        "a",
        `${item.citation || item.evidenceId} · ${Math.floor(item.startTime / 60)}:${String(Math.floor(item.startTime % 60)).padStart(2, "0")} · ${item.sourceKind}`,
      );
      link.href = item.sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const card = element("article");
      card.append(link, element("p", item.text));
      $("#workflow-citations").append(card);
    }
  };
  const renderCitedAnswer = (result) => {
    const target = $("#workflow-answer");
    target.innerHTML = DOMPurify.sanitize(marked.parse(result.answer), {
      FORBID_TAGS: [
        "img",
        "picture",
        "source",
        "video",
        "audio",
        "iframe",
        "form",
        "input",
        "button",
        "svg",
        "style",
      ],
      FORBID_ATTR: ["style", "srcset"],
    });
    const references = new Map(
      (result.citations || []).map((citation) => [citation.citation, citation]),
    );
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) {
      if (!walker.currentNode.parentElement.closest("a,pre,code"))
        textNodes.push(walker.currentNode);
    }
    for (const textNode of textNodes) {
      const matches = [...textNode.textContent.matchAll(/\[E\d+\]/g)];
      if (!matches.length) continue;
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const match of matches) {
        fragment.append(
          document.createTextNode(
            textNode.textContent.slice(offset, match.index),
          ),
        );
        const reference = references.get(match[0]);
        if (
          reference &&
          /^https:\/\/www\.youtube\.com\/watch\?/.test(reference.sourceUrl)
        ) {
          const link = element("a", match[0]);
          link.href = reference.sourceUrl;
          link.title = `Source at ${Math.floor(reference.startTime / 60)}:${String(Math.floor(reference.startTime % 60)).padStart(2, "0")}`;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          fragment.append(link);
        } else fragment.append(document.createTextNode(match[0]));
        offset = match.index + match[0].length;
      }
      fragment.append(
        document.createTextNode(textNode.textContent.slice(offset)),
      );
      textNode.replaceWith(fragment);
    }
    if (result.invalidCitations?.length)
      target.append(
        element(
          "p",
          "Some answer references could not be matched to stored evidence. Review the cited sources before relying on those statements.",
        ),
      );
  };
  const resultCards = (agent, result) => {
    const target = $("#workflow-findings");
    target.querySelector(`[data-result="${agent}"]`)?.remove();
    const section = element("section");
    section.dataset.result = agent;
    section.append(element("h3", agents[agent]));
    if (result.error || result.limitation)
      section.append(element("p", result.error || result.limitation));
    const items =
      result.entities ||
      result.claims ||
      result.videos ||
      result.findings ||
      [];
    if (!items.length && !result.error && !result.limitation)
      section.append(element("p", "No source-supported findings returned."));
    for (const item of items.slice(0, 50)) {
      const card = element("article");
      card.append(
        element("strong", item.name || item.claim || item.title),
        element(
          "p",
          [
            item.verdict,
            item.category,
            item.confidence,
            item.context,
            item.evidenceStatus,
            item.resolutionStatus,
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      if (item.quote) card.append(element("blockquote", item.quote));
      if (Number.isFinite(item.timestamp)) {
        const timestamp = element(
          "a",
          `Video evidence · ${Math.floor(item.timestamp / 60)}:${String(Math.floor(item.timestamp % 60)).padStart(2, "0")}`,
        );
        timestamp.href = `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(item.timestamp)}s`;
        timestamp.target = "_blank";
        timestamp.rel = "noopener noreferrer";
        card.append(timestamp);
      }
      for (const limitation of item.limitations || [])
        card.append(element("p", limitation));
      for (const source of [
        ...(item.pages || item.evidence || []),
        ...(item.candidates || []).map((candidate) => ({
          url: candidate.url,
          title: `${candidate.label || candidate.id} · Wikidata candidate`,
        })),
        ...(item.url ? [item] : []),
      ]) {
        if (!/^https:\/\//.test(source.url || "")) continue;
        const link = element("a", source.title || source.url);
        link.href = source.url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        card.append(link);
      }
      section.append(card);
    }
    target.append(section);
    reveal(section);
  };
  const applyEvent = async (event) => {
    if (event.type !== "answer.delta") {
      const list = $("#workflow-events");
      list.append(
        element(
          "li",
          `${new Date(event.at).toLocaleTimeString()} · ${event.detail}`,
        ),
      );
      while (list.children.length > 150) list.firstElementChild.remove();
    }
    status(event.detail);
    if (event.type === "stage.started")
      setAgent(event.agent, "running", "Running");
    if (event.type === "stage.started" && event.agent === "response") {
      answer = "";
      $("#workflow-answer").replaceChildren();
      $("#workflow-answer").setAttribute("aria-busy", "true");
    }
    if (event.type === "stage.failed")
      setAgent(event.agent, "failed", event.detail);
    if (
      ["tool.started", "tool.completed"].includes(event.type) &&
      event.agent
    ) {
      setAgent(event.agent, "running", event.detail);
    }
    if (event.type === "stage.completed") {
      setAgent(
        event.agent,
        event.result?.error ? "failed" : "completed",
        event.cached
          ? "Restored checkpoint"
          : event.result?.error
            ? "Unavailable"
            : "Completed",
      );
      if (event.agent === "video" && event.result) {
        const value = event.result;
        $("#workflow-coverage").textContent =
          `${value.transcriptSegments} stored transcript segments · ${value.selectedChunks}/${value.totalChunks} evidence chunks selected. ${value.coverage.description || ""}`;
        if (value.indexError)
          $("#workflow-coverage").append(
            ` Vector retrieval unavailable: ${value.indexError}`,
          );
      } else if (event.agent !== "response" && event.result)
        resultCards(event.agent, event.result);
      if (event.agent === "response" && event.result) {
        $("#workflow-answer").setAttribute("aria-busy", "false");
        answer = event.result.answer;
        if (frameRequest) {
          cancelAnimationFrame(frameRequest);
          frameRequest = null;
        }
        $("#workflow-answer").hidden = false;
        renderCitedAnswer(event.result);
        showCitations(event.result.citations);
      }
    }
    if (event.type === "answer.delta") {
      answer += event.text;
      if (!frameRequest) frameRequest = requestAnimationFrame(renderAnswer);
    }
    if (["run.completed", "run.failed", "run.cancelled"].includes(event.type)) {
      $("#workflow-delete").disabled = false;
      $("#workflow-answer").setAttribute("aria-busy", "false");
      for (const card of root.querySelectorAll(
        '#workflow-graph [data-state="running"]',
      )) {
        setAgent(
          card.dataset.agent,
          event.status || "failed",
          event.type === "run.cancelled"
            ? "Cancelled"
            : event.type === "run.failed"
              ? "Failed"
              : "Completed",
        );
      }
      $("#workflow-cancel").disabled = true;
      $("#workflow-resume").disabled = event.type !== "run.failed";
    }
  };
  const history = async () => {
    const runs = await client.json(
      `/runs?videoId=${encodeURIComponent(videoId)}`,
    );
    const select = $("#workflow-history");
    select.replaceChildren(new Option("Choose a saved run", ""));
    for (const run of runs)
      select.add(
        new Option(
          `${new Date(run.updated * 1000).toLocaleString()} · ${run.status}`,
          run.id,
        ),
      );
    if (runId) select.value = runId;
    return runs;
  };
  const follow = async (id) => {
    streaming?.abort();
    const subscription = new AbortController();
    streaming = subscription;
    if (frameRequest) {
      cancelAnimationFrame(frameRequest);
      frameRequest = null;
    }
    runId = id;
    answer = "";
    $("#workflow-events").replaceChildren();
    $("#workflow-findings").replaceChildren();
    $("#workflow-answer").replaceChildren();
    showCitations([]);
    let saved;
    try {
      saved = await client.json(`/runs/${id}`, { signal: subscription.signal });
    } catch (error) {
      if (error.status !== 404) throw error;
      if (streaming !== subscription || subscription.signal.aborted) return;
      runId = null;
      graph.setPlan([]);
      $("#workflow-export").disabled = $("#workflow-delete").disabled = true;
      $("#workflow-cancel").disabled = $("#workflow-resume").disabled = true;
      await history();
      status(
        "This saved run was removed or expired. Choose another run or start a new analysis.",
      );
      return;
    }
    if (subscription.signal.aborted || streaming !== subscription) return;
    graph.setPlan(saved.plan || Object.keys(agents));
    for (const name of Object.keys(agents)) {
      const selected = !saved.plan || saved.plan.includes(name);
      setAgent(
        name,
        selected ? "waiting" : "inactive",
        selected ? "Waiting" : "Not requested",
      );
    }
    $("#workflow-export").disabled = false;
    $("#workflow-delete").disabled = ["running", "queued"].includes(
      saved.status,
    );
    $("#workflow-cancel").disabled = false;
    const record = await client.stream(
      id,
      0,
      async (event) => {
        if (streaming === subscription && !subscription.signal.aborted)
          await applyEvent(event);
      },
      subscription.signal,
      (connection) => {
        if (streaming !== subscription || subscription.signal.aborted) return;
        graph.setConnected(connection === "connected");
        $(".workflow-graph-shell").dataset.connection = connection;
        $("#workflow-connection").textContent =
          connection === "connected"
            ? "Local workflow service connected"
            : "Reconnecting to local workflow service";
        if (connection === "reconnecting")
          status("Connection interrupted. Reconnecting to the saved workflow.");
      },
    );
    if (subscription.signal.aborted || streaming !== subscription) return;
    if (record) {
      if (record.status === "interrupted") {
        for (const card of root.querySelectorAll(
          '#workflow-graph [data-state="running"]',
        ))
          setAgent(
            card.dataset.agent,
            "interrupted",
            "Interrupted; checkpoint retained",
          );
      }
      $("#workflow-resume").disabled = !["interrupted", "failed"].includes(
        record.status,
      );
      $("#workflow-cancel").disabled = true;
      status(
        record.status === "interrupted"
          ? "Service restarted. Resume uses saved stage checkpoints."
          : `Workflow ${record.status}`,
      );
      await history();
    }
  };
  const connectService = async () => {
    status("Connecting to the local workflow service…");
    await client.connect();
    const settings = await api("SETTINGS");
    if (
      settings.privacy?.cloud === false ||
      settings.privacy?.youtube === false
    )
      throw new Error("Enable YouTube and Cloud AI access in Settings.");
    await client.json("/access", {
      method: "POST",
      body: { youtube: true, cloud: true },
    });
    await client.json("/credentials", {
      method: "POST",
      body: {
        groq: settings.apiKey || "",
        model: settings.model || "openai/gpt-oss-120b",
        youtube: $("#workflow-youtube-key").value.trim(),
        ...($("#workflow-wikimedia-agent").value.trim()
          ? { wikimediaUserAgent: $("#workflow-wikimedia-agent").value.trim() }
          : {}),
        ...($("#workflow-wikimedia-token").value.trim()
          ? { wikimediaToken: $("#workflow-wikimedia-token").value.trim() }
          : {}),
      },
    });
    $("#workflow-youtube-key").value = "";
    $("#workflow-wikimedia-token").value = "";
    connected = true;
    await chrome.storage.local.set({ workflowServiceConnected: true });
    $(".workflow-config").open = false;
    $("#workflow-connection").textContent = "Local workflow service connected";
    const runs = await history();
    const latest = runs[0];
    if (latest)
      follow(latest.id).catch((error) => {
        if (error.name !== "AbortError" && !streaming.signal.aborted)
          status(error.message);
      });
    status("Ready. Choose Analyze saved evidence to start the workflow.");
  };
  $("#workflow-connect").onclick = guard(connectService);
  const launch = async (mode) => {
    if (launching) return;
    launching = true;
    try {
      if (!connected) await connectService();
      const settings = await api("SETTINGS");
      if (
        settings.privacy?.cloud === false ||
        settings.privacy?.youtube === false
      )
        throw new Error("YouTube or Cloud AI access is off.");
      // Refresh memory-only credentials after a service restart.
      await client.json("/credentials", {
        method: "POST",
        body: {
          groq: settings.apiKey || "",
          model: settings.model || "openai/gpt-oss-120b",
        },
      });
      const source = await api("AGENT_EVIDENCE", { videoId });
      status("Starting workflow with the saved video evidence…");
      const value = await client.json("/runs", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: {
          videoId,
          ...source,
          ocr: [...source.ocr, ...storyboardOCR],
          mode,
          question: mode === "chat" ? $("#workflow-question").value.trim() : "",
          language: $("#workflow-language").value,
          semantic: $("#workflow-semantic").checked,
          nli: $("#workflow-nli").checked,
          relatedTranscripts: $("#workflow-related-transcripts").checked,
        },
      });
      follow(value.runId).catch((error) => {
        if (error.name !== "AbortError" && !streaming.signal.aborted)
          status(error.message);
      });
    } finally {
      launching = false;
    }
  };
  $("#workflow-start").onclick = guard(() => launch($("#workflow-mode").value));
  $("#workflow-ask").onclick = guard(() => {
    if (!$("#workflow-question").value.trim())
      throw new Error("Enter a question first.");
    return launch("chat");
  });
  for (const button of root.querySelectorAll("[data-analysis]"))
    button.onclick = guard(() => launch(button.dataset.analysis));
  $("#workflow-resume").onclick = guard(async () => {
    const settings = await api("SETTINGS");
    if (
      settings.privacy?.cloud === false ||
      settings.privacy?.youtube === false
    )
      throw new Error("YouTube or Cloud AI access is off.");
    await client.json("/credentials", {
      method: "POST",
      body: {
        groq: settings.apiKey || "",
        model: settings.model || "openai/gpt-oss-120b",
      },
    });
    await client.json(`/runs/${runId}/resume`, { method: "POST" });
    follow(runId).catch((error) => {
      if (error.name !== "AbortError") status(error.message);
    });
  });
  $("#workflow-cancel").onclick = guard(() =>
    client.json(`/runs/${runId}/cancel`, { method: "POST" }),
  );
  $("#workflow-history").onchange = guard(() =>
    $("#workflow-history").value
      ? follow($("#workflow-history").value)
      : undefined,
  );
  $("#workflow-delete").onclick = guard(async () => {
    await client.json(`/runs/${runId}`, { method: "DELETE" });
    streaming?.abort();
    runId = null;
    $("#workflow-export").disabled = $("#workflow-delete").disabled = true;
    await history();
    status("Saved run deleted.");
  });
  $("#workflow-export").onclick = guard(async () => {
    const record = await client.json(`/runs/${runId}`);
    record.events = [];
    let after = 0;
    do {
      const page = await client.json(`/runs/${runId}/audit?after=${after}`);
      record.events.push(...page.events);
      after = page.nextAfter;
      if (record.events.length >= 5000 && after !== null) {
        record.eventExportLimit = {
          nextAfter: after,
          message:
            "Export capped at 5000 events; remaining records are available through the audit endpoint",
        };
        break;
      }
    } while (after !== null);
    const blob = new Blob([JSON.stringify(record, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = element("a");
    link.href = url;
    link.download = `ytmind-${runId}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $("#workflow-storyboard").onclick = guard(async () => {
    if (!connected) throw new Error("Connect the local service first.");
    const button = $("#workflow-storyboard");
    button.disabled = true;
    try {
      const spec = await api("AGENT_STORYBOARD", { tabId, videoId }).catch(
        () => ({ spec: "", duration: 0 }),
      );
      $("#workflow-storyboard-status").textContent =
        "Local service is extracting and reading storyboard thumbnails...";
      let result = await client.json("/storyboards", {
        method: "POST",
        body: spec,
      });
      if (!result.samples)
        result = await client.json("/visual-text", {
          method: "POST",
          body: await api("AGENT_FRAME", { tabId, videoId }),
        });
      storyboardOCR = (result.rows || []).map(({ startTime, text }) => ({
        startTime,
        text,
      }));
      $("#workflow-storyboard-status").textContent =
        `${storyboardOCR.length}/${result.samples} readable visual samples ready for the next analysis. Visual coverage remains sampled.`;
    } finally {
      button.disabled = false;
    }
  });
  const tabs = [...root.querySelectorAll("[data-workflow-tab]")];
  const selectTab = (selected) => {
    for (const button of tabs) {
      const active = button === selected;
      button.setAttribute("aria-selected", String(active));
      button.tabIndex = active ? 0 : -1;
      $(`#workflow-${button.dataset.workflowTab}`).hidden = !active;
    }
    reveal($(`#workflow-${selected.dataset.workflowTab}`));
  };
  for (const [index, button] of tabs.entries()) {
    button.onclick = () => selectTab(button);
    button.onkeydown = (event) => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
        return;
      event.preventDefault();
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? tabs.length - 1
            : (index + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) %
              tabs.length;
      selectTab(tabs[next]);
      tabs[next].focus();
    };
  }
  let automaticTimer;
  let automaticStopped = false;
  let automaticChecks = 0;
  const automaticallyStart = async () => {
    if (automaticStopped || launching || runId) return;
    try {
      const settings = await api("SETTINGS");
      if (settings.privacy?.youtube === false || settings.privacy?.cloud === false || !settings.apiKey) {
        status("Automatic analysis needs YouTube access, Cloud AI and an API key in Settings.");
        return;
      }
      if (!connected) await connectService();
      if (runId || automaticStopped) return;
      const source = await api("AGENT_EVIDENCE", { videoId });
      if (!(source.transcript?.length || source.ocr?.length)) {
        status("Waiting for video captions or readable frames…");
        if (++automaticChecks < 30)
          automaticTimer = setTimeout(automaticallyStart, 2000);
        else status("No video evidence available yet. Import a transcript in Study tools, then retry analysis.");
        return;
      }
      await launch("summary");
    } catch (error) {
      status(`Automatic analysis paused: ${error.message}`);
      $(".workflow-config").open = true;
    }
  };
  automaticTimer = setTimeout(automaticallyStart, 0);
  window.addEventListener("pagehide", () => {
    automaticStopped = true;
    clearTimeout(automaticTimer);
    graph.dispose();
    streaming?.abort();
    if (frameRequest) cancelAnimationFrame(frameRequest);
  });
}
