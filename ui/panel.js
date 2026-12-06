import { LOCAL_GROQ } from "../shared/groq-transport.js";
import { installChromeAutomation } from './chrome-automation-ui.js';
import { installWorkspaceHub } from "./workspace-hub.js";
import { stackAnswerTables } from "./answer-table.js";
import { openCounterexampleLab } from "./counterexample-ui.js";
import { installPrivacyControls } from "./privacy-ui.js";
import { installBrowserAgent } from "./browser-agent-ui.js";
import { analyzeImage } from "../cv/vision-image.js";
import { createVisualTracker } from "../cv/vision.js";
import {
  visionOverviewHTML,
  visionImageHTML,
  visionDetailsHTML,
} from "./vision-ui.js";
import { pageDetailsMarkdown, pageDetailsExport } from "../shared/page-details.js";
import { readingURL } from "../shared/web-history.js";
import { sourceURL, isYouTubeSite } from "../shared/page-source.js";
import { searchLibrary } from "../shared/library-search.js";
import { hasVisualSource } from "../cv/visual-source.js";
import { sourceTimeline } from "../shared/source-timeline.js";
import { contextMessage } from "../extension/extension-context.js";
import { createShortsFollower } from "../shared/shorts-follow.js";
if (new URLSearchParams(location.search).has("embedded"))
  document.documentElement.classList.add("embedded");
import { cleanOCRText } from "../cv/ocr-quality.js";
import { marked } from "marked";
import DOMPurify from "dompurify";
import { time, defaults, combineParts } from "../shared/core.js";
import { recognize } from "../cv/ocr.js";
import { demoState, demoFrames } from "./preview-data.js";
import { studioMode, localService, sourceId, fileFrame } from "./studio.js";
import { parseTranscript, youtubeVideoId } from "../shared/source.js";
import { transcribeAudio, recordTabAudio } from "../shared/audio.js";
import { zipSync, strToU8 } from "fflate";
import { openPDFExport } from "./pdf-export.js";
const $ = (s) => document.querySelector(s);
const preview = !globalThis.chrome?.runtime?.id && !studioMode;
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
let speechEpoch = 0;
window.addEventListener("pagehide", () => window.speechSynthesis?.cancel());
let state = { sessions: [], nodes: [], edges: [], settings: defaults },
  videoId = null,
  workspaceMode = "video",
  currentPageTitle = "",
  currentPageURL = "",
  tabId = null,
  frames = [],
  active = location.hash.slice(1) || "notes",
  capture = false,
  followRequested = false,
  audioActive = false,
  videoPaused = true,
  ocrBusy = false,
  requestBusy = false,
  batchRunning = false,
  batchPaused = false,
  pauseRequested = false,
  signature = "",
  selectedNode = null,
  researchResult = null;
if (active === "settings") active = "notes";
async function api(type, fields = {}) {
  if (
    ["BROWSER_AGENT", "BROWSER_TASK"].includes(type) &&
    !globalThis.chrome?.runtime?.id
  )
    throw new Error(
      "Browser automation requires the installed YTMind Chrome extension. Load app/dist at chrome://extensions and open YTMind from its toolbar icon, then run this task there.",
    );
  if (studioMode) return localService().dispatch({ type, ...fields });
  if (preview) {
    if (type === "STATE") return structuredClone(demoState);
    if (type === "SETTINGS") return { ...defaults };
    if (type === "FRAMES") return demoFrames;
    throw new Error(
      "This is a design preview. Load the extension in Chrome to use this feature.",
    );
  }
  const r = await chrome.runtime.sendMessage({ type, ...fields });
  if (r?.error)
    throw new Error(
      type === "BROWSER_AGENT" && /unknown request/i.test(r.error)
        ? "The running extension background is out of date. Reload YTMind at chrome://extensions, refresh this page, and retry Browser Agent."
        : r.error,
    );
  return r?.data;
}
installPrivacyControls({ api, settingsDialog: document.querySelector("#settings-dialog") });
let sourceNoticeContext = null;
const sourceContext = () =>
  JSON.stringify([
    videoId,
    active,
    session()?.transcriptVersion,
    session()?.captionStatus,
    frames.map((f) => [f.id, f.status]),
    session()?.outputs?.map((o) => o.id),
  ]);
function notice(text, error = false) {
  sourceNoticeContext =
    error &&
    (text.startsWith("No matching source content yet") ||
      text.startsWith("No readable source text"))
      ? sourceContext()
      : null;
  text = contextMessage(text);
  $("#notice").textContent = text;
  $("#notice").className = error ? "error" : "";
  $("#notice").hidden = !text;
}
const session = () => {
  if (workspaceMode !== "reading")
    return state.sessions.find((s) => s.id === videoId);
  const page = (state.pages || []).find((p) => p.id === videoId);
  return page
    ? {
        ...page,
        transcript: [{ text: page.text, startTime: 0 }],
        captionStatus: "page",
        captionSource: "page text",
        saved: true,
        outputs: page.outputs || [],
      }
    : null;
};
const questionDrafts = new Map();
let libraryQuery = "";
let pageQuery = "";
const notebookDrafts = new Map();
let videoPosition = 0;
let renderedVideoId = null,
  renderedTab = null;
