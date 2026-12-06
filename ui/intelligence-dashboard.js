/** Lightweight dashboard over the local durable runtime.
 * DOM and event history are bounded. Models, retrieval and execution run outside Chrome.
 */
import { youtubeVideoId } from "../shared/source.js";
import { WorkflowClient } from "../shared/workflow-client.js";
import { dashboardMarkup } from "./workspace/dashboard-layout.js";
import { WorkflowGraph } from "./workflow-graph.js";
import { stackAnswerTables } from "./answer-table.js";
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
const stageDescriptions = {
  source: "Receives the video's captions and any readable frame text from the extension. If the run needs captions, the local service tries to retrieve them.",
  video: "Turns captions and frame text into timestamped evidence. It samples across the timeline for Full Review and summaries, or ranks evidence by relevance for questions. Semantic search can use the local Chroma index.",
  entities: "Extracts names from the selected evidence and checks the quoted mentions. It searches Wikipedia and Wikidata for possible matches and records whether a match is uncertain.",
  claims: "Extracts factual statements with supporting video timestamps and retrieves reference passages. If the local claim model is enabled, it scores whether the passages support or contradict each claim.",
  related: "Uses the selected evidence to form a YouTube search query. It retrieves related video metadata and, when requested and available, compares excerpts from their captions.",
  language: "Reviews exact excerpts for language and context, retaining the surrounding meaning and the timestamp for each finding.",
  response: "Sends the selected evidence and available stage results to Groq. The local service streams the answer and checks that every numbered citation points to a supplied excerpt.",
};
const displayText = (text) => String(text).replace(/(?:〔|\[)\s*اصل متن\s*(?:〕|\])|[\u0900-\u097f]+(?:[ \t]+[\u0900-\u097f]+)*/g, "[English wording unavailable]");
const entityName = (entity) => entity?.displayName || entity?.resolved?.title ||
  (/[\u0900-\u097f]/.test(entity?.name || "") ? "Name needs verification" : entity?.name);
