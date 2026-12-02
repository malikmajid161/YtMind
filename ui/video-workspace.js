import { RunJournal } from "../shared/run-journal.js";
import { installIntelligenceDashboard } from "./intelligence-dashboard.js";
import { defaultVisionModel, detectObjects } from "../cv/object-detection.js";
import { videoTasks } from "../agents/video-tasks.js";
import { runVideoAgent, stages } from "../agents/video-pipeline.js";
import { lookupClaims } from "../agents/claim-lookup.js";
import { complete } from "../agents/groq.js";
import { analyzeImage } from "../cv/vision-image.js";
import { createVisualTracker, visualTimeline } from "../cv/vision.js";
import { youtubeVideoId } from "../shared/source.js";

const $ = (selector) => document.querySelector(selector);
let tabId = Number(new URLSearchParams(location.search).get("tab"));
const start = $("#start");
const task = $("#task");
let controller;
let videoId;
let shown = 0;
const journal = new RunJournal();
let runId;
const eventsView = document.querySelector("#run-events");
function showEvent(event) {
  const item = node(
    "li",
    `${new Date(event.at).toLocaleTimeString()} · ${event.detail}`,
  );
  eventsView.append(item);
}

const node = (tag, text) => {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  return el;
};
const stamp = (seconds) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
const percent = (fraction) => `${Math.round(fraction * 100)}%`;
const api = async (type, fields = {}) => {
  const result = await chrome.runtime.sendMessage({ ...fields, type });
  if (!result?.ok)
    throw new Error(result?.error || "YTMind could not complete the request.");
  return result.data;
};
function showView(name) {
  $("#activity").hidden = name === "dashboard";
  for (const button of document.querySelectorAll("[data-view]")) {
    const selected = button.dataset.view === name;
    button.setAttribute("aria-pressed", String(selected));
    $(`#${button.dataset.view}`).hidden = !selected;
  }
}
for (const button of document.querySelectorAll("[data-view]")) {
  button.onclick = () => showView(button.dataset.view);
}
$("#open-settings").onclick = () => chrome.runtime.openOptionsPage();
for (const [id, spec] of Object.entries(videoTasks))
  task.add(new Option(spec.label, id));
task.onchange = () => {
  $("#language-field").hidden = !videoTasks[task.value].language;
};
$("#vision-model").value =
  (await chrome.storage.local.get("videoVisionModel")).videoVisionModel ||
  defaultVisionModel;
$("#vision-model").onchange = (event) => {
  chrome.storage.local.set({
    videoVisionModel: event.target.value.trim() || defaultVisionModel,
  });
};
const steps = stages.map((stage) => node("li", stage));
$("#stages").append(...steps);