async function content(type, fields = {}) {
  if (studioMode) {
    if (type === "SEEK") {
      window.open(
        `https://www.youtube.com/watch?v=${videoId}&t=${Math.floor(fields.timestamp || 0)}s`,
        "_blank",
        "noopener",
      );
      return;
    }
    throw new Error(
      "Automatic capture/captions require the extension. In this workspace, paste a transcript or upload a frame.",
    );
  }
  if (preview)
    throw new Error("Use the installed extension to control a video.");
  if (!tabId) throw new Error("Open a YouTube watch page first.");
  const r = await chrome.tabs.sendMessage(tabId, { type, videoId, ...fields });
  if (r?.error) throw new Error(r.error);
  return r;
}
let activeIsShort = false;
let linkIngest = null;
const followShort = createShortsFollower({
  current: (id) => videoId === id,
  health: () => api("MEDIA_HELPER", { operation: "health" }),
  ingest: (...args) => ingestLink(...args),
});
async function refresh(force = false) {
  try {
    state = await api("STATE");
    if (studioMode) {
      videoId =
        localStorage.getItem("ytmind-studio-active") || state.sessions[0]?.id;
    } else if (preview) {
      videoId = state.sessions[0]?.id;
    } else {
      const [t] = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      window.dispatchEvent(
        new CustomEvent("ytmind-tab-context", { detail: t || null }),
      );
      currentPageURL = t?.url || "";
      if (t?.id && t.url && !isYouTubeSite(t.url)) {
        if (workspaceMode !== "reading") active = "notes";
        workspaceMode = "reading";
        const pageURL = readingURL(t.url);
        videoId = pageURL ? `page:${pageURL}` : null;
        currentPageTitle = t.title || "Current page";
        tabId = t.id;
        capture = false;
        followRequested = false;
        activeIsShort = false;
      } else if (t?.id) {
        if (workspaceMode !== "video") active = "notes";
        workspaceMode = "video";
        try {
          const info = await api("CONNECT_VIDEO", { tabId: t.id });
          if (info?.navigating) return;
          if (
            t.id === tabId &&
            info.videoId &&
            (info.videoId !== videoId || !info.capturing) &&
            followRequested
          ) {
            await chrome.tabs.sendMessage(t.id, {
              type: "CAPTURE_START",
              videoId: info.videoId,
              interval: state.settings.interval,
              profile: state.settings.profile,
            });
            const source = await api("SOURCE_STATE", { videoId: info.videoId });
            if (!source?.transcriptCount)
              await api("AUDIO_START", {
                videoId: info.videoId,
                tabId: t.id,
              }).catch((e) => notice(e.message, true));
            info.capturing = true;
          }
          if (t.id !== tabId) followRequested = false;
          if (info.capturing) followRequested = true;
          if (t.id !== tabId || info.videoId !== videoId) {
            capture = false;
            selectedNode = null;
          }
          videoId = info.videoId;
          activeIsShort = !!info.isShort;
          videoPaused = info.paused;
          videoPosition = Math.max(0, Number(info.currentTime) || 0);
          tabId = t.id;
          capture = !!info.capturing;
          if (videoId && !$("#intelligence-panel").hidden)
            setIntelligenceSource(tabId, videoId);
        } catch {
          videoId = null;
          tabId = null;
          capture = false;
          followRequested = false;
        }
      }
    }
    const s = session();
    if (!studioMode && !preview && workspaceMode === "video" && tabId && videoId &&
        state.settings.autoNotes && state.settings.privacy?.cloud !== false &&
        state.settings.privacy?.youtube !== false && s?.transcript?.length)
      setIntelligenceSource(tabId, videoId);
    $("#video-title").textContent =
      s?.title ||
      (workspaceMode === "reading"
        ? currentPageTitle || "Your reading workspace"
        : "Open a YouTube video");
    $("#source-status").textContent = s
      ? s.transcript.length
        ? `${s.transcript.length} ${s.captionSource?.includes("audio") ? "speech recognition" : s.captionStatus === "manual" ? "imported text" : "caption"} segments · ${s.ingestCoverage?.status === "partial" ? "partial audio source" : "source ready"}`
        : s.captionStatus === "blocked"
          ? `YouTube blocked playback · ${s.captionMessage || "Check the video player and retry captions"}`
          : ["error", "needs-key", "listening", "idle"].includes(
                s.audioState,
              ) && s.audioMessage
            ? s.audioMessage
            : audioActive
              ? videoPaused
                ? "Audio ready · play the video to capture speech"
                : "Listening to tab audio · first source section is processing"
              : s.captionStatus === "pending"
                ? "Loading YouTube captions · audio fallback is checked separately"
                : "No captions yet · add audio or frames"
      : "Open a video or readable page to begin";
    if (workspaceMode === "reading")
      $("#source-status").textContent = s
        ? "Saved page text · ready to explore"
        : /^https:\/\/(?:claude\.ai|chatgpt\.com)(?:\/|$)/.test(currentPageURL)
          ? "Provider conversation · latest explanation appears below"
          : !videoId
            ? "Page capture unavailable · browser pages and private sites are excluded. Browser Agent is available in Menu."
            : "Open a readable page · text saves automatically";
    $("#retention").textContent = s
      ? "Saved in history"
      : "History saves automatically";
    $("#pin").textContent = s?.pinned ? "◆" : "◇";
    $("#pin").disabled = !s;
    $("#pin").setAttribute(
      "aria-label",
      s?.pinned ? "Deselect video for research" : "Select video for research",
    );
    frames =
      s && workspaceMode === "video" ? await api("FRAMES", { videoId }) : [];
    if (s && !s.transcript.length && hasVisualSource(frames))
      $("#source-status").textContent =
        "Screen text ready · captions and audio are optional";
    if (sourceNoticeContext && sourceNoticeContext !== sourceContext())
      notice("");
    const next = JSON.stringify([
      active,
      workspaceMode,
      videoId,
      s?.captionStatus,
      s?.outputs?.map((o) => o.id),
      frames.map((f) => [f.id, f.status]),
      state.nodes.length,
      state.edges.length,
      state.sessions.map((s) => [s.id, s.pinned]),
      state.pages?.map((p) => [p.id, p.lastSeenAt]),
      state.readingEnabled,
      capture,
    ]);
    if (
      (force || next !== signature) &&
      (force ||
        !document.activeElement?.matches(
          "#library-search,#page-search,#personal-notes,#bookmark-label",
        ))
    ) {
      signature = next;
      render();
    }
    if (!preview) processFrames();
    if (!preview && !studioMode && !document.hidden)
      followShort({
        videoId,
        isShort: activeIsShort,
        session: s,
        frames,
        busy: requestBusy || !!linkIngest,
        settings: state.settings,
      }).catch((e) => notice(e.message, true));
  } catch (e) {
    notice(e.message, true);
  }
}
const headings = {
  home: [
    "Your reading, together.",
    "OVERVIEW",
    "Return to a page, explore an idea, or find something you saved.",
  ],
  notes: [
    "Video summary",
    "KEY IDEAS",
    "Review the main points with links to their moments in the video.",
  ],
  chat: [
    "Follow your curiosity.",
    "SOURCE Q&A",
    "Ask a question. Get an answer with a trail back to the video.",
  ],
  actions: [
    "Action steps",
    "FROM THIS SOURCE",
    "Steps, commands, and requirements mentioned in the video or page.",
  ],
  graph: [
    "Concept map",
    "CONNECTIONS",
    "See how ideas relate, then select a concept to revisit the pages or video moments that explain it.",
  ],
  vera: [
    "Read between the frames.",
    "VERA",
    "Capture slides and code while you watch. OCR happens on your device.",
  ],
  library: [
    "Your library",
    "SAVED SOURCES",
    "Find a page or video, reopen its notes, and continue where you left off.",
  ],
  lab: [
    "Question the evidence.",
    "EVIDENCE LAB",
    "Inspect possible narration–screen disagreements, or prepare a source-backed tutorial checklist.",
  ],
};
function empty(icon, title, description) {
  return `<div class="empty"><span class="empty-icon">${icon}</span><h3>${title}</h3><p>${description}</p></div>`;
}
const readingSource = () => workspaceMode === "reading";
const automaticActions = new Set();
function prepareActions() {
  const source = session();
  if (!readingSource() || active !== "actions" || !source || requestBusy || preview || document.hidden) return;
  if (source.outputs?.some(output => output.mode === "actions")) return;
  if (state.settings.privacy?.cloud === false || state.settings.hasApiKey === false) return;
  if (!source.transcript?.some(segment => segment.text?.trim()) && !hasVisualSource(frames)) return;
  const key = JSON.stringify([source.id, source.transcriptVersion, source.text, frames.map(frame => [frame.id, frame.status])]);
  if (automaticActions.has(key)) return;
  automaticActions.add(key);
  queueMicrotask(() => {
    if (active === "actions" && session()?.id === source.id && !requestBusy)
      run("actions", "", null, true);
    else automaticActions.delete(key);
  });
}
function studyPreview(source, mode) {
  const rows = source?.transcript?.filter((row) => row.text?.trim()) || [];
  if (!rows.length || readingSource()) return "";
  const actions = mode === "actions";
  const selected = actions
    ? rows.filter((row) => /^(?:first |next |then |open |click |select |install |run |پہلے |اس کے بعد )/i.test(row.text.trim())).slice(0, 5)
    : rows.filter((_, index) => index % Math.ceil(rows.length / 5) === 0).slice(0, 5);
  const heading = actions ? "Possible action steps" : "Caption overview";
  const detail = actions
    ? "These are lines that may contain instructions. The full Action Plan checks their context."
    : "Saved caption excerpts are available while the full summary is prepared.";
  return `<article class="result"><h3>${heading}</h3><p>${detail}</p>${selected.length
    ? `<ul>${selected.map((row) => `<li dir="auto">${esc(displayVideoText(row.text))}</li>`).join("")}</ul>`
    : "<p>No clear instructions were found in the saved captions.</p>"}</article>`;
}
function render() {
  const oldAskForm = $("#ask-form");
  if (oldAskForm)
    questionDrafts.set(
      renderedVideoId,
      oldAskForm.querySelector("#question").value,
    );
  for (const b of document.querySelectorAll("[data-tab]")) {
    const selected = b.dataset.tab === active && $("#intelligence-panel").hidden;
    b.classList.toggle("active", selected);
    if (selected) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  document.body.dataset.context = workspaceMode;
  const reading = workspaceMode === "reading";
  for (const tab of document.querySelectorAll("[data-tab]")) {
    tab.hidden = reading
      ? ["vera", "lab"].includes(tab.dataset.tab)
      : tab.dataset.tab === "home";
  }
  $("#pin").hidden = reading;
  $("#current-source-label").textContent = reading
    ? "CURRENT PAGE"
    : "NOW LEARNING";
  document.querySelector(".video-symbol").textContent = reading ? "▤" : "▶";
  const badge = $("#history-status-toggle");
  badge.textContent =
    state.readingEnabled === false ? "History paused" : "History on";
  badge.dataset.paused = String(state.readingEnabled === false);
  badge.setAttribute(
    "aria-label",
    state.readingEnabled === false
      ? "History paused — resume reading history"
      : "History on — pause reading history",
  );
  let [title, label, description] = headings[active] || headings.notes;
  if (reading && active === "library")
    [title, label, description] = [
      "Your library",
      "SAVED SOURCES",
      "Search saved pages and videos, revisit the source, or open your notes.",
    ];
  if (reading && active === "notes")
    [title, label, description] = [
      "A clearer view of this page.",
      "PAGE SUMMARY",
      "Understand the main ideas, then turn them into something useful.",
    ];
  if (reading && active === "chat")
    description =
      "Ask about the page, get a worked solution, or ask for hints.";
  if (reading && active === "actions")
    description =
      "Find instructions, steps and practical takeaways stated on this page.";
  let html = `<div class="section-heading"><h2>${title}</h2><span class="tag">${label}</span></div><p class="description">${description}</p>`;
  if (active === "chat") html = '<h2 class="ask-heading">Ask YtMind</h2>';
  const s = session();
  if (active === "home") {
    const pages = [...(state.pages || [])].sort(
      (a, b) => b.lastSeenAt - a.lastSeenAt,
    );
    const outputs = pages.reduce((n, p) => n + (p.outputs?.length || 0), 0);
    html += `<div class="workspace-stats"><div><strong>${pages.length}</strong><span>saved pages</span></div><div><strong>${state.sessions.length}</strong><span>saved videos</span></div><div><strong>${outputs}</strong><span>page insights</span></div></div><div class="quick-grid"><button class="quick-card" data-go="notes"><span>✦</span><strong>Understand this page</strong><small>Clear summaries and key ideas</small></button><button class="quick-card" data-go="chat"><span>↗</span><strong>Ask a question</strong><small>Explore what you’re reading</small></button><button class="quick-card" data-go="library"><span>▤</span><strong>Find a saved page</strong><small>Your reading, ready to return to</small></button><button class="quick-card" data-study="flashcards" ${!s || requestBusy ? "disabled" : ""}><span>◇</span><strong>Review what matters</strong><small>Turn this page into flashcards</small></button></div><h3 class="recent-heading">Recently read</h3>${
      pages
        .slice(0, 5)
        .map(
          (p) =>
            `<a class="recent-page" href="${esc(p.url)}" target="_blank" rel="noreferrer"><span>▤</span><div><strong>${esc(p.title)}</strong><small>${esc(new URL(p.url).hostname)}</small></div><span>↗</span></a>`,
        )
        .join("") ||
      '<p class="muted">The pages you read will appear here automatically.</p>'
    }`;
  } else if (["notes", "actions"].includes(active)) {
    html += `<button class="primary" data-generate="${active}" ${!s || requestBusy ? "disabled" : ""}>${active === "notes" ? (reading ? "Summarize this page" : "Generate video summary") : (requestBusy ? "Preparing action plan…" : s?.outputs?.some(output => output.mode === "actions") ? "Update action plan" : "Create action plan")}<span>↗</span></button>`;
    if (active === "notes")
      html += `<button class="secondary" data-generate="speaking" ${!s || requestBusy ? "disabled" : ""}>Generate speaking notes</button>`;
    if (active === "notes")
      html += `<div class="study-tools"><div class="study-tools-heading"><span class="eyebrow">MAKE IT STICK</span><p>Practice, revise, remember.</p></div><div class="toolbar"><button class="secondary" data-generate="quiz" ${!s || requestBusy ? "disabled" : ""}>Quiz me</button><button class="secondary" data-generate="flashcards" ${!s || requestBusy ? "disabled" : ""}>Create flashcards</button></div><p class="muted">Practice what you learned. Reveal each answer when you’re ready, then check its source reference.</p></div>`;
    if (active === "notes" && s)
      html += `<details class="personal-notebook"><summary>${reading ? "Your page notebook" : "Your notebook &amp; saved moments"}</summary><p class="muted">Your own notes stay on this device and are kept separate from source evidence.</p><label for="personal-notes">My notes</label><textarea id="personal-notes" maxlength="20000" rows="5">${esc(notebookDrafts.get(s.id) ?? s.personalNotes ?? "")}</textarea><button class="secondary" id="save-personal-notes">Save my notes</button><div class="bookmark-controls"><label for="bookmark-label">Name this moment</label><input id="bookmark-label" maxlength="300" placeholder="e.g. The useful explanation"><button class="secondary" id="save-bookmark">Save this moment · ${time(videoPosition)}</button>${(s.bookmarks || []).map((b) => `<div class="source-proof"><button class="source-link" data-seek="${b.timestamp}" data-video="${esc(s.id)}">${time(b.timestamp)} ↗ · ${esc(b.label)}</button><button class="text-button" data-delete-bookmark="${esc(b.id)}">Remove saved moment</button></div>`).join("")}</div></details>`;
    if (requestBusy)
      html +=
        '<button class="text-button" id="pause-generation">Pause after this section</button>';
    const last = s?.outputs
      ?.filter(
        (o) =>
          o.mode === active ||
          (active === "notes" &&
            ["speaking", "quiz", "flashcards"].includes(o.mode)),
      )
      .at(-1);
    const output = last?.jobId
      ? combineParts(s.outputs.filter((o) => o.jobId === last.jobId))
      : last;
    if (
      output?.totalBatches > 0 &&
      (output.completedParts || output.batchIndex + 1) < output.totalBatches &&
      !requestBusy
    )
      html += `<button class="text-button" data-resume="${esc(output.jobId)}" data-mode="${output.mode}">Continue remaining sections (${output.completedParts || output.batchIndex + 1}/${output.totalBatches} done)</button>`;
    html += output
      ? coverageHTML(output) + outputHTML(output)
      : studyPreview(s, active) || empty(
          active === "notes" ? "✎" : "↗",
          active === "notes"
            ? (s ? "Your next idea lives here." : "Open a YouTube video")
            : requestBusy ? "Preparing action steps…" : s ? "Action steps appear here" : "Open a video or page",
          active === "notes"
            ? (s ? "Generate notes from your video’s captions and indexed frames. Every key point links back to its source." : "Start a video and YTMind will collect its available captions. Your notes and key ideas will appear here automatically—no question to answer first.")
            : requestBusy ? "Reading the source and identifying the instructions it contains." : !s ? "Open a YouTube video or readable page. Steps will appear when its text is ready." : state.settings.hasApiKey === false || state.settings.privacy?.cloud === false ? "Enable Cloud AI and add your API key in Settings to prepare steps automatically." : "Steps are prepared automatically once captions or readable page text are available.",
        );
    html += `<div class="hint-card"><span>◇</span><div><b>A small habit, a lasting library.</b><br>${reading ? "This page and its study tools stay in your Library." : "Every video and its outputs are saved automatically. Use the diamond to select videos for research."}</div></div>`;
    html += sourceTools();
  } else if (active === "chat") {
    html += `<form id="ask-form"><label for="question">Your question</label><textarea id="question" maxlength="2000" placeholder="Ask about this source or another topic" required></textarea><button id="send-question" class="primary" type="submit" ${(!s && !(reading && tabId && !preview)) || requestBusy ? "disabled" : ""}>${requestBusy ? "Processing…" : "Send question"}<span aria-hidden="true">↗</span></button><small class="ask-help">Ctrl+Enter to send</small></form>`;
    html += `<div class="prompt-chips" aria-label="Suggested questions">${reading ? `<button data-prompt="Solve the problem on this page. Give the answer and show your reasoning. If there is more than one problem, ask which one I mean.">Solve this problem</button><button data-prompt="Help me get started on the problem on this page. Give me a hint and the first step without revealing the final answer. If there is more than one problem, ask which one I mean.">Give me a hint</button><button class="secondary" data-prompt="Help me complete my task on this page. First explain what this page lets me do and what my recent captured steps show. Ask what I want to achieve if unclear. Give numbered next steps supported by visible page controls, distinguish suggestions from observed facts, and do not claim you clicked or submitted anything.">Help me with this page</button>` : ""}<button data-prompt="Explain the main idea">The main idea</button><button data-prompt="What prerequisites are mentioned?">Prerequisites</button><button data-prompt="Explain any code shown in this source">Explain the code</button></div>`;
    const outputs = s?.outputs?.filter((o) => o.mode === "chat") || [];
    html += outputs.length
      ? outputs
          .slice(-8)
          .reverse()
          .map(
            (o) =>
              `<div class="question">${esc(o.query)}</div>${outputHTML(o)}`,
          )
          .join("")
      : "";
    html += sourceTools();
  } else if (active === "vera") {
    html += visionOverviewHTML(frames);
    html += `<button id="extract-code" class="primary" ${!s || requestBusy ? "disabled" : ""}>Extract source code into files</button><p class="muted">Code is retained only when it matches captured OCR exactly. Missing lines are not invented. Review before running.</p>`;
    for (const output of (s?.outputs || [])
      .filter((o) => o.mode === "code")
      .slice(-2)
      .reverse())
      html +=
        outputHTML(output) +
        `<button class="secondary" data-code-zip="${output.id}">Download code files ZIP</button>`;
    html += studioMode
      ? `<label class="muted" for="frame-time">Frame timestamp in seconds</label><input id="frame-time" type="number" min="0" value="0"><div class="toolbar"><label class="secondary" for="frame-files">Add frame images<input id="frame-files" type="file" accept="image/*" multiple hidden ${!s ? "disabled" : ""}></label></div><p class="muted">Images are processed locally. Set their video time so citations point to the right moment.</p>`
      : `<div class="toolbar"><button class="secondary" id="capture-toggle" ${!s ? "disabled" : ""}>${capture ? "Pause indexing" : "Start live indexing"}</button><button class="secondary" id="capture-once" ${!s ? "disabled" : ""}>Capture this moment</button></div><div class="status-line">${frames.filter((f) => f.status === "ready" && cleanOCRText(f.ocrText)).length} readable frames · ${frames.length} snapshots saved · ${capture ? "watching while this panel is open" : "capture paused"}</div><p class="muted">${EXTENDED_BUILD ? "OCR reads visible text in the language selected in Settings." : "Frame text recognition is available in the extended build."} Visual-change filtering is a heuristic; periodic snapshots every minute and manual capture bypass it. Missing captions use tab-audio transcription after toolbar activation.</p>`;
    html += frames.length
      ? frames
          .slice()
          .reverse()
          .map(
            (f) =>
              `<article class="frame">${visionImageHTML(f)}<div class="frame-body"><div class="frame-meta"><button class="citation" data-seek="${f.timestamp}" data-video="${f.videoId}">${time(f.timestamp)} ↗</button><span>${f.status === "ready" ? `OCR ${Math.round(f.confidence)}% confidence` : esc(f.status)}</span></div>${visionDetailsHTML(f)}${frameOCRText(f)}</div></article>`,
          )
          .join("")
      : empty(
          "▧",
          "Keep a moment of insight.",
          "Play a video and start indexing, or capture a slide manually. Clear frames with readable text work best.",
        );
  } else if (active === "graph") {
    html += `<button class="primary" id="extract-graph" ${!s || requestBusy ? "disabled" : ""}>Build map from this ${reading ? "page" : "video"}<span>↗</span></button><details class="map-export"><summary>Export map</summary><button class="secondary" id="export-graph">Download JSON</button></details><label class="sr-only" for="graph-search">Search concepts</label><input id="graph-search" placeholder="Find a concept…" type="search"> <div id="graph-area"></div><p class="muted">Lines connect related ideas. Select a concept to see the relationship and its original source.</p>`;
  } else if (active === "lab") {
    if (EXTENDED_BUILD) html += `<section class="batch-card"><h3>Counterexample Lab</h3><p>Find the edge cases a tutorial missed. Run Python locally, shrink failures and replay the evidence.</p><button class="primary" id="open-counterexample-lab">Investigate Python code ↗</button></section>`;
    const moments = sourceTimeline(s, frames);
    if (moments.length)
      html += `<details id="full-source-timeline"><summary>All captured moments · ${moments.length}</summary><p class="muted">Every saved speech segment and frame, in order. Original source wording is kept for checking. This may not cover the entire video.</p><label for="moment-search">Find a word or phrase</label><input id="moment-search" type="search" placeholder="Search all captured moments"><button class="secondary" id="download-moments">Download all moments</button><div id="moment-list"></div></details>`;

    html += `<button class="primary" data-generate="talkshow" ${!s || requestBusy ? "disabled" : ""}>Analyze video / Short<span>↗</span></button><p class="muted">Review speech and readable screen text for key points, claims, events, instructions, opinions, relevant language and any law references. Every captured source section is processed; results are saved in history. Descriptive analysis, with unverified interpretations and legal claims.</p>`;
    const discussion = s?.outputs?.filter((o) => o.mode === "talkshow").at(-1);
    if (discussion) {
      const report = discussion.jobId
        ? combineParts(s.outputs.filter((o) => o.jobId === discussion.jobId))
        : discussion;
      html += coverageHTML(report) + outputHTML(report);
      if (
        (report.completedParts || report.batchIndex + 1) <
          report.totalBatches &&
        !requestBusy
      )
        html += `<button class="secondary" data-resume="${esc(report.jobId)}" data-mode="talkshow">Continue remaining discussion sections</button>`;
    }
    html += `<button class="primary" data-lab="conflicts" ${!s || requestBusy ? "disabled" : ""}>Compare narration with screen text<span>↗</span></button><div class="toolbar"><button class="secondary" data-lab="preflight" ${!s || requestBusy ? "disabled" : ""}>Build tutorial preflight</button></div><p class="muted">The comparison needs caption and OCR evidence within 75 seconds. Retained excerpts are matched exactly; interpretations remain hypotheses. A sampled preflight may miss requirements outside its selected source.</p>`;
    const outputs = (s?.outputs || []).filter((o) =>
      ["lab-conflicts", "preflight", "counterexample"].includes(o.mode),
    );
    html += outputs.length
      ? outputs
          .slice(-4)
          .reverse()
          .map((o) => coverageHTML(o) + outputHTML(o))
          .join("")
      : empty(
          "⇄",
          "Trust starts with a closer look.",
          "Capture a readable slide and its narration, then inspect what the sources actually say.",
        );
  } else if (active === "library") {
    const pinned = state.sessions.filter((s) => s.pinned);
    const history = [...state.sessions].sort(
      (a, b) => (b.lastSeenAt || b.createdAt) - (a.lastSeenAt || a.createdAt),
    );
    html += `<div class="library-overview"><span><strong>${state.pages?.length || 0}</strong> pages</span><span><strong>${history.length}</strong> videos</span><span><strong>${state.sessions.reduce((count, source) => count + (source.outputs?.length || 0), 0) + (state.pages || []).reduce((count, source) => count + (source.outputs?.length || 0), 0)}</strong> saved results</span></div><details class="batch-card" ${pinned.length ? "open" : ""}><summary>Study selected videos · ${pinned.length} selected</summary><p class="muted">Turn up to 10 selected videos into organized notes. Your progress is saved as you go. Leave YTMind open until your notes are ready.</p><div class="source-controls"><button id="batch-start" class="primary" ${!pinned.length || requestBusy ? "disabled" : ""}>Generate all lecture notes</button>${state.batch && state.batch.status !== "complete" ? `<button id="batch-resume" class="secondary" ${requestBusy ? "disabled" : ""}>Continue saved batch</button><button id="batch-discard" class="text-button" ${requestBusy ? "disabled" : ""}>Discard batch progress</button>` : ""}${batchRunning ? '<button id="batch-pause" class="secondary">Pause after current section</button>' : ""}</div>${state.batch ? `<ul>${state.batch.entries.map((e) => `<li>${esc(e.title)} · ${e.nextBatch}/${e.totalBatches} sections · ${esc(e.status)}${e.error ? ` · ${esc(e.error)}` : ""}</li>`).join("")}</ul><div class="toolbar"><button id="batch-export" class="secondary">Download lecture notes ZIP</button><button id="batch-pdf" class="secondary">Save lecture notes as PDF</button></div>` : ""}</details>`;
    html += `<details class="batch-card"><summary>History settings &amp; export</summary><p>Keep a 24-hour browsing memory. Sign-in cookies and saved passwords stay in Chrome.</p><button class="secondary" id="connect-chrome-history">Enable 24-hour Chrome history</button><button class="secondary" id="show-chrome-history">Open tabs &amp; recent history</button><button class="secondary" id="export-chrome-history">Export Chrome history</button><div id="chrome-memory" aria-live="polite"></div><p class="muted">${state.readingEnabled !== false ? "On · readable pages are saved automatically on this device." : "Paused · new pages are not being saved."} Private browsing, forms and excluded sensitive pages are not recorded. Some websites and built-in PDF viewers cannot be read.</p><button class="secondary" id="reading-toggle">${state.readingEnabled !== false ? "Pause reading history" : "Resume reading history"}</button><button class="secondary" id="export-reading">Download reading history</button></details><label for="page-search">Search saved pages</label><input type="search" id="page-search" value="${esc(pageQuery)}" placeholder="Find a page or passage"><p id="page-search-count" class="muted"></p><div id="reading-pages">${
      [...(state.pages || [])]
        .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
        .map(
          (p) =>
            `<article class="library-card" data-page-id="${esc(p.id)}"><div><h3><a href="${esc(p.url)}" target="_blank" rel="noreferrer">${esc(p.title)} ↗</a></h3><small>${p.visits} visit${p.visits === 1 ? "" : "s"} · ${new Date(p.lastSeenAt).toLocaleDateString()} · ${p.progress}% furthest scroll</small>${p.outputs?.length ? `<details data-history-id="${esc(p.id)}"><summary>Saved summaries &amp; study tools (${p.outputs.length})</summary><div class="history-outputs"></div></details>` : ""}<details data-reading-page="${esc(p.id)}"><summary>Read saved page</summary><pre class="reading-page-body" dir="auto"></pre></details><button class="secondary" data-export-page="${esc(p.id)}">Export report</button><button class="secondary" data-export-page-json="${esc(p.id)}">Export JSON</button><button class="text-button" data-delete-page="${esc(p.id)}">Delete saved page</button></div></article>`,
        )
        .join("") ||
      '<p class="muted">Pages you read will appear here while history is on.</p>'
    }</div>`;

    html += `<h3>Video history · ${history.length}</h3><label for="library-search">Search your library</label><input id="library-search" type="search" value="${esc(libraryQuery)}" placeholder="Find a topic, phrase or command"><p id="library-search-count" class="muted" aria-live="polite"></p>`;
    html += history.length
      ? history
          .map(
            (s) =>
              `<article class="library-card" data-library-id="${esc(s.id)}"><span>${s.pinned ? "◆" : "◇"}</span><div><h3><a href="${esc(s.url)}" target="_blank" rel="noreferrer">${esc(s.title)} ↗</a></h3><small>${s.transcript.length} segments · ${s.outputs?.length || 0} saved outputs · ${s.bookmarks?.length || 0} saved moments</small><div class="library-search-match"></div>${s.personalNotes ? `<details><summary>My notebook</summary><p dir="auto">${esc(s.personalNotes)}</p></details>` : ""}${s.bookmarks?.length ? `<details><summary>Saved moments (${s.bookmarks.length})</summary>${s.bookmarks.map((b) => `<button class="source-link" data-seek="${b.timestamp}" data-video="${esc(s.id)}">${time(b.timestamp)} ↗ · ${esc(b.label)}</button>`).join("")}</details>` : ""}${
                s.outputs?.length
                  ? `<details data-history-id="${s.id}"><summary>View saved notes and answers (${s.outputs.length})</summary><div class="history-outputs"></div></details>`
                  : ""
              }</div><button class="icon-button" data-research-video="${s.id}" aria-label="${s.pinned ? "Deselect" : "Select"} ${esc(s.title)} for research">${s.pinned ? "◆" : "◇"}</button></article>`,
          )
          .join("")
      : empty(
          "◇",
          "Build your own trail.",
          "Open a video to start your history. Sources and generated outputs are saved automatically.",
        );
    html += `<form id="research-form" class="research-form"><label for="research-topic">Explore a topic across selected videos</label><input id="research-topic" placeholder="e.g. State management tradeoffs" maxlength="2000" required><button class="primary" ${!pinned.length || requestBusy ? "disabled" : ""}>Generate research report<span>↗</span></button></form>`;
    const savedReport =
      researchResult ||
      state.sessions
        .flatMap((s) => s.outputs || [])
        .filter((o) => o.mode === "research")
        .sort((a, b) => a.createdAt - b.createdAt)
        .at(-1);
    if (savedReport)
      html += coverageHTML(savedReport) + outputHTML(savedReport);
    if (state.batch)
      for (const entry of state.batch.entries) {
        const parts = (
          state.sessions.find((s) => s.id === entry.videoId)?.outputs || []
        ).filter((o) => o.jobId === entry.jobId);
        if (parts.length)
          html +=
            `<h3>${esc(entry.title)}</h3>` + outputHTML(combineParts(parts));
      }
  }
  const view = $("#workspace");
  if (
    oldAskForm &&
    active === "chat" &&
    renderedTab === "chat" &&
    renderedVideoId === videoId
  ) {
    // Keep the form connected so background updates cannot interrupt typing,
    // cursor selection or input-method composition.
    const next = document.createElement("div");
    next.innerHTML = html;
    const updatedForm = next.querySelector("#ask-form");
    oldAskForm.querySelector("button[type=submit]").disabled =
      updatedForm.querySelector("button[type=submit]").disabled;
    oldAskForm.querySelector("button[type=submit]").innerHTML =
      updatedForm.querySelector("button[type=submit]").innerHTML;
    for (const child of [...view.childNodes])
      if (child !== oldAskForm) child.remove();
    let afterForm = false;
    for (const child of [...next.childNodes]) {
      if (child === updatedForm) {
        afterForm = true;
        continue;
      }
      if (afterForm) view.append(child);
      else view.insertBefore(child, oldAskForm);
    }
  } else {
    view.innerHTML = html;
    if (active === "chat")
      $("#question").value = questionDrafts.get(videoId) || "";
  }
  renderedVideoId = videoId;
  renderedTab = active;
  prepareActions();
  if (active === "graph") drawGraph();
  if (active === "library") {
    applyLibrarySearch();
    applyPageSearch();
  }
}
function frameOCRText(frame) {
  const accepted =
    frame.status === "ready" && cleanOCRText(frame.ocrText)
      ? `<p class="frame-ocr-text" dir="auto">${esc(cleanOCRText(frame.ocrText))}</p>`
      : ["no-text", "ready"].includes(frame.status)
        ? '<p class="muted">No reliable text was accepted. The snapshot is saved.</p>'
        : frame.status === "failed"
          ? `<button class="text-button" data-retry-ocr="${esc(frame.id)}">Retry OCR</button>`
          : '<p class="muted">Waiting for local OCR…</p>';
  const uncertain = frame.uncertainLines?.length
    ? `<p class="muted">${frame.uncertainLines.length} uncertain line(s) excluded from automatic text evidence.</p>`
    : "";
  return (
    accepted +
    uncertain +
    (["ready", "no-text"].includes(frame.status)
      ? `<button class="text-button" data-retry-ocr="${esc(frame.id)}">Re-read frame</button><button class="text-button" data-retry-ocr="${esc(frame.id)}" data-ocr-language="eng+urd">Re-read in Urdu</button>`
      : "") +
    (frame.rawOcrText
      ? `<details><summary>Raw OCR · review original recognition</summary><pre dir="auto">${esc(frame.rawOcrText)}</pre></details>`
      : "")
  );
}
function sourceTools() {
  if (readingSource())
    return `<p class="page-privacy-note">Page text stays on this device until you request AI help. Only captured text is used; hidden or unavailable content may be missing.</p>`;
  return `<details><summary>Missing captions? Add your own source</summary><p class="muted">${studioMode ? "Import source text or transcribe audio." : "Open YouTube’s transcript panel and retry, or import your source."} Timestamped text, SRT, VTT and JSON preserve video citations. Plain text starts at 0:00.</p>${studioMode ? "" : '<button class="secondary" id="retry-captions">Retry captions</button>'}<div class="source-controls"><label class="secondary file-control">Import subtitles<input id="subtitle-file" type="file" accept=".txt,.srt,.vtt,.json" /></label><label class="secondary file-control">Upload audio<input id="audio-file" type="file" accept=".wav,.mp3,.mp4,.m4a,.mpeg,.mpga,.ogg,.flac,.webm" /></label><button class="secondary" id="record-tab-audio">Record tab audio</button></div><form id="import-form"><label class="sr-only" for="manual-source">Transcript text</label><textarea id="manual-source" maxlength="150000" placeholder="Paste the video transcript…" required></textarea><button class="text-button">Use this transcript</button></form></details>`;
}
function coverageHTML(o) {
  if (!o.coverage) return "";
  if (o.coverage.selected >= o.coverage.total && (!o.totalBatches || (o.completedParts || o.batchIndex + 1) >= o.totalBatches)) return "";
  return `<p class="coverage">${o.totalBatches ? "Deep mode" : "Selected context"} · ${o.coverage.selected} of ${o.coverage.total} source chunks processed${o.totalBatches ? ` · ${o.completedParts || o.batchIndex + 1}/${o.totalBatches} sections saved` : ""}${o.coverage.selected < o.coverage.total ? " · This output does not cover the entire source." : ""}</p>`;
}
const displayVideoText = (text) => String(text).replace(/〔اصل متن〕|[\u0900-\u097f]+(?:[ \t]+[\u0900-\u097f]+)*/g, "[English wording unavailable]");
function markdown(text, evidence = []) {
  let safe = DOMPurify.sanitize(marked.parse(String(text)), {
    FORBID_TAGS: ["img", "style", "iframe", "form", "input", "button"],
    FORBID_ATTR: ["style"],
  });
  const wrapper = document.createElement("div");
  wrapper.innerHTML = safe;
  for (const a of wrapper.querySelectorAll("a")) {
    const url = a.getAttribute("href") || "";
    if (!/^https?:\/\//i.test(url)) a.removeAttribute("href");
    a.setAttribute("target", "_blank");
    a.setAttribute("rel", "noreferrer noopener");
  }
  // Replace citation text nodes only; never modify code or attributes.
  const walker = document.createTreeWalker(wrapper, NodeFilter.SHOW_TEXT),
    nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    if (n.parentElement.closest("pre,code,a")) continue;
    const text = readingSource() ? n.textContent : displayVideoText(n.textContent);
    const parts = text.split(/(\[E\d+\])/g);
    if (parts.length === 1) {
      n.textContent = text;
      continue;
    }
    const frag = document.createDocumentFragment();
    for (const p of parts) {
      const match = p.match(/^\[E(\d+)\]$/),
        source = match && evidence[Number(match[1]) - 1];
      if (source) {
        const b = document.createElement("span");
        b.className = "citation";
        b.textContent = displayVideoText(source.title || (source.kind === "page" ? "Saved page" : "Video captions"));
        b.title = b.textContent;
        frag.append(b);
      } else frag.append(document.createTextNode(p));
    }
    n.replaceWith(frag);
  }
  stackAnswerTables(wrapper);
  return wrapper.innerHTML;
}
const badgeLabels = {
  supported: "Source-supported",
  uncertain: "Needs a closer look",
  conflicting: "Conflicting evidence",
  unchecked: "Unchecked",
};
function outputHTML(o) {
  const v = o.verification || { status: "unchecked", claims: [] };
  const videoAsk = o.mode === "chat" && o.evidence.some((e) => e.kind !== "page");
  const supportedRef = videoAsk && v.status === "supported"
    ? v.claims?.find((claim) => claim.verdict === "supported")?.refs?.[0]
    : null;
  const grounded = supportedRef ? o.evidence[supportedRef - 1] : null;
  const badge = grounded ? `Grounded at ${time(grounded.startTime)}`
    : videoAsk && ["uncertain", "conflicting"].includes(v.status)
      ? "This may not be from the video"
      : badgeLabels[v.status] || "Unchecked";
  return `<article class="result" data-output="${esc(o.id)}"><div class="result-head"><span class="eyebrow">${o.mode === "quiz" ? "YOUR PRACTICE QUIZ" : o.mode === "flashcards" ? "YOUR FLASHCARDS" : o.mode === "talkshow" ? "VIDEO ANALYSIS" : o.mode === "speaking" ? "YOUR SPEAKING NOTES" : o.mode === "notes" ? "YOUR SUMMARY" : o.mode === "actions" ? "YOUR ACTION PLAN" : o.generalKnowledge ? "SOURCE + GENERAL KNOWLEDGE" : "FROM YOUR SOURCES"}</span><span class="badge ${esc(v.status)}">${o.processing ? "Checking support…" : o.generalKnowledge ? "Includes general knowledge" : esc(badge)}</span></div><h3 class="result-source-title">${esc(o.mode === "research" ? "Multi-video research" : o.evidence[0]?.title || "Source notes")}</h3><div class="markdown" dir="auto">${markdown(o.answer, o.evidence)}</div><div class="sources"><div class="eyebrow">SOURCES · ${o.evidence.length}</div>${o.evidence
    .map((e, i) =>
      e.kind === "page"
        ? `<div class="source-proof"><a class="source-link" href="${esc(sourceURL(e))}" target="_blank" rel="noreferrer"><span>E${i + 1} · ${esc(e.title)}<small>Saved page excerpt</small></span><span>Open page ↗</span></a><details><summary>Read saved excerpt</summary><pre>${esc(e.text)}</pre></details></div>`
        : `<div class="source-proof"><button class="source-link" data-seek="${e.startTime}" data-video="${esc(e.videoId)}"><span>E${i + 1} · ${esc(e.title)}<small>${esc(e.kind)} ${session()?.captionStatus === "manual" ? "· manually supplied" : ""}</small></span><span class="stamp">${time(e.startTime)} ↗</span></button><a class="print-source-link" href="https://www.youtube.com/watch?v=${encodeURIComponent(e.videoId)}&t=${Math.floor(e.startTime)}s">https://www.youtube.com/watch?v=${esc(e.videoId)}&amp;t=${Math.floor(e.startTime)}s</a><details><summary>Proof view · read stored excerpt</summary><pre>${esc(e.text)}</pre></details></div>`,
    )
    .join(
      "",
    )}</div><details class="verification"><summary>SAGE · inspect source support</summary><p class="muted">${esc(v.reason || "Model-based support check. It can miss errors; inspect the cited evidence.")}</p><p class="muted">Source support is not a guarantee of factual truth. Agreement between models is not proof.</p>${(v.claims || []).map((c) => `<div class="claim">${esc(c.text)}<small>${esc(c.verdict)} · evidence ${(c.refs || []).join(", ") || "none"}</small></div>`).join("")}</details>${v.status === "conflicting" && o.alternative ? `<details open><summary>Independent answer · compare both versions</summary><div class="markdown">${markdown(o.alternative, o.evidence)}</div></details>` : ""}<div class="toolbar"><button class="secondary" data-speak="${o.id}">Read aloud</button><button class="text-button" data-stop-speaking="true">Stop audio</button><button class="secondary" data-copy="${o.id}">Copy</button><button class="secondary" data-export="${o.id}">Download .md</button><button class="secondary" data-pdf="${o.id}">Save as PDF</button></div></article>`;
}
function drawGraph(query = "") {
  const nodes = state.nodes
      .filter((n) => n.label.toLowerCase().includes(query.toLowerCase()))
      .slice(0, 30),
    ids = new Set(nodes.map((n) => n.id));
  const area = $("#graph-area");
  if (!area) return;
  if (!nodes.length) {
    area.innerHTML = empty(
      "⌘",
      query ? "No matching concepts" : "See the connections in your sources",
      query ? "Try another word or clear the search." : "Build a map from a page or video. Use it to explore related ideas and return to the evidence behind each connection.",
    );
    return;
  }
  const pos = new Map(
    nodes.map((n, i) => [
      n.id,
      {
        x: 190 + 125 * Math.cos((i * 2 * Math.PI) / nodes.length),
        y: 140 + 95 * Math.sin((i * 2 * Math.PI) / nodes.length),
      },
    ]),
  );
  area.innerHTML = `<svg class="graph-canvas" viewBox="0 0 380 280" aria-label="Knowledge graph">${state.edges
    .filter((e) => ids.has(e.source) && ids.has(e.target))
    .map(
      (e) =>
        `<line x1="${pos.get(e.source).x}" y1="${pos.get(e.source).y}" x2="${pos.get(e.target).x}" y2="${pos.get(e.target).y}" stroke="#c1cfb2" stroke-width="1.5"/>`,
    )
    .join("")}${nodes
    .map((n, i) => {
      const p = pos.get(n.id);
      return `<g data-node="${esc(n.id)}" role="button" tabindex="0" aria-label="${esc(n.label)}" aria-pressed="${selectedNode === n.id}"><title>${esc(n.label)}</title><circle cx="${p.x}" cy="${p.y}" r="${i === 0 ? 16 : 11}" fill="${i === 0 ? "#263e2e" : "#c3e896"}"/><text text-anchor="middle" x="${p.x}" y="${p.y + 29}">${esc(n.label.slice(0, 24))}</text></g>`;
    })
    .join(
      "",
    )}</svg><p class="muted">Showing ${nodes.length} of ${state.nodes.length} concepts. Select a node for its sources.</p><div id="node-detail"></div>`;
  if (selectedNode) showNode(selectedNode);
}
function showNode(id) {
  selectedNode = id;
  const n = state.nodes.find((n) => n.id === id);
  if (!n || !$("#node-detail")) return;
  document.querySelectorAll(".graph-canvas [data-node]").forEach(node => {
    node.setAttribute("aria-pressed", String(node.dataset.node === id));
  });
  const labels = new Map(state.nodes.map(node => [node.id, node.label]));
  const relations = state.edges.filter(
    (e) => e.source === id || e.target === id,
  );
  $("#node-detail").innerHTML =
    `<div class="concept"><h3>${esc(n.label)}</h3><span class="tag">${esc(n.type)}</span>${relations.map((e) => `<p class="muted">${esc(labels.get(e.source) || e.source)} → ${esc(e.relation)} → ${esc(labels.get(e.target) || e.target)}</p>`).join("")}${n.sources.map((s) => (s.kind === "page" ? `<a class="source-link" href="${esc(sourceURL(s))}" target="_blank" rel="noreferrer">${esc(s.title)}<span>Open page ↗</span></a>` : `<button class="source-link" data-seek="${s.startTime}" data-video="${s.videoId}">${esc(s.title)}<span class="stamp">${time(s.startTime)} ↗</span></button>`)).join("")}</div>`;
}
async function run(mode, query = "", resumeJob = null, sourceReady = false) {
  if (requestBusy) return;
  let currentPageText;
  if (!studioMode && !preview && !sourceReady) await refresh(true);
  if (readingSource() && tabId && !studioMode && !preview) {
    try {
      notice("Reading current page…");
      const capture = await api("REFRESH_PAGE", { tabId, forQuestion: mode === "chat" });
      if (capture?.pageId && capture.pageId !== videoId) return;
      currentPageText = capture?.text;
      if (!currentPageText || !session()) await refresh(true);
    } catch (e) {
      notice(e.message, true);
      return;
    }
  }
  if (!session()) {
    notice(
      readingSource()
        ? "This page has no saved readable text yet. Private or unsupported pages cannot be analyzed."
        : "Open a YouTube video before generating an answer.",
      true,
    );
    return;
  }
  // Try a readable screen before fetching audio. Silent slides/code do not
  // need captions or an audio service to provide useful source material.
  if (
    !studioMode &&
    !preview &&
    !readingSource() &&
    !sourceReady &&
    !resumeJob &&
    !session().transcript?.length &&
    !hasVisualSource(frames)
  ) {
    requestBusy = true;
    const sourceVideo = videoId;
    try {
      notice("Reading the screen…");
      const before = new Set(frames.map((f) => f.id));
      await content("CAPTURE_ONCE");
      for (let i = 0; i < 6 && videoId === sourceVideo; i++) {
        frames = await api("FRAMES", { videoId: sourceVideo });
        if (frames.some((f) => !before.has(f.id))) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      await processFrames();
      await refresh(true);
    } catch (error) {
      notice(error.message, true);
    } finally {
      requestBusy = false;
    }
    if (videoId !== sourceVideo) return;
  }
  if (
    !studioMode &&
    !preview &&
    !readingSource() &&
    !sourceReady &&
    !resumeJob &&
    session() &&
    !session().transcript?.length &&
    !hasVisualSource(frames)
  ) {
    let helperReady = false;
    try {
      const health = await api("MEDIA_HELPER", { operation: "health" });
      helperReady = health.ready && health.paired;
      if (!helperReady)
        notice(
          "Local helper is reachable but is not paired to this extension.",
          true,
        );
    } catch (error) {
      notice(error.message, true);
    }
    if (helperReady) {
      await ingestLink(
        videoId,
        state.settings.audioLanguage || "",
        mode,
        query,
      );
      return;
    }
    return;
  }
  requestBusy = true;
  pauseRequested = false;
  const originVideo = videoId;
  render();
  notice(
    state.settings.sage
      ? "Reading sources, then checking support with SAGE…"
      : "Reading your source evidence…",
  );
  try {
    const existing = resumeJob
      ? (session()?.outputs || []).filter(
          (o) => o.jobId === resumeJob && !o.processing,
        )
      : [];
    let batchIndex = existing.length
        ? Math.max(...existing.map((o) => o.batchIndex)) + 1
        : 0,
      jobId = resumeJob;
    let result;
    do {
      result = await api(readingSource() ? "PAGE_GENERATE" : "GENERATE", {
        pageId: originVideo,
        videoId: originVideo,
        mode,
        query,
        currentPageText,
        batchIndex,
        jobId,
      });
      if (mode === "research") researchResult = result;
      jobId = result.jobId;
      batchIndex++;
      await refresh(true);
      notice(
        result.totalBatches
          ? `Section ${batchIndex} of ${result.totalBatches} saved${batchIndex < result.totalBatches ? " · processing the next section…" : "."}`
          : "Saved. Use the timestamps to inspect your sources.",
      );
    } while (
      result.totalBatches > batchIndex &&
      !pauseRequested &&
      videoId === originVideo
    );
    if (pauseRequested)
      notice(
        "Paused. Completed sections are saved; continue when you’re ready.",
      );
  } catch (e) {
    notice(e.message, true);
  } finally {
    requestBusy = false;
    render();
  }
}
async function processFrames() {
  if (!EXTENDED_BUILD || ocrBusy || document.hidden) return;
  const pending = frames.filter((f) => f.status === "pending");
  if (!pending.length) return;
  ocrBusy = true;
  const codeFrames = [];
  const origin = pending[0].videoId;
  try {
    let index = 0;
    const count = state.settings.profile === "performance" ? 2 : 1;
    const language = state.settings.ocrLanguage || "eng";
    await Promise.all(
      Array.from({ length: count }, async (_, slot) => {
        while (index < pending.length) {
          const frame = pending[index++];
          try {
            const data = await recognize(
              frame.image,
              slot,
              frame.ocrLanguage || language,
            );
            await api("OCR", { id: frame.id, ...data });
            if (
              /\b(?:const|let|function|def|class|import)\b|=>|#include|<\/?[A-Za-z]/.test(
                data.text,
              )
            )
              codeFrames.push(frame.id);
          } catch (e) {
            await api("OCR_FAILED", { id: frame.id });
            notice("Local OCR failed. Retry the frame or use captions.", true);
          }
        }
      }),
    );
    if (
      codeFrames.length &&
      state.settings.autoCode &&
      !requestBusy &&
      state.settings.hasApiKey
    )
      await api("CODE", { videoId: origin, frameIds: codeFrames }).catch((e) =>
        notice(`Automatic code extraction paused: ${e.message}`, true),
      );
  } finally {
    ocrBusy = false;
    await refresh();
  }
}
function findOutput(id) {
  if (researchResult?.id === id) return researchResult;
  const all = [...state.sessions, ...(state.pages || [])].flatMap(
      (s) => s.outputs || [],
    ),
    parts = all.filter((o) => o.jobId === id);
  return parts.length ? combineParts(parts) : all.find((o) => o.id === id);
}
function exportText(o) {
  return `# ${o.mode === "research" ? "YTMind research" : o.evidence[0]?.title || session()?.title || "YTMind notes"}\n\n${o.answer}\n\n---\nSAGE: ${badgeLabels[o.verification?.status] || "Unchecked"}\nSource support is not a guarantee of truth.\n\n## Evidence\n${o.evidence.map((e, i) => `- E${i + 1}: [${e.title}${e.kind === "page" ? "" : " · " + time(e.startTime)}](${sourceURL(e)}) (${e.kind})\n  ${e.text}`).join("\n")}`;
}
function download(text, name, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function openSettings() {
  const s = await api("SETTINGS");
  $("#api-key").value = s.apiKey === LOCAL_GROQ ? "" : s.apiKey;
  $("#api-key").placeholder = s.apiKey === LOCAL_GROQ ? "Configured through .env.local" : "";
  $("#model").value = s.model;
  $("#verifier-model").value = s.verifierModel;
  $("#interval").value = s.interval;
  $("#profile").value = s.profile;
  $("#ocr-language").value = s.ocrLanguage || "eng";
  $("#live-audio-language").value = s.audioLanguage || "";
  $("#deep").checked = s.deep;
  $("#sage").checked = s.sage;
  $("#auto-notes").checked = s.autoNotes;
  $("#auto-code").checked = s.autoCode;
  $("#settings-dialog").showModal();
}
function applyPageSearch() {
  const query = pageQuery.toLocaleLowerCase().trim();
  const pages = new Map((state.pages || []).map((p) => [p.id, p]));
  let count = 0;
  for (const card of document.querySelectorAll("[data-page-id]")) {
    const p = pages.get(card.dataset.pageId);
    card.hidden =
      !`${p?.title} ${p?.url} ${p?.capturedText || p?.text} ${JSON.stringify(p?.activities || [])}`
        .toLocaleLowerCase()
        .includes(query);
    if (!card.hidden) count++;
  }
  if ($("#page-search-count"))
    $("#page-search-count").textContent = query
      ? `${count} matching pages`
      : `${count} saved pages`;
}
document.addEventListener(
  "toggle",
  (e) => {
    if (e.target.dataset?.readingPage && e.target.open) {
      const page = (state.pages || []).find(
        (p) => p.id === e.target.dataset.readingPage,
      );
      e.target.querySelector(".reading-page-body").textContent =
        [
          page?.capturedText || page?.text,
          ...(page?.activities || []).map(
            (a) => `${new Date(a.at).toLocaleString()} - ${a.kind}: ${a.label}`,
          ),
        ]
          .filter(Boolean)
          .join("\n\n") || "Saved text is unavailable.";
    }
  },
  true,
);
function applyLibrarySearch() {
  const matches = searchLibrary(state.sessions, libraryQuery);
  const indexed = new Map(matches.map((m) => [m.videoId, m]));
  for (const card of document.querySelectorAll("[data-library-id]")) {
    const match = indexed.get(card.dataset.libraryId);
    card.hidden = !match;
    const detail = card.querySelector(".library-search-match");
    detail.textContent =
      libraryQuery && match
        ? `${match.kind}${Number.isFinite(match.timestamp) ? " · " + time(match.timestamp) : ""}: ${match.excerpt}`
        : "";
    detail.className = "library-search-match muted";
  }
  const count = $("#library-search-count");
  if (count)
    count.textContent = libraryQuery
      ? `${matches.length} matching video${matches.length === 1 ? "" : "s"}`
      : `${state.sessions.length} saved videos · search titles, transcripts and answers`;
}
document.addEventListener("input", (e) => {
  if (e.target.id === "personal-notes" && session())
    notebookDrafts.set(videoId, e.target.value);
  if (e.target.id === "page-search") {
    pageQuery = e.target.value;
    applyPageSearch();
  }
  if (e.target.id === "library-search") {
    libraryQuery = e.target.value;
    applyLibrarySearch();
  }
});
function renderMoments(query = "") {
  const container = $("#moment-list");
  if (!container) return;
  const all = sourceTimeline(session(), frames);
  const matching = all.filter((m) =>
    m.text.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
  );
  container.innerHTML =
    `<p class="muted">${matching.length} of ${all.length} captured moments</p>` +
    matching
      .map(
        (m) =>
          `<div class="source-proof"><button class="source-link" data-seek="${m.time}" data-video="${esc(m.videoId)}">${time(m.time)} ↗ · ${m.kind}</button><p dir="auto">${esc(m.text)}</p></div>`,
      )
      .join("");
}
document.addEventListener(
  "toggle",
  (e) => {
    if (e.target.id === "full-source-timeline" && e.target.open)
      renderMoments($("#moment-search")?.value || "");
  },
  true,
);
document.addEventListener("input", (e) => {
  if (e.target.id === "moment-search") renderMoments(e.target.value);
});
document.addEventListener("click", async (e) => {
  if (e.target.closest("#access-privacy-open")) {
    await openSettings(); $("#privacy-controls").scrollIntoView({ block: "start" }); return;
  }
  if (e.target.closest("#open-counterexample-lab,#open-counterexample-lab-menu")) {
    if (EXTENDED_BUILD) openCounterexampleLab({ api, session: session(), frames });
    return;
  }
  if (e.target.closest("[data-export-vision]")) {
    download(
      JSON.stringify(
        {
          version: 1,
          videoId,
          title: session()?.title,
          scope:
            "Sampled local classical CV; labels are hypotheses, not semantic understanding. Unobserved video is not covered.",
          frames: frames
            .filter((frame) => frame.visual)
            .map((frame) => ({
              timestamp: frame.timestamp,
              visual: frame.visual,
            })),
        },
        null,
        2,
      ),
      "ytmind-visual-analysis.json",
      "application/json",
    );
    return;
  }
  if (e.target.closest("#download-moments")) {
    const all = sourceTimeline(session(), frames);
    download(
      "# Captured video timeline\n\nOriginal source wording; may not cover the entire video.\n\n" +
        all
          .map((m) => `## ${time(m.time)} · ${m.kind}\n\n${m.text}`)
          .join("\n\n"),
      "ytmind-all-moments.md",
    );
    return;
  }

  const b = e.target.closest("button,[data-node]");
  if (!b) return;
  try {
    if (b.id === "reading-toggle" || b.id === "history-status-toggle") {
      await api("READING_TOGGLE", { enabled: state.readingEnabled === false });
      await refresh(true);
      return;
    }
    if (b.id === "connect-chrome-history") {
      if (!globalThis.chrome?.permissions)
        throw new Error(
          "Open the installed extension to connect Chrome history.",
        );
      const granted = await chrome.permissions.request({
        permissions: ["history"],
      });
      if (!granted) {
        notice("Chrome history was not enabled.");
        return;
      }
      const result = await api("CHROME_HISTORY_SYNC");
      notice(
        `24-hour history enabled � ${result.count} pages. Older browsing history removed; sign-ins preserved.`,
      );
      await refresh(true);
      return;
    }
    if (b.id === "show-chrome-history") {
      const result = await api("CHROME_HISTORY_STATUS");
      const root = $("#chrome-memory");
      root.replaceChildren();
      for (const [title, items] of [
        ["Open tabs", result.tabs || []],
        ["Recent history - last 24 hours", result.entries || []],
      ]) {
        const heading = document.createElement("h4");
        heading.textContent = `${title} (${items.length})`;
        root.append(heading);
        for (const item of items) {
          const row = document.createElement("p"),
            link = document.createElement("a");
          try {
            if (!/^https?:$/.test(new URL(item.url).protocol)) continue;
          } catch {
            continue;
          }
          link.href = item.url;
          link.target = "_blank";
          link.rel = "noreferrer";
          link.textContent = item.title || item.url;
          row.append(
            link,
            document.createTextNode(
              item.lastVisitTime
                ? ` - ${new Date(item.lastVisitTime).toLocaleString()}`
                : "",
            ),
          );
          root.append(row);
        }
      }
      if (!result.enabled) {
        const p = document.createElement("p");
        p.textContent =
          "Enable Chrome history to see previous visits. Page content is available only when captured by YTMind.";
        root.append(p);
      }
      return;
    }
    if (b.id === "export-chrome-history") {
      const result = await api("CHROME_HISTORY_STATUS");
      download(
        JSON.stringify(result, null, 2),
        "ytmind-chrome-history.json",
        "application/json",
      );
      return;
    }
    if (b.id === "export-reading") {
      download(
        JSON.stringify(
          { exportedAt: new Date().toISOString(), pages: state.pages || [] },
          null,
          2,
        ),
        "ytmind-reading-history.json",
        "application/json",
      );
      return;
    }
    if (b.dataset.exportPageJson) {
      const page = (state.pages || []).find(
        (p) => p.id === b.dataset.exportPageJson,
      );
      if (page)
        download(
          JSON.stringify(pageDetailsExport(page), null, 2),
          "ytmind-page-details.json",
          "application/json",
        );
      return;
    }
    if (b.dataset.exportPage) {
      const page = (state.pages || []).find(
        (p) => p.id === b.dataset.exportPage,
      );
      if (page) download(pageDetailsMarkdown(page), "ytmind-page-details.md");
      return;
    }
    if (b.dataset.deletePage) {
      await api("PAGE_DELETE", { id: b.dataset.deletePage });
      await refresh(true);
      return;
    }
    if (b.id === "save-personal-notes") {
      await api("NOTE_SAVE", { videoId, text: $("#personal-notes").value });
      notice("Your notes are saved.");
      await refresh(true);
      return;
    }
    if (b.id === "save-bookmark") {
      if (!studioMode && !preview) {
        const info = await api("CONNECT_VIDEO", { tabId });
        if (info?.videoId !== videoId)
          throw new Error("The video changed. Try again.");
        videoPosition = Math.max(0, Number(info.currentTime) || 0);
      }
      await api("BOOKMARK_ADD", {
        videoId,
        timestamp: videoPosition,
        label: $("#bookmark-label").value || "Saved moment",
      });
      await refresh(true);
      notice("Moment saved in your notebook.");
      return;
    }
    if (b.dataset.deleteBookmark) {
      await api("BOOKMARK_DELETE", { videoId, id: b.dataset.deleteBookmark });
      await refresh(true);
      return;
    }

    if (b.dataset.tab) {
      active = b.dataset.tab;
      location.hash = active;
      signature = "";
      render();
      return;
    }
    if (b.dataset.go) {
      active = b.dataset.go;
      location.hash = active;
      render();
      return;
    }
    if (b.dataset.study) {
      active = "notes";
      location.hash = active;
      render();
      await run(b.dataset.study);
      return;
    }
    if (b.dataset.generate) {
      await run(b.dataset.generate);
      return;
    }
    if (b.dataset.lab) {
      requestBusy = true;
      render();
      notice("Checking source excerpts…");
      try {
        await api("LAB", { videoId, mode: b.dataset.lab });
        await refresh(true);
        notice("Evidence Lab result saved. Inspect the quoted sources.");
      } finally {
        requestBusy = false;
        render();
      }
      return;
    }
    if (b.dataset.resume) {
      await run(b.dataset.mode, "", b.dataset.resume);
      return;
    }
    if (b.dataset.prompt) {
      $("#question").value = b.dataset.prompt;
      $("#question").focus();
      return;
    }
    if (b.dataset.node) {
      showNode(b.dataset.node);
      return;
    }
    if (b.dataset.seek !== undefined) {
      if (b.dataset.video === videoId)
        await content("SEEK", { timestamp: Number(b.dataset.seek) });
      else if (studioMode)
        window.open(
          `https://www.youtube.com/watch?v=${encodeURIComponent(b.dataset.video)}&t=${Math.floor(Number(b.dataset.seek))}s`,
          "_blank",
          "noopener",
        );
      else if (!preview)
        await chrome.tabs.create({
          url: `https://www.youtube.com/watch?v=${b.dataset.video}&t=${Math.floor(Number(b.dataset.seek))}s`,
        });
      return;
    }
    if (b.dataset.researchVideo) {
      const item = state.sessions.find((s) => s.id === b.dataset.researchVideo);
      await api("PIN", { videoId: item.id, pinned: !item.pinned });
      await refresh(true);
      return;
    }
    if (b.dataset.unpin) {
      await api("PIN", { videoId: b.dataset.unpin, pinned: false });
      await refresh(true);
      return;
    }
    if (b.dataset.retryOcr) {
      await api("OCR_RETRY", {
        id: b.dataset.retryOcr,
        language: b.dataset.ocrLanguage,
      });
      await refresh(true);
      return;
    }
    if (b.dataset.stopSpeaking) {
      window.speechSynthesis?.cancel();
      speechEpoch++;
      return;
    }
    if (b.dataset.speak) {
      if (!window.speechSynthesis) {
        notice("Read aloud is not available in this browser.", true);
        return;
      }
      const output = findOutput(b.dataset.speak);
      const container = document.createElement("div");
      container.innerHTML = markdown(output.answer, output.evidence);
      container
        .querySelectorAll("pre, code, .citation")
        .forEach((node) => node.remove());
      const passages =
        (container.textContent || "").match(/.{1,450}(?:\s|$)/g) || [];
      window.speechSynthesis.cancel();
      const token = ++speechEpoch;
      let index = 0;
      const speakNext = () => {
        if (token !== speechEpoch || index >= passages.length) return;
        const utterance = new SpeechSynthesisUtterance(passages[index++]);
        utterance.lang = "en-US";
        utterance.voice =
          window.speechSynthesis
            .getVoices()
            .find((voice) => voice.lang.startsWith("en")) || null;
        utterance.onend = speakNext;
        utterance.onerror = () => {
          if (token === speechEpoch)
            notice(
              "Speech playback stopped. Check browser audio or retry.",
              true,
            );
        };
        window.speechSynthesis.speak(utterance);
      };
      speakNext();
      notice("Reading the English notes aloud using your browser's voice.");
      return;
    }
    if (b.dataset.copy) {
      await navigator.clipboard.writeText(
        exportText(findOutput(b.dataset.copy)),
      );
      notice("Copied notes and source references.");
      return;
    }
    if (b.dataset.export) {
      const o = findOutput(b.dataset.export);
      download(exportText(o), `ytmind-${o.mode}.md`);
      return;
    }
    if (b.dataset.pdf) {
      const output = findOutput(b.dataset.pdf);
      await openPDFExport(
        [output],
        output.evidence?.[0]?.title || session()?.title || "YTMind notes",
      );
      notice(
        "PDF export opened. Choose Save as PDF, then Save in the print dialog.",
      );
      return;
    }
    switch (b.id) {
      case "settings-open":
        await openSettings();
        break;
      case "check-connection": {
        b.disabled = true;
        $("#connection-status").textContent = "Checking Groq…";
        try {
          const models = await api("PROBE", { apiKey: $("#api-key").value });
          $("#available-models").innerHTML = models
            .map((model) => `<option value="${esc(model)}"></option>`)
            .join("");
          const unavailable = [
            $("#model").value,
            $("#verifier-model").value,
          ].filter((id) => !models.includes(id));
          $("#connection-status").textContent =
            `Connected · ${models.length} chat models available.${unavailable.length ? " Choose available replacements for: " + unavailable.join(", ") : " Selected models are available."}`;
        } catch (e) {
          $("#connection-status").textContent = e.message;
        } finally {
          b.disabled = false;
        }
        break;
      }
      case "settings-close":
        $("#settings-dialog").close();
        break;
      case "pin":
        await api("PIN", { videoId, pinned: !session()?.pinned });
        await refresh(true);
        break;
      case "pause-generation":
        pauseRequested = true;
        notice("Will pause after the current section finishes.");
        break;
      case "capture-toggle":
        capture = !capture;
        followRequested = capture;
        await content(capture ? "CAPTURE_START" : "CAPTURE_STOP", {
          interval: state.settings.interval,
          profile: state.settings.profile,
        });
        if (!studioMode && !preview) {
          if (capture)
            await api("AUDIO_START", { videoId, tabId }).catch((e) =>
              notice(e.message, true),
            );
          else await api("AUDIO_STOP");
        }
        render();
        break;
      case "capture-once":
        await content("CAPTURE_ONCE");
        notice("Capturing the current frame. Keep this panel open for OCR.");
        break;
      case "retry-captions":
        await content("RETRY_CAPTIONS");
        notice("Retrying captions. Open YouTube’s transcript panel if needed.");
        break;
      case "extract-graph":
        requestBusy = true;
        render();
        notice("Finding source-backed connections…");
        try {
          await api(readingSource() ? "PAGE_GRAPH" : "GRAPH", {
            videoId,
            pageId: videoId,
          });
          await refresh(true);
          notice("Concepts saved to your graph.");
        } finally {
          requestBusy = false;
          render();
        }
        break;
      case "export-graph":
        download(
          JSON.stringify({ nodes: state.nodes, edges: state.edges }, null, 2),
          "ytmind-graph.json",
          "application/json",
        );
        break;
      case "clear-data":
        if (
          confirm(
            "Delete all sessions, frames, notes and graph data? This cannot be undone.",
          )
        ) {
          if (capture) await content("CAPTURE_STOP");
          capture = false;
          await api("CLEAR");
          notebookDrafts.clear();
          researchResult = null;
          selectedNode = null;
          $("#settings-dialog").close();
          await refresh(true);
          notice("Learning data cleared. Reload the video to start again.");
        }
        break;
      case "remove-key": {
        const value = await api("SETTINGS");
        await api("SAVE_SETTINGS", { value: { ...value, apiKey: "" } });
        $("#api-key").value = "";
        notice("API key removed.");
        break;
      }
    }
  } catch (err) {
    notice(err.message, true);
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  try {
    if (e.target.id === "source-form") {
      const id = sourceId($("#source-url").value);
      await api("SESSION", {
        videoId: id,
        title: $("#source-title").value || "YouTube tutorial",
      });
      localStorage.setItem("ytmind-studio-active", id);
      videoId = id;
      await refresh(true);
      notice("Source connected. Add its transcript or frame images to begin.");
      if ($("#link-auto-ingest").checked && !session()?.transcript.length)
        await ingestLink(id, $("#link-audio-language").value);
    }
    if (e.target.id === "ask-form") await run("chat", $("#question").value);
    if (e.target.id === "research-form")
      await run("research", $("#research-topic").value);
    if (e.target.id === "import-form") {
      await api("IMPORT", { videoId, text: $("#manual-source").value });
      await refresh(true);
      notice(
        "Transcript saved. Supplied timestamps are preserved; plain text starts at 0:00.",
      );
    }
    if (e.target.id === "settings-form") {
      await api("SAVE_SETTINGS", {
        value: {
          apiKey: $("#api-key").value,
          model: $("#model").value,
          verifierModel: $("#verifier-model").value,
          interval: $("#interval").value,
          profile: $("#profile").value,
          ocrLanguage: $("#ocr-language").value,
          audioLanguage: $("#live-audio-language").value,
          deep: $("#deep").checked,
          sage: $("#sage").checked,
          autoNotes: $("#auto-notes").checked,
          autoCode: $("#auto-code").checked,
        },
      });
      $("#settings-dialog").close();
      await refresh(true);
      notice("Settings saved. Open a YouTube video to begin.");
      if (capture && !studioMode && !preview)
        await api("AUDIO_START", { videoId, tabId }).catch((e) =>
          notice(e.message, true),
        );
    }
  } catch (err) {
    notice(err.message, true);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "question")
    questionDrafts.set(renderedVideoId, e.target.value);
  if (e.target.id === "graph-search") drawGraph(e.target.value);
});
document.addEventListener("keydown", (e) => {
  if (
    e.target.id === "question" &&
    (e.ctrlKey || e.metaKey) &&
    e.key === "Enter" &&
    !e.isComposing
  ) {
    e.preventDefault();
    if (!$("#send-question").disabled) $("#ask-form").requestSubmit();
    return;
  }
  const n = e.target.closest("[data-node]");
  if (n && ["Enter", " "].includes(e.key)) {
    e.preventDefault();
    showNode(n.dataset.node);
  }
});
document.addEventListener("focusin", (e) => {
  if (e.target.id === "question")
    $("#ask-form").scrollIntoView({ block: "center", behavior: "smooth" });
});
if (studioMode) {
  document.body.classList.add("studio");
  $("#connect-source").hidden = false;
  $("#preview-label").hidden = false;
  $("#preview-label").textContent =
    "LOCAL WORKSPACE · stored in this browser · requested AI processing uses Groq";
  window.addEventListener("ytmind-local", (e) => {
    if (["FRAME_AVAILABLE", "OUTPUT_AVAILABLE"].includes(e.detail.type))
      refresh();
    if (e.detail.type === "NOTICE") notice(e.detail.text, true);
  });
} else if (preview) $("#preview-label").hidden = false;
else
  chrome.runtime.onMessage.addListener((m) => {
    if (["FRAME_AVAILABLE", "OUTPUT_AVAILABLE"].includes(m.type)) refresh();
    if (m.type === "NOTICE") notice(m.text, true);
  });
await refresh(true);
// Chrome opens the panel directly on toolbar clicks. Start indexing from the
// actual side-panel document, without depending on an action event callback.
if (!studioMode && !preview && location.hash !== "#settings") {
  const contexts = await chrome.runtime
    .getContexts({
      contextTypes: ["SIDE_PANEL"],
      documentUrls: [location.href],
    })
    .catch(() => []);
  if (contexts.length || new URLSearchParams(location.search).has("embedded")) {
    await api("START_ACTIVE_VIDEO").catch((error) =>
      notice(error.message, true),
    );
    await refresh(true);
  }
}
document.addEventListener("change", async (e) => {
  if (e.target.id !== "frame-files") return;
  const origin = videoId,
    files = [...e.target.files].slice(0, 6);
  const timestamp = Math.max(0, Number($("#frame-time").value) || 0);
  const tracker = createVisualTracker();
  try {
    for (const file of files) {
      const image = await fileFrame(file);
      const analysis = await analyzeImage(image);
      const decision = tracker.sample(analysis, timestamp, { manual: true });
      const added = await api("FRAME", {
        videoId: origin,
        timestamp,
        image,
        visual: decision.visual,
        reason: "manual snapshot",
      });
      if (!added?.skipped) decision.commit();
      if (added?.skipped)
        notice(
          "OCR queue is full. Wait for the current frames, then add more.",
          true,
        );
    }
    await refresh(true);
    notice("Images queued for local OCR.");
  } catch (err) {
    notice(err.message, true);
  }
});
if (!preview) {
  const config = await api("SETTINGS");
  if (!config.apiKey || location.hash === "#settings") await openSettings();
}
setInterval(async () => {
  if (capture && !document.hidden)
    content("CAPTURE_START", {
      interval: state.settings.interval,
      profile: state.settings.profile,
    }).catch(() => {
      capture = false;
    });
  if (capture && !studioMode && !preview && !document.hidden)
    audioActive = !!(
      await api("AUDIO_HEARTBEAT", { videoId }).catch(() => null)
    )?.active;
  await refresh();
}, 5000);

let sourceDraft = null;
function closeSourceDraft() {
  if (sourceDraft) {
    sourceDraft.cancelled = true;
    sourceDraft.controller?.abort();
    sourceDraft.recording?.cancel();
  }
  sourceDraft = null;
  $("#source-dialog").close();
}
function openSourceDraft() {
  const s = session();
  if (!s) throw new Error("Connect a video before importing its source.");
  if (sourceDraft) closeSourceDraft();
  sourceDraft = {
    videoId: s.id,
    expectedCreatedAt: s.createdAt,
    expectedVersion: s.transcriptVersion,
    source: "transcript",
    cancelled: false,
  };
  $("#review-source").value = "";
  $("#review-source").disabled = false;
  $("#save-reviewed-source").disabled = true;
  $("#transcribe-audio").hidden = true;
  $("#stop-recording").hidden = true;
  $("#audio-offset").value = "0";
  $("#audio-language").value = "";
  $("#audio-offset").disabled = false;
  $("#source-progress").textContent =
    "Review the source and its timestamps before saving.";
  $("#source-dialog").showModal();
  return sourceDraft;
}
function reviewSegments(segments) {
  // JSON retains subsecond timestamps through review and editing.
  $("#review-source").value = JSON.stringify(segments, null, 2);
  $("#save-reviewed-source").disabled = false;
}
function readyAudio(draft, file) {
  if (draft.cancelled || sourceDraft !== draft) return;
  draft.audio = file;
  $("#stop-recording").hidden = true;
  $("#transcribe-audio").hidden = false;
  $("#source-progress").textContent =
    `Audio ready (${(file.size / 1024 / 1024).toFixed(1)} MB). Transcribe sends this audio to Groq.`;
}
document.addEventListener("change", async (e) => {
  if (!["subtitle-file", "audio-file"].includes(e.target.id)) return;
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const draft = openSourceDraft();
    if (e.target.id === "audio-file") {
      readyAudio(draft, file);
      return;
    }
    if (file.size > 1024 * 1024)
      throw new Error("Choose a subtitle file under 1 MB.");
    const segments = parseTranscript(await file.text());
    if (!draft.cancelled && sourceDraft === draft) reviewSegments(segments);
  } catch (err) {
    if (sourceDraft) $("#source-progress").textContent = err.message;
    else notice(err.message, true);
  } finally {
    e.target.value = "";
  }
});
document.addEventListener("click", async (e) => {
  const id = e.target.closest("button")?.id;
  if (
    ![
      "record-tab-audio",
      "stop-recording",
      "transcribe-audio",
      "save-reviewed-source",
      "source-dialog-close",
    ].includes(id)
  )
    return;
  try {
    if (id === "source-dialog-close") {
      closeSourceDraft();
      return;
    }
    if (id === "record-tab-audio") {
      const draft = openSourceDraft();
      $("#source-progress").textContent =
        "Choose the video tab and enable Share tab audio. Play at normal speed without seeking. Recording stops after 30 minutes or at 24 MB. Enter its video start time before transcribing.";
      const recording = await recordTabAudio({
        onStop: (file) => readyAudio(draft, file),
        onError: (text) => {
          if (sourceDraft === draft) $("#source-progress").textContent = text;
        },
      });
      if (draft.cancelled) recording.cancel();
      else {
        draft.recording = recording;
        $("#stop-recording").hidden = false;
      }
      return;
    }
    if (!sourceDraft) return;
    const draft = sourceDraft;
    if (id === "stop-recording") {
      draft.recording?.stop();
      return;
    }
    if (id === "transcribe-audio") {
      if (draft.controller) return;
      draft.controller = new AbortController();
      $("#transcribe-audio").disabled = true;
      $("#audio-offset").disabled = true;
      $("#source-progress").textContent =
        "Transcribing with Groq… Existing source remains unchanged.";
      try {
        const config = await api("SETTINGS");
        const segments = await transcribeAudio(draft.audio, config.apiKey, {
          privacy: config.privacy,
          signal: draft.controller.signal,
          offset: Number($("#audio-offset").value),
          language: $("#audio-language").value,
        });
        if (draft.cancelled || sourceDraft !== draft) return;
        draft.source = "audio";
        reviewSegments(segments);
        $("#source-progress").textContent =
          `${segments.length} speech segments ready. Review code symbols, commands and timestamps before saving.`;
      } finally {
        draft.controller = null;
        $("#transcribe-audio").disabled = false;
        $("#audio-offset").disabled = false;
      }
      return;
    }
    if (id === "save-reviewed-source") {
      const segments = parseTranscript($("#review-source").value);
      await api("IMPORT_SEGMENTS", {
        videoId: draft.videoId,
        expectedCreatedAt: draft.expectedCreatedAt,
        expectedVersion: draft.expectedVersion,
        segments,
        source: draft.source,
      });
      closeSourceDraft();
      await refresh(true);
      notice("Reviewed transcript saved with its timestamps.");
    }
  } catch (err) {
    if (sourceDraft) $("#source-progress").textContent = err.message;
    else notice(err.message, true);
  }
});
$("#source-dialog").addEventListener("cancel", (e) => {
  e.preventDefault();
  closeSourceDraft();
});
window.addEventListener("pagehide", () => closeSourceDraft());

async function ingestLink(id, language, nextMode = "notes", nextQuery = "") {
  if (requestBusy || linkIngest)
    throw new Error(
      "Finish or cancel the current job before importing another link.",
    );
  const controller = new AbortController();
  linkIngest = controller;
  requestBusy = true;
  const original = session();
  let expectedVersion = original.transcriptVersion;
  try {
    const config = await api("SETTINGS");
    if (!config.apiKey)
      throw new Error(
        "Add your Groq API key in Settings before automatic link processing.",
      );
    if (!studioMode)
      await api("AUDIO_STATE", {
        videoId: id,
        status: "listening",
        message: "Preparing the video’s audio…",
      });
    notice(
      "Fetching the video's audio… This happens locally; private or unavailable sources may fail.",
    );
    let created;
    if (studioMode) {
      const response = await fetch("/api/media", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ videoId: id }),
        signal: controller.signal,
      });
      created = await response.json();
      if (!response.ok)
        throw new Error(created.error || "The media helper is unavailable.");
    } else
      created = await api("MEDIA_HELPER", { operation: "create", videoId: id });
    let job;
    do {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      if (controller.signal.aborted) throw new Error("Link import cancelled.");
      if (studioMode) {
        const check = await fetch(`/api/media/${created.id}`, {
          signal: controller.signal,
        });
        job = await check.json();
        if (!check.ok) throw new Error(job.error || "Video retrieval failed.");
      } else
        job = await api("MEDIA_HELPER", {
          operation: "status",
          jobId: created.id,
        });
      if (job.status === "failed")
        throw new Error(job.error || "Video retrieval failed.");
    } while (job.status === "processing");
    await api("SESSION", {
      videoId: id,
      title: job.metadata.title,
      audioPrimary: job.metadata.audioPrimary,
    });
    let segments = [];
    for (const [index, chunk] of job.chunks.entries()) {
      notice(
        `Understanding the audio · part ${index + 1} of ${job.chunks.length}…`,
      );
      let audioBlob;
      if (studioMode) {
        const response = await fetch(chunk.audioUrl, {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Audio section is unavailable.");
        audioBlob = await response.blob();
      } else {
        const audio = await api("MEDIA_HELPER", {
          operation: "audio",
          jobId: created.id,
          index,
        });
        audioBlob = new Blob(
          [
            Uint8Array.from(atob(audio.base64), (character) =>
              character.charCodeAt(0),
            ),
          ],
          { type: "audio/mpeg" },
        );
      }
      const file = new File([audioBlob], "source.mp3", { type: "audio/mpeg" });
      segments.push(
        ...(await transcribeAudio(file, config.apiKey, {
          privacy: config.privacy,
          offset: chunk.start,
          language,
          signal: controller.signal,
        })),
      );
      await api("IMPORT_SEGMENTS", {
        videoId: id,
        expectedCreatedAt: original.createdAt,
        expectedVersion,
        segments,
        source: "audio",
        coverage: {
          processed: Math.min(chunk.end, job.metadata.duration),
          total: job.metadata.duration,
          status: index === job.chunks.length - 1 ? "complete" : "partial",
        },
      });
      const stored = (await api("STATE")).sessions.find((s) => s.id === id);
      expectedVersion = stored?.transcriptVersion;
      await refresh(true);
    }
    notice("Audio source saved. Generating source-linked notes…");
  } catch (e) {
    throw new Error(
      controller.signal.aborted
        ? "Link import cancelled. Completed source sections remain saved."
        : e.message,
    );
  } finally {
    requestBusy = false;
    linkIngest = null;
    await refresh(true);
  }
  if (videoId === id && nextMode) await run(nextMode, nextQuery, null, true);
}
window.addEventListener("pagehide", () => linkIngest?.abort());