const element = (tag, text) => {
  const item = document.createElement(tag);
  if (text !== undefined) item.textContent = displayText(text);
  return item;
};
const timestampText = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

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
  let threadId = "";
  let threadRuns = [];
  const $ = (query) => root.querySelector(query);
  root.innerHTML = dashboardMarkup;
  const snapshotsKey = `speakerSnapshots:${videoId}`;
  const loadedSnapshots = chrome.storage.local.get(snapshotsKey).then(
    (data) => Array.isArray(data[snapshotsKey]) ? data[snapshotsKey] : [],
  );
  let snapshots = [];
  const renderSnapshots = () => {
    $("#workflow-speaker-capture").disabled = snapshots.length >= 8;
    $("#workflow-speaker-update").disabled = !snapshots.length;
    $("#workflow-speaker-list").replaceChildren(...snapshots.map((snapshot) => {
      const card = element("article");
      const image = element("img");
      image.src = snapshot.image;
      image.alt = snapshot.name ? `Video frame labeled ${snapshot.name}` : "Video frame with an unnamed speaker";
      image.tabIndex = 0;
      image.setAttribute("role", "button");
      image.setAttribute("aria-label", `${image.alt}. Select a nameplate with the pointer or arrow keys.`);
      let position;
      image.addEventListener("keydown", (event) => {
        const delta = { ArrowLeft: [-.12, 0], ArrowRight: [.12, 0], ArrowUp: [0, -.05], ArrowDown: [0, .05] }[event.key];
        if (!delta && event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        const { x, y } = position || { x: .5, y: .78 };
        const [dx, dy] = delta || [0, 0];
        position = { x: Math.min(1, Math.max(0, x + dx)), y: Math.min(1, Math.max(0, y + dy)) };
        suggestion.textContent = `Nameplate selection: ${Math.round(position.x * 100)}% across, ${Math.round(position.y * 100)}% down.`;
      });
      image.addEventListener("click", (event) => {
        const box = image.getBoundingClientRect();
        const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        const x = (event.clientX - box.left - (box.width - width) / 2) / width;
        const y = (event.clientY - box.top - (box.height - height) / 2) / height;
        if (x >= 0 && x <= 1 && y >= 0 && y <= 1) {
          position = { x, y };
          suggestion.textContent = "Nameplate selected. Choose Suggest name to read it.";
        }
      });
      const seconds = Math.floor(snapshot.timestamp);
      const source = element("p", `Video at ${timestampText(seconds)}`);
      const form = element("form");
      const label = element("label", "Speaker name");
      const name = element("input");
      name.type = "text";
      name.maxLength = 100;
      name.value = snapshot.name;
      label.append(name);
      const save = element("button", "Save name");
      const suggest = element("button", "Suggest name");
      suggest.type = "button";
      const suggestion = element("p");
      suggestion.setAttribute("role", "status");
      suggest.onclick = guard(async () => {
        suggest.disabled = true;
        try {
          if (!connected) await connectService();
          const source = await api("AGENT_EVIDENCE", { videoId });
          const frame = { image: snapshot.image, timestamp: snapshot.timestamp };
          const lookup = position ? client.json("/speaker-nameplate", {
            method: "POST", body: { ...frame, ...position },
          }).catch(() => ({ text: "" })) : Promise.resolve({ text: "" });
          const search = client.json("/frame-matches", {
            method: "POST", body: frame,
          }).catch(() => ({ timestamp: snapshot.timestamp, matches: [] }));
          const [{ text: nameplate, candidates = [] }, frameSearch] = await Promise.all([lookup, search]);
          const captions = source.transcript.filter(({ startTime }) =>
            Math.abs(startTime - snapshot.timestamp) <= 25).slice(0, 12).map(({ text }) => text.slice(0, 500));
          const candidate = await client.json("/speaker-suggestion", {
            method: "POST", body: { videoId, title: source.title.slice(0, 500), captions, frameSearch, nameplate },
          }).catch((error) => {
            if (!candidates.length) throw error;
            return {};
          });
          if (candidate.name) {
            name.value = candidate.name;
            suggestion.textContent = `Check before saving. Source: ${displayText(candidate.source)} `;
            const search = element("a", "Cross-check on Google");
            search.href = `https://www.google.com/search?${new URLSearchParams({ q: `${candidate.name} ${source.title.slice(0, 100)}` })}`;
            search.target = "_blank";
            search.rel = "noopener noreferrer";
            suggestion.append(search);
            name.focus();
          } else {
            suggestion.textContent = candidates.length
              ? `Check the OCR before saving. ${candidates.map((item) => `${item.language === "urd" ? "Urdu" : "English"}: ${item.text}${item.confidence < 55 ? " (low confidence)" : ""}`).join(" · ")}`
              : "No explicit speaker credit found. You can enter a verified name.";
          }
        } finally {
          suggest.disabled = false;
        }
      });
      const remove = element("button", "Remove snapshot");
      remove.type = "button";
      form.onsubmit = (event) => {
        event.preventDefault();
        void guard(async () => {
          await updateSnapshots((items) => items.map((item) =>
            item.id === snapshot.id ? { ...item, name: name.value.trim() } : item));
          status("Speaker name saved. Update the summary to use the correction.");
        })();
      };
      remove.onclick = guard(() => updateSnapshots((items) => items.filter((item) => item.id !== snapshot.id)));
      form.append(label, suggest, suggestion, save, remove);
      card.append(image, source, form);
      return card;
    }));
  };
  let snapshotWrite = loadedSnapshots.then((items) => {
    snapshots = items;
    renderSnapshots();
  }).catch((error) => status(error.message));
  const updateSnapshots = (change) => {
    const write = snapshotWrite.then(async () => {
      const next = change(snapshots);
      await chrome.storage.local.set({ [snapshotsKey]: next });
      snapshots = next;
      renderSnapshots();
    });
    snapshotWrite = write.catch(() => {});
    return write;
  };

  const stageDetails = $("#workflow-stage-details");
  const stageEvents = new Map();
  let openStage = null;
  const showStageDetails = () => {
    if (!openStage) return;
    const card = $(`[data-agent="${openStage}"]`);
    $("#workflow-stage-title").textContent = card.querySelector("strong").textContent;
    $("#workflow-stage-status").textContent = card.querySelector("span").textContent;
    $("#workflow-stage-description").textContent = stageDescriptions[openStage];
    const steps = stageEvents.get(openStage) || [];
    $("#workflow-stage-events").replaceChildren(...steps.map(({ text, url }) => {
      const row = element("li");
      if (url && /^https:\/\//.test(url)) {
        const link = element("a", text);
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        row.append(link);
      } else row.textContent = displayText(text);
      return row;
    }));
    $("#workflow-stage-empty").hidden = steps.length > 0;
  };
  const closeStageDetails = (restoreFocus) => {
    const button = openStage && $(`[data-agent="${openStage}"] .workflow-stage-toggle`);
    button?.setAttribute("aria-expanded", "false");
    openStage = null;
    stageDetails.hidden = true;
    if (restoreFocus) button?.focus();
  };
  $("#workflow-stage-close").onclick = () => closeStageDetails(true);
  stageDetails.onkeydown = (event) => {
    if (event.key === "Escape") closeStageDetails(true);
  };
  for (const [id, name] of Object.entries({ source: "YouTube source", ...agents })) {
    const card = element("article");
    card.dataset.agent = id;
    card.dataset.state = "waiting";
    if (id === "source") card.className = "workflow-origin";
    const button = element("button");
    button.type = "button";
    button.className = "workflow-stage-toggle";
    button.setAttribute("aria-controls", stageDetails.id);
    button.setAttribute("aria-expanded", "false");
    button.append(element("strong", name), element("span", id === "source" ? "Waiting for evidence" : "Waiting"));
    button.onclick = () => {
      if (openStage === id) {
        closeStageDetails(true);
        return;
      }
      closeStageDetails(false);
      openStage = id;
      button.setAttribute("aria-expanded", "true");
      stageDetails.hidden = false;
      showStageDetails();
      $("#workflow-stage-title").focus();
    };
    card.append(button);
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
      const message = error instanceof TypeError
        ? "Cannot reach the local workflow service. Start it from the app folder with npm run start:workflow, then choose Reconnect service."
        : error.message || "Local service unavailable";
      if (error instanceof TypeError || [401, 403, 426].includes(error.status)) {
        $("#workflow-connection").textContent = "Local service disconnected";
        connected = false;
      }
      status(message);
    }
  };
  const setAgent = (id, state, text) => {
    const card = $(`[data-agent="${id}"]`);
    if (!card) return;
    card.dataset.state = state;
    card.querySelector("span").textContent = text;
    if (openStage === id) showStageDetails();
    graph.schedule();
  };
  const renderAnswer = () => {
    frameRequest = null;
    const target = $("#workflow-answer");
    target.hidden = false;
    // Streaming stays plain text. Markdown is rendered once at completion.
    target.textContent = displayText(answer);
  };
  const citationTitle = (citation) => citation.sourceTitle ||
    (!citation.videoId || citation.videoId === videoId ? document.querySelector("#source")?.textContent : "") ||
    (citation.sourceKind === "ocr" ? "Video frame" : "Video captions");
  const showPreview = (excerpts = []) => {
    if (!excerpts.length) return;
    const target = $("#workflow-preview");
    const list = element("ul");
    for (const excerpt of excerpts.slice(0, 5)) {
      const item = element("li");
      item.append(element("strong", citationTitle(excerpt)), element("p", excerpt.text));
      list.append(item);
    }
    target.replaceChildren(
      element("h3", "Preliminary answer"),
      element("p", "These saved excerpts are available now. The full answer will follow when Groq is available."),
      list,
    );
    target.hidden = false;
  };
  const showCitations = (citations) => {
    const target = $("#workflow-citations");
    target.replaceChildren();
    if ((citations?.length || 0) > 6) {
      target.tabIndex = 0;
      target.setAttribute("role", "region");
      target.setAttribute("aria-label", "Cited video excerpts");
    } else {
      target.removeAttribute("tabindex");
      target.removeAttribute("role");
      target.removeAttribute("aria-label");
    }
    if (!citations?.length)
      target.append(element("p", "No timestamped references in this result yet."));
    for (const item of citations || []) {
      const link = element(
        "a",
        `${citationTitle(item)} · ${timestampText(item.startTime)}`,
      );
      link.href = item.sourceUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      const card = element("article");
      card.append(link, element("p", item.text));
      $("#workflow-citations").append(card);
    }
  };
  const renderSelectedSources = (evidence = []) => {
    const details = $("#workflow-selected-sources");
    const list = details.querySelector("ol");
    const excerpts = evidence.slice(0, 32);
    list.replaceChildren(...excerpts.map((item) => {
      const row = element("li");
      const start = Math.floor(item.startTime);
      const label = `${Math.floor(start / 60)}:${String(start % 60).padStart(2, "0")} · ${item.sourceKind}`;
      row.append(element("strong", label), element("p", item.text));
      return row;
    }));
    details.hidden = !excerpts.length;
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
    const references = new Map((result.citations || []).map((item) => [item.citation, item]));
    const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    while (walker.nextNode()) {
      textNodes.push(walker.currentNode);
    }
    for (const node of textNodes) {
      const text = displayText(node.textContent);
      if (node.parentElement.closest("a,pre,code")) {
        node.textContent = text;
        continue;
      }
      const fragment = document.createDocumentFragment();
      let offset = 0;
      for (const match of text.matchAll(/\[E\d+\]/g)) {
        fragment.append(text.slice(offset, match.index));
        const source = references.get(match[0]);
        const badge = element("span", source ? citationTitle(source) : "Unverified reference");
        badge.className = "workflow-source-badge";
        badge.title = badge.textContent;
        fragment.append(badge);
        offset = match.index + match[0].length;
      }
      if (offset) {
        fragment.append(text.slice(offset));
        node.replaceWith(fragment);
      } else node.textContent = text;
    }
    for (const link of target.querySelectorAll("a[href]")) {
      if (youtubeVideoId(link.href) && new URL(link.href).searchParams.has("t"))
        link.replaceWith(document.createTextNode(link.textContent));
    }
    stackAnswerTables(target);
    if (result.invalidCitations?.length)
      target.append(
        element(
          "p",
          "Some answer references could not be matched to stored evidence. Review the cited sources before relying on those statements.",
        ),
      );
  };
  const showStageRetries = (record) => {
    if (record.status !== "completed") return;
    for (const agent of ["entities", "claims", "related", "language"]) {
      if (!record.artifacts?.[agent]?.error) continue;
      const card = $(`[data-agent="${agent}"]`);
      const button = element("button", "Retry stage");
      button.className = "workflow-stage-retry";
      button.type = "button";
      button.setAttribute("aria-label", `Retry ${agents[agent]}`);
      button.onclick = guard(async () => {
        const id = runId;
        await client.json(`/runs/${id}/stages/${agent}/retry`, { method: "POST" });
        await follow(id);
      });
      card.append(button);
    }
  };
  const resultCards = (agent, result) => {
    if (agent === "claims") {
      const report = $("#workflow-claim-report");
      const cards = $("#workflow-claim-cards");
      const claims = result.claims || [];
      report.hidden = false;
      report.querySelector("summary").textContent = `Claim Evidence Report · ${claims.length} checked`;
      cards.replaceChildren();
      if (!claims.length) {
        cards.append(element("p", result.error || "No complete factual claims were verified in the supplied excerpts."));
      }
      for (const claim of claims) {
        const card = element("article");
        card.dir = "auto";
        const statusLabel = (value) => ({
          SUPPORTED: "Supported",
          CONTRADICTED: "Contradicted",
          DISPUTED: "Disputed",
          INSUFFICIENT_EVIDENCE: "Insufficient evidence",
        })[value] || "Not assessed";
        const translated = /[\u0600-\u06ff\u0900-\u097f]/.test(claim.quote || "");
        card.append(element("h3", translated ? claim.englishQuote || "Claim in original source" : claim.claim || claim.name));
        const verdict = element("p", `Evidence status: ${statusLabel(claim.verdict)}`);
        verdict.className = "workflow-source-badge";
        card.append(verdict);
        if (Number.isFinite(claim.timestamp))
          card.append(element("p", `Video time: ${timestampText(claim.timestamp)}`));
        if (claim.quote)
          card.append(element("h4", translated ? "English translation" : "Original excerpt"),
            element("blockquote", translated ? claim.englishQuote || "English translation unavailable for this saved claim." : claim.quote));
        const sources = (claim.evidence || []).filter((source) => /^https:\/\//.test(source.url || ""));
        card.append(element("h4", "Written references"));
        if (!sources.length) card.append(element("p", "No written references retrieved."));
        for (const source of sources) {
          const entry = element("div");
          const link = element("a", source.title || source.url);
          link.href = source.url;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          const score = source.nliScores;
          const assessment = score?.entailment >= .8 && score?.contradiction >= .8 ? "Disputed" :
            score?.entailment >= .8 ? "Supports the claim" :
            score?.contradiction >= .8 ? "Contradicts the claim" :
            score ? "Inconclusive" : "Retrieved, not assessed";
          entry.append(link, element("p", assessment));
          card.append(entry);
        }
        for (const limitation of claim.limitations || []) card.append(element("p", limitation));
        cards.append(card);
      }
      return;
    }
    const target = $("#workflow-findings");
    target.querySelector(`[data-result="${agent}"]`)?.remove();
    const section = element("section");
    section.dataset.result = agent;
    section.append(element("h3", agents[agent]));
    if (agent === "language" && result.captionScripts?.length)
      section.append(element("p", `Caption script: ${result.captionScripts.join(", ")}. Script alone does not establish the spoken language.`));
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
        element("strong", agent === "entities" ? entityName(item) : item.name || item.claim || item.title),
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
        card.append(element("p", `Video evidence · ${timestampText(item.timestamp)}`));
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
    if (event.type === "entity.resolved" && event.entity)
      event = { ...event, detail: `Entity mention found: ${entityName(event.entity) || "Name needs verification"}` };
    if (event.type === "claim.assessed" && event.claim?.englishQuote)
      event = { ...event, detail: `${event.claim.verdict}: ${event.claim.englishQuote}` };
    if (event.type === "answer.preview") showPreview(event.result?.citations);
    if (event.type !== "answer.delta") {
      const stage = event.agent || (event.type === "run.created" ? "source" : null);
      if (stageDescriptions[stage] && event.detail) {
        const steps = stageEvents.get(stage) || [];
        if (stage === "related" && event.type === "stage.completed" && event.result?.query &&
            !steps.some((step) => step.kind === "research.query")) {
          steps.push({ kind: "research.query", text: `YouTube search query: ${event.result.query}` });
          for (const video of event.result.videos || [])
            steps.push({ text: `${video.title} · ${video.evidenceStatus || "Video metadata retrieved"}`, url: video.url });
        }
        stageEvents.set(stage, [...steps.slice(-23), { kind: event.type, text: event.detail, url: event.url }]);
        if (openStage === stage) showStageDetails();
      }
      const list = $("#workflow-events");
      const pinned = list.scrollHeight - list.scrollTop - list.clientHeight < 32;
      const item = element("li");
      item.dataset.kind = event.type;
      const date = new Date(event.at);
      const timestamp = element("time", date.toLocaleTimeString());
      if (Number.isFinite(date.getTime())) timestamp.dateTime = date.toISOString();
      const label = event.type.split(".").join(" ");
      const badge = element("small", event.agent ? `${agents[event.agent] || event.agent} · ${label}` : label);
      item.append(timestamp, badge, element("p", event.detail));
      list.append(item);
      while (list.children.length > 150) list.firstElementChild.remove();
      if (pinned) list.scrollTop = list.scrollHeight;
      status(event.detail);
    }
    if (event.type === "run.created")
      setAgent("source", "running", "Evidence submitted to local service");
    if (event.status) $("#workflow-stream-state").textContent = event.status.replaceAll("_", " ");
    if (event.status === "running")
      $("#workflow-pause").disabled = false;
    if (event.status === "waiting_for_input")
      setAgent("source", "interrupted", "Waiting for video evidence");
    if (event.type === "stage.completed" && event.agent === "video")
      setAgent("source", "completed", "Evidence prepared for analysis");
    if (event.type === "stage.started")
      setAgent(event.agent, "running", "Running");
    if (event.type === "stage.started" && event.agent === "response") {
      answer = "";
      $("#workflow-answer").replaceChildren();
      $("#workflow-answer").setAttribute("aria-busy", "true");
    }
    if (event.type === "stage.failed")
      setAgent(event.agent, "failed", event.detail);
    if (event.type === "stage.paused")
      setAgent(event.agent, "interrupted", "Waiting for Groq cooldown");
    if (event.status === "paused" && event.retryAt) {
      $("#workflow-pause").disabled = true;
      $("#workflow-resume").disabled = true;
      $("#workflow-cancel").disabled = false;
      $("#workflow-answer").setAttribute("aria-busy", "false");
    }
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
        renderSelectedSources(value.evidence);
        $("#workflow-coverage").textContent =
          `${value.transcriptSegments} stored transcript segments · ${value.selectedChunks}/${value.totalChunks} evidence chunks selected. ${value.coverage.description || ""}`;
        const revision = $("#workflow-source-revision");
        if (value.sourceRevision) {
          revision.hidden = false;
          revision.textContent = `Source revision ${value.sourceRevision} · ${event.cached ? "Restored" : "Prepared"} ${new Date(value.preparedAt * 1000).toLocaleString()} · ${value.visualSamples} readable frame samples`;
        }
        if (value.indexError)
          $("#workflow-coverage").append(
            ` Vector retrieval unavailable: ${value.indexError}`,
          );
      } else if (event.agent !== "response" && event.result)
        resultCards(event.agent, event.result);
      if (event.agent === "response" && event.result) {
        $("#workflow-preview").hidden = true;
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
              ? event.detail || "Failed"
              : "Completed",
        );
      }
      $("#workflow-cancel").disabled = true;
      $("#workflow-resume").disabled = !["run.failed", "run.status_changed"].includes(event.type);
    }
  };
  const renderThread = () => {
    const threads = $("#workflow-thread");
    threads.replaceChildren(new Option("New conversation", ""));
    const groups = new Map();
    for (const run of [...threadRuns].reverse())
      if (run.threadId && !groups.has(run.threadId))
        groups.set(run.threadId, run.question);
    for (const [id, question] of groups)
      threads.add(new Option(question.slice(0, 65), id));
    threads.value = threadId;
    const list = $("#workflow-turns");
    list.replaceChildren();
    const turns = threadRuns.filter((run) => threadId && run.threadId === threadId);
    for (const run of turns.reverse()) {
      const item = element("li");
      const button = element("button", run.question);
      button.type = "button";
      button.onclick = guard(() => follow(run.id));
      item.append(button);
      list.append(item);
    }
    list.hidden = !turns.length;
  };
  $("#workflow-thread").onchange = guard(async () => {
    threadId = $("#workflow-thread").value;
    renderThread();
    const latest = threadRuns.find((run) => run.threadId === threadId);
    if (latest) await follow(latest.id);
  });
  $("#workflow-new-thread").onclick = () => {
    threadId = "";
    $("#workflow-question").value = "";
    renderThread();
    $("#workflow-question").focus();
  };
  const history = async () => {
    const runs = await client.json(
      `/runs?videoId=${encodeURIComponent(videoId)}`,
    );
    threadRuns = runs;
    renderThread();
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
  const followBrowserEvidence = (id, subscription) => {
    let timer;
    let attachedTab;
    const stopped = () => subscription.signal.aborted || streaming !== subscription;
    const check = async () => {
      if (stopped()) return;
      try {
        const settings = await api("SETTINGS");
        if (stopped() || !settings.privacy?.youtube || !settings.privacy?.cloud) return;
        const tabs = await chrome.tabs.query({ url: "https://www.youtube.com/*" });
        const sourceTab = tabs.find((tab) => !tab.incognito && youtubeVideoId(tab.url) === videoId);
        if (sourceTab && attachedTab !== sourceTab.id && !stopped()) {
          await api("CONNECT_VIDEO", { tabId: sourceTab.id });
          attachedTab = sourceTab.id;
        }
        if (!sourceTab) attachedTab = undefined;
        const source = await api("AGENT_EVIDENCE", { videoId });
        if (stopped()) return;
        if (source.transcript.length || source.ocr.length) {
          const current = await client.json(`/runs/${id}`, { signal: subscription.signal });
          if (current.status !== "waiting_for_input" || stopped()) return;
          await client.json(`/runs/${id}/supply`, {
            method: "POST",
            body: { videoId, ...source },
            signal: subscription.signal,
          });
          if (!stopped()) await follow(id);
          return;
        }
      } catch (error) {
        if (stopped() || [403, 404].includes(error.status)) return;
      }
      if (!stopped()) timer = setTimeout(check, 5000);
    };
    timer = setTimeout(check, 2500);
    subscription.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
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
    closeStageDetails(false);
    stageEvents.clear();
    $("#workflow-events").replaceChildren();
    $("#workflow-source-revision").hidden = true;
    $("#workflow-answer").hidden = true;
    $("#workflow-preview").hidden = true;
    $("#workflow-stream-state").textContent = "Loading";
    setAgent("source", "waiting", "Waiting for evidence");
    $("#workflow-findings").replaceChildren();
    $("#workflow-claim-report").hidden = true;
    $("#workflow-claim-cards").replaceChildren();
    $("#workflow-answer").replaceChildren();
    showCitations([]);
    renderSelectedSources();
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
    if (saved.retryAt) showPreview(saved.artifacts?.preview?.citations || saved.artifacts?.video?.evidence);
    if (saved.request?.mode === "chat" && saved.request.threadId) {
      threadId = saved.request.threadId;
      renderThread();
    }
    graph.setPlan(saved.plan || Object.keys(agents));
    for (const name of Object.keys(agents)) {
      $(`[data-agent="${name}"] .workflow-stage-retry`)?.remove();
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
    $("#workflow-pause").disabled = !["queued", "running"].includes(saved.status);
    $("#workflow-cancel").disabled = !["queued", "running", "waiting_for_input", "paused"].includes(saved.status);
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
        $("#workflow-stream-state").textContent = connection === "connected" ? "Receiving events" : "Reconnecting";
        if (connection === "reconnecting")
          status("Connection interrupted. Reconnecting to the saved workflow.");
      },
    );
    if (subscription.signal.aborted || streaming !== subscription) return;
    if (record) {
      $("#workflow-stream-state").textContent = record.status.replaceAll("_", " ");
      if (["interrupted", "paused", "waiting_for_input"].includes(record.status)) {
        for (const card of root.querySelectorAll(
          '#workflow-graph [data-state="running"]',
        ))
          setAgent(
            card.dataset.agent,
            "interrupted",
            record.status === "waiting_for_input" ? "Waiting for video evidence" : "Checkpoint retained",
          );
      }
      $("#workflow-resume").disabled = !["interrupted", "failed", "waiting_for_input", "paused"].includes(
        record.status,
      );
      $("#workflow-pause").disabled = true;
      $("#workflow-cancel").disabled = !["waiting_for_input", "paused"].includes(record.status);
      $("#workflow-delete").disabled = false;
      $("#workflow-resume").textContent = record.status === "waiting_for_input" ? "Supply saved evidence" : "Resume workflow";
      status(
        record.status === "interrupted"
          ? "Service restarted. Resume uses saved stage checkpoints."
          : `Workflow ${record.status}`,
      );
      showStageRetries(record);
      await history();
      if (record.status === "waiting_for_input" && !subscription.signal.aborted)
        followBrowserEvidence(id, subscription);
    }
  };
  let connecting;
  const connectService = () => connecting ??= connectWorkflow().finally(() => {
    connecting = null;
  });
  const connectWorkflow = async () => {
    status("Connecting to the local workflow service…");
    const settings = await api("SETTINGS");
    if (
      settings.privacy?.cloud === false ||
      settings.privacy?.youtube === false
    )
      throw new Error("Enable YouTube and Cloud AI access in Settings.");
    const signal = AbortSignal.timeout(5000);
    await client.connect(signal);
    await client.json("/access", {
      method: "POST",
      body: { youtube: true, cloud: true },
      signal,
    });
    connected = true;
    await chrome.storage.local.set({ workflowServiceConnected: true });
    $(".workflow-config").open = false;
    $("#workflow-connection").textContent = "Local workflow service connected";
    const runs = await history();
    const latest = runs.find((run) => ["summary", "full"].includes(run.mode));
    const legacy = !latest && runs[0] && !runs[0].mode ? runs[0] : null;
    const saved = !runId && (latest || (legacy && ["summary", "full"].includes(
      (await client.json(`/runs/${legacy.id}`, { signal: AbortSignal.timeout(5000) })).request?.mode) && legacy));
    if (saved)
      follow(saved.id).catch((error) => {
        if (error.name !== "AbortError" && !streaming.signal.aborted)
          status(error.message);
      });
    status("Ready. Choose Analyze saved evidence to start the workflow.");
  };
  $("#workflow-connect").onclick = guard(connectService);
  $("#workflow-reconnect").onclick = guard(connectService);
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
      if (mode === "chat") threadId ||= crypto.randomUUID();
      const source = await api("AGENT_EVIDENCE", { videoId });
      await snapshotWrite;
      const speakerLabels = snapshots.filter(({ name }) => name).map(({ name, timestamp }) => ({ name, timestamp }));
      let frameSearch;
      let liveOCR = [];
      if (["full", "entities", "interviews"].includes(mode) && !source.ocr.length && !storyboardOCR.length) {
        try {
          status("Reading visible text from the current video frame…");
          const frame = await api("AGENT_FRAME", { tabId, videoId, nameplate: true });
          const scanned = await client.json("/visual-text", {
            method: "POST", body: frame, signal: AbortSignal.timeout(8000),
          });
          liveOCR = (scanned.rows || []).filter(({ confidence }) => confidence >= 55)
            .map(({ text, startTime }) => ({ text, startTime }));
        } catch {}
      }
      if (mode === "interviews") {
        status("Checking the current video frame for matching web pages…");
        try {
          const frame = await api("AGENT_FRAME", { tabId, videoId });
          frameSearch = await client.json("/frame-matches", { method: "POST", body: frame });
        } catch {
          frameSearch = { timestamp: 0, limitation: "Frame search unavailable; checking captions and video credits" };
        }
      }
      status("Starting workflow with the saved video evidence…");
      const value = await client.json("/runs", {
        method: "POST",
        headers: { "Idempotency-Key": crypto.randomUUID() },
        body: {
          videoId,
          ...source,
          ocr: [...source.ocr, ...storyboardOCR, ...liveOCR],
          mode,
          ...(speakerLabels.length ? { speakerLabels } : {}),
          ...(frameSearch ? { frameSearch } : {}),
          ...(mode === "chat" ? { threadId } : {}),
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
  $("#workflow-speaker-capture").onclick = guard(async () => {
    const frame = await api("AGENT_FRAME", { tabId, videoId, nameplate: true });
    if (!frame.image?.startsWith("data:image/jpeg;base64,") || !Number.isFinite(frame.timestamp))
      throw new Error("The video frame could not be captured.");
    await updateSnapshots((items) => items.length >= 8 ? items : [
      ...items, { id: crypto.randomUUID(), ...frame, name: "" },
    ]);
    $("#workflow-speaker-list").lastElementChild?.querySelector("input")?.focus();
  });
  $("#workflow-speaker-update").onclick = guard(() => launch("summary"));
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
    const current = await client.json(`/runs/${runId}`);
    if (current.status === "waiting_for_input") {
      const source = await api("AGENT_EVIDENCE", { videoId });
      await client.json(`/runs/${runId}/supply`, {
        method: "POST",
        body: { videoId, ...source, ocr: [...source.ocr, ...storyboardOCR] },
      });
    } else {
      await client.json(`/runs/${runId}/resume`, { method: "POST" });
    }
    await follow(runId);
  });
  $("#workflow-pause").onclick = guard(() =>
    client.json(`/runs/${runId}/pause`, { method: "POST" }),
  );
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
  let connectionChecks = 0;
  const automaticallyStart = async () => {
    if (automaticStopped || launching || runId) return;
    try {
      const settings = await api("SETTINGS");
      if (settings.privacy?.youtube === false || settings.privacy?.cloud === false) {
        status("Automatic analysis needs YouTube and Cloud AI access.");
        return;
      }
      if (!connected) await connectService();
      connectionChecks = 0;
      if (runId || automaticStopped || settings.autoNotes === false) return;
      const source = await api("AGENT_EVIDENCE", { videoId });
      if (!(source.transcript?.length || source.ocr?.length)) {
        status("Waiting for video captions or readable frames…");
        if (++automaticChecks < 30)
          automaticTimer = setTimeout(automaticallyStart, 2000);
        else status("No video evidence available yet. Import a transcript in Study tools, then retry analysis.");
        return;
      }
      await launch("full");
    } catch (error) {
      if (error instanceof TypeError || error.name === "TimeoutError") {
        connected = false;
        status("Waiting for the local workflow service to start…");
        if (!automaticStopped)
          automaticTimer = setTimeout(automaticallyStart, ++connectionChecks < 12 ? 5000 : 15000);
      } else {
        status(`Automatic analysis paused: ${error.message}`);
      }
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