const frameCard = (frame, caption) => {
  const card = node("article");
  const img = node("img");
  img.src = frame.image;
  img.alt = `Sample at ${stamp(frame.timestamp)}`;
  card.append(img, node("h3", caption));
  return card;
};
function render({ stage, status, detail, frames, total, output }) {
  steps.forEach((step, index) => {
    step.dataset.done = status === "complete" || index < stage;
    step.dataset.status = index === stage ? status : "";
    if (index === stage && status === "running")
      step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  });
  $("#status").textContent = detail;
  $("#progress").max = total;
  $("#progress").value = frames.length;
  for (const frame of frames.slice(shown)) {
    $("#thumbnails").append(frameCard(frame, stamp(frame.timestamp)));
  }
  shown = frames.length;
  if (!output) return;
  for (const scene of output.scenes) {
    const frame = scene.representative;
    const card = frameCard(
      frame,
      `${stamp(scene.start)} – ${stamp(scene.end)}`,
    );
    card.append(
      node(
        "p",
        `${scene.labels.join(", ")} · ${percent(frame.visual.confidence)} layout confidence`,
      ),
    );
    for (const region of frame.visual.regions) {
      card.append(
        node(
          "p",
          `${region.label || region.kind || "Region"} · ${percent(region.strength)} region strength`,
        ),
      );
    }
    for (const object of scene.objects ?? []) {
      card.append(
        node(
          "p",
          `${object.label} · ${percent(object.confidence)} model confidence`,
        ),
      );
    }
    if (scene.objectError)
      card.append(
        node("p", `Object detection unavailable. ${scene.objectError}`),
      );
    $("#scenes").append(card);
  }
  $("#references").replaceChildren();
  const urls = new Map(
    output.sources
      .flatMap((source) => source.pages)
      .filter((page) => /^https:\/\/en\.wikipedia\.org\//.test(page.url))
      .map((page) => [page.url, page.title]),
  );
  for (const [url, title] of urls) {
    const item = node("li");
    const link = node("a", title);
    link.href = url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    item.append(link);
    $("#references").append(item);
  }
  $("#answer-text").textContent = output.answer;
  $("#answer").hidden = false;
  if (
    status === "complete" &&
    modeDuringRun !== "scenes" &&
    !$("#vision").hidden
  )
    showView("agent");
}
let modeDuringRun;
function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

$("#run").onsubmit = async (event) => {
  event.preventDefault();
  if (controller || !videoId) return;
  modeDuringRun = task.value;
  const language = $("#language").value.trim();
  if (videoTasks[modeDuringRun].language && !language) {
    $("#status").textContent = "Enter a target language.";
    return;
  }
  controller = new AbortController();
  const { signal } = controller;
  eventsView.replaceChildren();
  const tracker = createVisualTracker();
  start.disabled = task.disabled = true;
  $("#cancel").disabled = false;
  for (const selector of ["#thumbnails", "#scenes"])
    $(selector).replaceChildren();
  $("#answer").hidden = true;
  shown = 0;
  showView("vision");
  $("#progress").value = 0;
  $("#status").textContent = "Preparing video agent…";
  try {
    runId = await journal.create(videoId, modeDuringRun);
    const local = videoTasks[modeDuringRun].local;
    const detect = $("#detect-objects").checked;
    const settings = local && !detect ? null : await api("SETTINGS");
    if (settings && (settings.privacy?.cloud === false || !settings.apiKey)) {
      throw new Error("Enable Cloud AI and add a Groq key in Settings.");
    }
    const reason = async (system, evidence, options) => {
      signal.throwIfAborted();
      const config = await api("SETTINGS");
      if (config.privacy && (!config.privacy.youtube || !config.privacy.cloud))
        throw new Error("Enable YouTube and Cloud AI access in Settings.");
      return complete(
        config,
        system,
        Array.isArray(evidence) && evidence[0]?.type === "text"
          ? evidence
          : JSON.stringify(evidence),
        {
          ...options,
          fetcher: (url, init) =>
            fetch(url, {
              ...init,
              signal: AbortSignal.any([signal, init.signal]),
            }),
        },
      );
    };
    await runVideoAgent({
      mode: modeDuringRun,
      language,
      signal,
      publish: async (state) => {
        const event = await journal.append(runId, state);
        showEvent(event);
        render(state);
      },
      tools: {
        extract: async (index) => {
          if (index > 0) await delay(1000, signal);
          return api("AGENT_FRAME", { tabId, videoId });
        },
        analyze: async (frame) => {
          const decision = tracker.sample(
            await analyzeImage(frame.image),
            frame.timestamp,
            { manual: true },
          );
          decision.commit();
          return { ...frame, visual: decision.visual };
        },
        scenes: visualTimeline,
        transcript: () => api("AGENT_TRANSCRIPT", { videoId }),
        reason,
        detect: detect
          ? (frame) =>
              detectObjects(
                frame,
                reason,
                $("#vision-model").value.trim() || defaultVisionModel,
              )
          : undefined,
        lookup: async (queries) => {
          const config = await api("SETTINGS");
          if (
            config.privacy &&
            (!config.privacy.youtube || !config.privacy.cloud)
          )
            throw new Error("Enable YouTube and Cloud AI access in Settings.");
          return lookupClaims(queries, signal);
        },
        format: ({ scenes, answer, frames, sources }) => ({
          scenes,
          sources,
          answer:
            answer ??
            `Detected ${scenes.length} visual scene groups across ${frames.length} samples from ${stamp(frames[0].timestamp)} to ${stamp(frames.at(-1).timestamp)}. See Computer vision for the scene cards.`,
        }),
      },
    });
  } catch (error) {
    if (runId)
      await journal.append(runId, {
        status: signal.aborted ? "cancelled" : "failed",
        detail: error.message,
      });
    $("#status").textContent = signal.aborted ? "Cancelled" : error.message;
  } finally {
    start.disabled = task.disabled = false;
    $("#cancel").disabled = true;
    controller = null;
  }
};
$("#cancel").onclick = () => controller?.abort();
window.addEventListener("pagehide", () => controller?.abort());

const dashboardFirst = new URLSearchParams(location.search).get("dashboard") === "1";
if (dashboardFirst) {
  document.body.classList.add("dashboard-first");
  showView("dashboard");
  const tools = document.createElement("details");
  tools.className = "advanced-tools";
  const summary = document.createElement("summary");
  summary.textContent = "More tools";
  const navigation = document.querySelector("main > nav");
  navigation.before(tools);
  tools.append(summary, navigation);
}
try {
  if (!Number.isInteger(tabId) || tabId <= 0) {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    tabId = activeTab?.id;
  }
  if (tabId) {
    const candidate = await chrome.tabs.get(tabId);
    if (!youtubeVideoId(candidate.url)) {
      const videos = await chrome.tabs.query({ url: "https://www.youtube.com/*", currentWindow: true });
      const valid = videos.filter(t => !t.incognito && youtubeVideoId(t.url));
      if (valid.length === 1) tabId = valid[0].id;
    }
  }
  if (!Number.isInteger(tabId) || tabId <= 0)
    throw new Error("Open this workspace from the YTMind toolbar popup.");
  const tab = await chrome.tabs.get(tabId);
  videoId = !tab.incognito && youtubeVideoId(tab.url);
  if (!videoId)
    throw new Error("Open a YouTube video and launch YTMind again.");
  await api("CONNECT_VIDEO", { tabId });
  $("#source").textContent = tab.title || videoId;
  installIntelligenceDashboard({ api, tabId, videoId });
  if (new URLSearchParams(location.search).get("dashboard") === "1")
    showView("dashboard");
  const previous = await journal.latest(videoId);
  if (previous) {
    for (const event of previous.events) showEvent(event);
    task.value = previous.mode;
    task.onchange();
    if (previous.snapshot?.output) render(previous.snapshot);
    if (previous.status === "running")
      $("#status").textContent =
        "Previous run interrupted. Run again to capture fresh evidence. Saved activity is shown below.";
  }
  start.disabled = false;
} catch (error) {
  $("#source").textContent = error.message;
}