async function runLectureBatch(start = false) {
  if (requestBusy) return;
  requestBusy = true;
  batchRunning = true;
  batchPaused = false;
  try {
    if (start) await api("BATCH_START");
    let job;
    do {
      notice(
        "Lecture agent is reading the next source section and checking its output…",
      );
      job = await api("BATCH_STEP");
      await refresh(true);
      if (job.status === "failed")
        throw new Error(
          job.entries.find((e) => e.error)?.error ||
            "Batch paused after an API failure. Retry the saved batch.",
        );
    } while (job.status !== "complete" && !batchPaused);
    notice(
      job.status === "complete"
        ? "All lecture notes are saved. Export the collection as PDF or ZIP."
        : "Lecture batch paused. Completed sections are saved.",
    );
  } catch (e) {
    notice(e.message, true);
  } finally {
    requestBusy = false;
    batchRunning = false;
    await refresh(true);
  }
}
document.addEventListener("click", async (e) => {
  const button = e.target.closest("button");
  if (!button) return;
  try {
    if (button.id === "batch-start") await runLectureBatch(true);
    if (button.id === "batch-resume") await runLectureBatch();
    if (button.id === "batch-pause") batchPaused = true;
    if (button.id === "batch-discard") {
      await api("BATCH_DISCARD");
      await refresh(true);
    }
    if (button.id === "batch-export") {
      const files = {};
      for (const [i, entry] of (state.batch?.entries || []).entries()) {
        const parts = (
          state.sessions.find((s) => s.id === entry.videoId)?.outputs || []
        ).filter((o) => o.jobId === entry.jobId);
        if (parts.length)
          files[`lecture-${i + 1}-${entry.videoId}.md`] = strToU8(
            `# ${entry.title}\n\n` + exportText(combineParts(parts)),
          );
      }
      if (!Object.keys(files).length)
        throw new Error("Generate lecture notes before exporting.");
      download(zipSync(files), "ytmind-lecture-notes.zip", "application/zip");
    }
    if (button.id === "batch-pdf") {
      const outputs = (state.batch?.entries || []).flatMap((entry) => {
        const parts = (
          state.sessions.find((s) => s.id === entry.videoId)?.outputs || []
        ).filter((o) => o.jobId === entry.jobId);
        return parts.length ? [combineParts(parts)] : [];
      });
      await openPDFExport(outputs, "YTMind lecture notes");
      notice("Lecture PDF export opened. Choose Save as PDF, then Save.");
    }
    if (button.id === "extract-code") {
      if (requestBusy) return;
      requestBusy = true;
      render();
      notice("Extracting verbatim code candidates from screen evidence…");
      try {
        await api("CODE", { videoId });
        await refresh(true);
        notice(
          "Source code candidates saved. Review and download their files.",
        );
      } finally {
        requestBusy = false;
        render();
      }
    }
    if (button.dataset.codeZip) {
      const output = findOutput(button.dataset.codeZip);
      if (!output?.structure?.snippets.length)
        throw new Error("No source-backed code was retained.");
      const files = { "SOURCE.md": strToU8(exportText(output)) };
      for (const snippet of output.structure.snippets)
        files[snippet.fileName] = strToU8(snippet.code);
      download(zipSync(files), "ytmind-source-code.zip", "application/zip");
    }
  } catch (err) {
    notice(err.message, true);
  }
});
window.addEventListener("pagehide", () => {
  batchPaused = true;
});

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) refresh(true);
});

