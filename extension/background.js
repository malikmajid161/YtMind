import { ChromeAutomation } from "../agents/chrome-automation.js";
import { WorkflowClient } from "../shared/workflow-client.js";
import { agentRequest } from "../agents/browser-agent.js";
import { captureEditorContext } from "../shared/editor-context.js";
import {
  maintainBrowserHistory,
  browserHistoryStatus,
} from "../shared/chrome-history.js";
import { browserTaskRequest } from "../agents/browser-task-client.js";
import { captureReadingText, readingURL } from "../shared/web-history.js";
import { isChallengePage } from "../shared/page-details.js";
import { Store } from "../shared/db.js";
import { createService } from "../shared/service.js";
import { audioCommand, audioClock } from "./capture-audio.js";
import { youtubeVideoId } from "../shared/source.js";
import { connectVideoTab } from "./connection.js";
import { helperRequest } from "../shared/helper-client.js";
import { assertAccess } from "../shared/access-policy.js";
const service = createService({
  store: new Store(),
  readSettings: async () =>
    (await chrome.storage.local.get("settings")).settings,
  useLocalProvider: async () =>
    (await chrome.storage.local.get("workflowServiceConnected")).workflowServiceConnected === true,
  writeSettings: (next) => chrome.storage.local.set({ settings: next }),
  emit: (m) => chrome.runtime.sendMessage(m),
});
const workflowClient = new WorkflowClient();
const chromeAutomation = new ChromeAutomation(chrome, async () => {
  const p = await service.dispatch({ type: "PRIVACY_STATUS" });
  if (!p.web) throw new Error("Web access is off.");
});
const contentTypes = new Set([
  "SESSION",
  "TRANSCRIPT",
  "FRAME",
  "CAPTURE_ERROR",
  "ENDED",
  "DRAWER_PREFERENCE",
]);
async function dispatch(m, sender) {
  const fromContent = !sender.url?.startsWith(chrome.runtime.getURL(""));
  if (sender.id !== chrome.runtime.id) throw new Error("Untrusted sender.");
  if (fromContent) {
    if (m.type === "PRIVACY_STATUS") return service.dispatch(m);
    if (["READING_STATUS", "PAGE_CAPTURE", "PAGE_EVENT"].includes(m.type)) {
      const tab = await chrome.tabs.get(sender.tab?.id);
      if (
        (sender.frameId && sender.frameId !== 0) ||
        sender.tab?.incognito ||
        tab?.incognito ||
        !readingURL(tab?.url)
      )
        throw new Error("This page is excluded from reading history.");
      if (
        ["PAGE_CAPTURE", "PAGE_EVENT"].includes(m.type) &&
        readingURL(m.url) !== readingURL(tab.url)
      )
        throw new Error("Page changed before capture.");
      return service.dispatch(m);
    }
    const url = new URL(sender.url);
    if (url.origin !== "https://www.youtube.com" || !contentTypes.has(m.type))
      throw new Error("Unsupported content request.");
    // MessageSender.url can retain the initial document URL after YouTube's
    // history navigation. Check the live tab URL instead of rejecting new videos.
    const currentTab =
      m.type === "DRAWER_PREFERENCE"
        ? null
        : await chrome.tabs.get(sender.tab.id);
    if (
      m.type !== "DRAWER_PREFERENCE" &&
      youtubeVideoId(currentTab.url) !== m.videoId
    )
      throw new Error("Video changed. Retry on the current video.");
  } else if (!sender.url?.startsWith(chrome.runtime.getURL("")))
    throw new Error("Untrusted extension page.");
  const privacy = await service.dispatch({ type: "PRIVACY_STATUS" });
  assertAccess(privacy, m);
  if (m.type === "PRIVACY_SET") {
    const result = await service.dispatch(m);
    if (
      (await chrome.storage.local.get("workflowServiceConnected"))
        .workflowServiceConnected
    ) {
      await workflowClient
        .json("/access", {
          method: "POST",
          body: { youtube: result.youtube, cloud: result.cloud },
          signal: AbortSignal.timeout(2500),
        })
        .catch(() => {});
    }
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (!result.youtube && youtubeVideoId(tab.url))
        await chrome.tabs
          .sendMessage(tab.id, { type: "PRIVACY_PAUSE" })
          .catch(() => {});
    }
    if (!result.youtube || !result.cloud)
      await audioCommand({ type: "AUDIO_STOP" }, service).catch(() => {});
    await readingBadge();
    return { privacy: result };
  }
  if (m.type === "READING_TOGGLE") {
    const result = await service.dispatch(m);
    await readingBadge();
    return result;
  }
  if (m.type === "CHROME_HISTORY_STATUS") {
    const status = await browserHistoryStatus(chrome);
    const tabs = await chrome.tabs.query({});
    return {
      ...status,
      tabs: tabs
        .filter((t) => !t.incognito && /^https?:/.test(t.url || ""))
        .map((t) => ({ title: t.title, url: t.url, active: t.active })),
    };
  }
  if (m.type === "CHROME_HISTORY_SYNC") {
    const result = await maintainBrowserHistory(chrome);
    await service.dispatch({ type: "RETENTION_ENABLE" });
    return result;
  }
  if (m.type === "CHROME_AUTOMATION") return chromeAutomation.request(m);
  if (m.type === "WORKFLOW_OPEN") {
    const tab = await chrome.tabs.get(m.tabId);
    if (tab.incognito || !youtubeVideoId(tab.url))
      throw new Error("Open a YouTube video first.");
    await chrome.tabs.create({
      url: chrome.runtime.getURL(
        `video-workspace.html?tab=${tab.id}&dashboard=1`,
      ),
    });
    return { opened: true };
  }
  if (m.type === "AGENT_STORYBOARD") {
    const tab = await chrome.tabs.get(m.tabId);
    if (tab.incognito || youtubeVideoId(tab.url) !== m.videoId)
      throw new Error("Source video changed.");
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => {
        const player = document.querySelector("#movie_player");
        const response = player?.getPlayerResponse?.();
        return {
          videoId: response?.videoDetails?.videoId,
          spec: response?.storyboards?.playerStoryboardSpecRenderer?.spec || "",
          duration: Number(response?.videoDetails?.lengthSeconds || 0),
        };
      },
    });
    if (result?.videoId !== m.videoId)
      throw new Error("Storyboard does not match this video.");
    return result;
  }
  if (m.type === "AGENT_FRAME") {
    const tab = await chrome.tabs.get(m.tabId);
    if (tab.incognito || !m.videoId || youtubeVideoId(tab.url) !== m.videoId)
      throw new Error("The source video changed. Reopen the video workspace.");
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: "AGENT_FRAME",
      videoId: m.videoId,
      nameplate: m.nameplate === true,
    });
    if (result?.error || !result?.image)
      throw new Error(
        result?.error || "The player could not be reached. Reload YouTube.",
      );
    return result;
  }
  if (m.type === "BROWSER_AGENT") return agentRequest(m);
  if (m.type === "BROWSER_TASK") return browserTaskRequest(m);
  if (m.type === "AGENT_PAGE_CONTEXT") {
    const tab = await chrome.tabs.get(m.tabId);
    const url = readingURL(tab.url);
    if (tab.incognito || !url || url !== readingURL(m.url))
      throw new Error(
        "The source page changed or is excluded. Return to your code page and retry.",
      );
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: captureEditorContext,
    });
    if (readingURL(result?.url) !== url)
      throw new Error(
        "The page changed during code capture. Retry on the code page.",
      );
    if (result.notebook && !result.blocks?.length)
      throw new Error(
        "No notebook source cells could be read. Expand the code cells and retry, or attach an exported notebook as text. Output logs will not be sent as code.",
      );
    if (!result.blocks?.length) return null;
    return {
      title: result.title,
      url,
      text: result.blocks
        .map(
          (block, i) =>
            `SOURCE CODE BLOCK ${i + 1}\nCapture: ${block.coverage}\n${block.text}`,
        )
        .join("\n\n"),
      codeBlocks: result.blocks.length,
    };
  }
  if (m.type === "REFRESH_PAGE") {
    const tab = await chrome.tabs.get(m.tabId);
    if (tab.incognito || !readingURL(tab.url))
      throw new Error(
        "This page cannot be saved. Open a readable article instead.",
      );
    if (m.forQuestion === true) {
      const { enabled } = await service.dispatch({ type: "READING_STATUS" });
      if (!enabled)
        throw new Error("Enable reading capture to ask about this page.");
      const frames = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: captureReadingText,
        args: [true],
      });
      const main = frames.find((frame) => frame.frameId === 0);
      const current = await chrome.tabs.get(tab.id);
      if (!main || main.result?.url !== current.url || current.url !== tab.url)
        throw new Error("The page changed during capture. Try again.");
      if (main.result.private || isChallengePage(tab.title, main.result.text))
        throw new Error(
          "YTMind cannot read private forms or browser verification pages.",
        );
      const text = [
        ...new Set(
          frames
            .map(({ result }) => result)
            .filter(
              (result) =>
                result &&
                !result.private &&
                readingURL(result.url) &&
                !isChallengePage("", result.text),
            )
            .map((result) => result.text)
            .filter(Boolean),
        ),
      ]
        .join("\n\n")
        .slice(0, 40000);
      if (!text.replace(/skip to (?:main )?content/gi, "").trim())
        throw new Error(
          "No readable question found. Bring it into view or paste it into Ask.",
        );
      const pageId = `page:${readingURL(tab.url)}`;
      await service.dispatch({
        type: "PAGE_CAPTURE",
        url: tab.url,
        title: tab.title,
        text,
        visitToken: main.documentId,
        questionCapture: true,
      });
      return { pageId, text };
    }
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "READ_PAGE_NOW" });
    } catch (error) {
      if (
        !/Receiving end does not exist|Could not establish connection/i.test(
          error.message,
        )
      )
        throw error;
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["web-content.js"],
      });
      await chrome.tabs.sendMessage(tab.id, { type: "READ_PAGE_NOW" });
    }
    return { checked: true };
  }
  if (m.type === "MEDIA_HELPER") return helperRequest(m);
  if (m.type === "DRAWER_PREFERENCE") {
    if (m.width !== undefined) {
      if (!Number.isFinite(m.width) || m.width < 200 || m.width > 4096)
        throw new Error("Invalid drawer width.");
      await chrome.storage.local.set({ drawerWidth: Math.round(m.width) });
    }
    const value = await chrome.storage.local.get("drawerWidth");
    return {
      width: Number.isFinite(value.drawerWidth) ? value.drawerWidth : 460,
    };
  }
  if (m.type === "START_ACTIVE_VIDEO") {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    await startVideo(tab);
    return { started: !!tab?.id && !!youtubeVideoId(tab.url) };
  }
  if (m.type === "CONNECT_VIDEO") {
    const info = await connectVideoTab(m.tabId);
    if (info?.videoId && !info.navigating) {
      await service.dispatch({
        type: "SESSION",
        videoId: info.videoId,
        title: info.title,
      });
      if (privacy.youtube && privacy.cloud) {
        const ready = await workflowClient.json("/access", {
          method: "POST",
          body: { youtube: true, cloud: true },
          signal: AbortSignal.timeout(2500),
        }).then(() => true, () => false);
        await chrome.storage.local.set({ workflowServiceConnected: ready });
      }
      void service.prepareVideoOutputs(info.videoId);
    }
    return info;
  }
  if (["AUDIO_START", "AUDIO_STOP", "AUDIO_HEARTBEAT"].includes(m.type))
    return audioCommand(m, service);
  if (m.type === "AUDIO_CLOCK") return audioClock(m, service);
  if (m.type === "NOTICE_INTERNAL") {
    await chrome.runtime
      .sendMessage({ type: "NOTICE", text: String(m.text).slice(0, 500) })
      .catch(() => {});
    return;
  }
  if (m.type === "GENERATE" && m.mode === "notes" && youtubeVideoId(`https://www.youtube.com/watch?v=${m.videoId}`) === m.videoId) {
    const key = `speakerSnapshots:${m.videoId}`;
    const data = await chrome.storage.local.get(key);
    const speakerLabels = (data[key] || []).filter(({ name }) => name)
      .map(({ name, timestamp }) => ({ name, timestamp }));
    return service.dispatch({ ...m, speakerLabels });
  }
  return service.dispatch(m);
}
chrome.runtime.onMessage.addListener((m, sender, respond) => {
  if (
    !m?.type ||
    m.target === "offscreen" ||
    ["FRAME_AVAILABLE", "OUTPUT_AVAILABLE", "NOTICE"].includes(m.type)
  )
    return;
  if (m.type === "OPEN" && sender.id === chrome.runtime.id && sender.tab) {
    if (
      /^https?:/.test(sender.url || "") &&
      !sender.url.startsWith("https://www.youtube.com/")
    ) {
      // Invoke directly from the click message to preserve Chrome's user gesture.
      chrome.sidePanel.open({ windowId: sender.tab.windowId }).then(
        () => respond({ ok: true }),
        (error) => respond({ error: error.message }),
      );
      return true;
    }
    chrome.tabs.sendMessage(sender.tab.id, { type: "OPEN_DRAWER" }).then(
      () => respond({ ok: true }),
      () =>
        respond({
          error: "Reload YTMind in chrome://extensions to reconnect this page.",
        }),
    );
    return true;
  }
  dispatch(m, sender).then(
    (data) => respond({ ok: true, data }),
    (e) => (
      console.warn("YTMind request failed", m.type, m.videoId || "", e.message),
      respond({
        error:
          e.name === "QuotaExceededError"
            ? "Storage is full. Export your notes, then clear data in Settings."
            : e.message,
      })
    ),
  );
  return true;
});
const configurePanel = () =>
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((error) => console.error("YTMind panel setup:", error.message));
configurePanel();
async function readingBadge() {
  const { enabled } = await service.dispatch({ type: "READING_STATUS" });
  await chrome.action?.setBadgeText?.({ text: enabled ? "ON" : "OFF" });
  await chrome.action?.setBadgeBackgroundColor?.({
    color: enabled ? "#34513d" : "#6f6f6f",
  });
  await chrome.action?.setTitle?.({
    title: `YTMind · Reading history ${enabled ? "on" : "paused"}`,
  });
}
readingBadge().catch(() => {});
async function startVideo(tab, audio = true) {
  const privacy = await service.dispatch({ type: "PRIVACY_STATUS" });
  assertAccess(privacy, { type: "START_ACTIVE_VIDEO" });
  audio = audio && privacy.cloud;
  if (!tab?.id || !youtubeVideoId(tab.url)) return;
  const info = await connectVideoTab(tab.id);
  if (!info?.videoId || info.navigating) return;
  await service.dispatch({
    type: "SESSION",
    videoId: info.videoId,
    title: info.title,
  });
  const config = await service.dispatch({ type: "SETTINGS" });
  const s = await service.dispatch({
    type: "SOURCE_STATE",
    videoId: info.videoId,
  });
  if (s?.transcriptCount) void service.prepareVideoOutputs(info.videoId);
  await chrome.tabs.sendMessage(tab.id, {
    type: "CAPTURE_START",
    videoId: info.videoId,
    interval: config.interval,
    profile: config.profile,
  });
  if (audio && config.apiKey && !s?.transcriptCount) {
    const health = await helperRequest({ operation: "health" }).catch(
      () => null,
    );
    if (health?.ready && health?.paired) {
      await service.dispatch({
        type: "AUDIO_STATE",
        videoId: info.videoId,
        status: "idle",
        message:
          "Full-video audio is available. Generate notes to transcribe it with Groq.",
      });
      return;
    }
  }
  if (audio && config.apiKey && !s?.transcriptCount)
    await audioCommand(
      { type: "AUDIO_START", tabId: tab.id, videoId: info.videoId },
      service,
    ).catch((e) =>
      chrome.runtime
        .sendMessage({ type: "NOTICE", text: e.message })
        .catch(() => {}),
    );
  else if (audio && !config.apiKey)
    await service.dispatch({
      type: "AUDIO_STATE",
      videoId: info.videoId,
      status: "needs-key",
      message:
        "Save your Groq API key in extension Settings to transcribe this video's audio.",
    });
}
chrome.action?.onClicked.addListener((tab) => {
  chrome.sidePanel
    .open({ windowId: tab.windowId })
    .then(() => startVideo(tab))
    .catch((error) => console.error("YTMind panel opening:", error.message));
});
const cleanup = async () => {
  const privacy = await service.dispatch({ type: "PRIVACY_STATUS" });
  return Promise.allSettled([
    service.cleanup(),
    ...(privacy.web ? [maintainBrowserHistory(chrome)] : []),
  ]);
};
chrome.runtime.onInstalled.addListener(async (details) => {
  if (details?.reason === "install") {
    const existing =
      (await chrome.storage.local.get("settings")).settings || {};
    if (existing.privacy === undefined)
      await chrome.storage.local.set({
        settings: {
          ...existing,
          privacy: { youtube: true, web: false, desktop: false, cloud: false },
        },
      });
  }
  configurePanel();
  chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  chrome.alarms.create("cleanup", { periodInMinutes: 5 });
  cleanup();
  // Updating/reloading an extension does not refresh existing YouTube tabs.
  // Reattach their content script so the on-page launcher returns immediately.
  chrome.tabs
    .query({ url: ["http://*/*", "https://*/*"] })
    .then((tabs) =>
      Promise.allSettled(
        tabs
          .filter(
            (tab) =>
              !tab.incognito &&
              (youtubeVideoId(tab.url) || readingURL(tab.url)),
          )
          .map((tab) =>
            chrome.scripting.executeScript({
              target: { tabId: tab.id },
              files: [
                youtubeVideoId(tab.url) ? "content.js" : "web-content.js",
              ],
            }),
          ),
      ),
    )
    .catch(() => {});
});
chrome.runtime.onStartup.addListener(cleanup);
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "cleanup") cleanup();
});
export { dispatch };