document.addEventListener(
  "toggle",
  (event) => {
    const details = event.target;
    if (!details.matches?.("details[data-history-id]")) return;
    const target = details.querySelector(".history-outputs");
    const record = [...state.sessions, ...(state.pages || [])].find(
      (s) => s.id === details.dataset.historyId,
    );
    target.innerHTML = details.open
      ? (record?.outputs || [])
          .filter((o) => !o.processing)
          .slice()
          .reverse()
          .map(outputHTML)
          .join("")
      : "";
  },
  true,
);

installWorkspaceHub({
  context: () => ({
    kind: workspaceMode,
    title: session()?.title || currentPageTitle,
  }),
  navigate: (tab) => {
    const button = document.querySelector(`.tabs [data-tab="${tab}"]`);
    if (button && !button.hidden) button.click();
  },
});

document.querySelector("#workflow-dashboard-open")?.addEventListener("click", async () => {
  await openIntelligence();
});

function setIntelligenceSource(sourceTab, sourceVideo) {
  const frame = $("#intelligence-frame");
  const url = chrome.runtime.getURL(`video-workspace.html?tab=${sourceTab}&video=${sourceVideo}&dashboard=1&inside=1`);
  if (frame.src !== url) frame.src = url;
}
async function openIntelligence() {
  try {
    if (studioMode || preview) throw new Error("Open a YouTube video in the extension first.");
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const sourceVideo = tab && !tab.incognito && youtubeVideoId(tab.url);
    if (!tab?.id || !sourceVideo) throw new Error("Open a YouTube video to use Video Analysis.");
    setIntelligenceSource(tab.id, sourceVideo);
  } catch (error) {
    notice(error.message, true);
    return;
  }
  notice("");
  $("#workspace").hidden = true;
  $("#intelligence-panel").hidden = false;
  document.querySelector(".tabs [aria-current='page']")?.removeAttribute("aria-current");
  document.querySelector(".tabs .active")?.classList.remove("active");
  $("#intelligence-open").classList.add("active");
  $("#intelligence-open").setAttribute("aria-current", "page");
}
document.querySelector("#intelligence-open").onclick = openIntelligence;
document.querySelector("#intelligence-back").onclick = () => {
  document.querySelector("#intelligence-panel").hidden = true;
  document.querySelector("#workspace").hidden = false;
  $("#intelligence-open").classList.remove("active");
  $("#intelligence-open").removeAttribute("aria-current");
  render();
};
document.querySelector(".tabs").addEventListener("click", (event) => {
  if (event.target.closest("[data-tab]")) {
    document.querySelector("#intelligence-panel").hidden = true;
    document.querySelector("#workspace").hidden = false;
    $("#intelligence-open").classList.remove("active");
    $("#intelligence-open").removeAttribute("aria-current");
  }
});

installBrowserAgent({
  api,
  renderMarkdown: markdown,
  pageContext: async () => {
    if (workspaceMode === "reading" && tabId && videoId) {
      const code = await api("AGENT_PAGE_CONTEXT", {
        tabId,
        url: videoId.slice(5),
      });
      if (code) return code;
      await api("REFRESH_PAGE", { tabId });
      const latest = await api("STATE");
      const page = latest.pages?.find((p) => p.id === videoId);
      return page && { title: page.title, url: page.url, text: page.text };
    }
    return null;
  },
  currentURL: () => session()?.url || "",
  refreshPage: async () => {
    if (!readingSource() || !tabId)
      throw new Error("Open a supported webpage first.");
    await api("REFRESH_PAGE", { tabId });
    await refresh(true);
  },
});

installChromeAutomation({ api });
