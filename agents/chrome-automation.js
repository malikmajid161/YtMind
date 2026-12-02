import { readingURL } from "../shared/web-history.js";
export function browserObservation() {
  if (
    document.querySelector(
      'input[type="password"],input[autocomplete^="cc-"],[data-private="true"]',
    )
  )
    throw new Error("Sensitive page excluded.");
  if (
    /checking your browser|verify you are human|just a moment/i.test(
      document.title,
    )
  )
    throw new Error("Security challenge needs manual attention.");
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let text = "",
    visited = 0;
  while (walker.nextNode() && visited++ < 20000 && text.length < 20000) {
    const n = walker.currentNode,
      p = n.parentElement;
    if (
      !p ||
      p.closest(
        'script,style,noscript,form,input,textarea,select,button,[contenteditable],[role="textbox"],[hidden],[aria-hidden="true"]',
      )
    )
      continue;
    const style = getComputedStyle(p);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      !p.getClientRects().length
    )
      continue;
    text += n.textContent.replace(/\s+/g, " ").trim() + "\n";
  }
  return {
    url: location.href,
    title: document.title,
    text: text.slice(0, 20000),
    coverage:
      text.length >= 20000 || visited >= 20000
        ? "partial"
        : "readable DOM text",
    scrollY: window.scrollY,
    scrollHeight: document.documentElement.scrollHeight,
    viewportHeight: innerHeight,
  };
}
export function browserScroll({ direction, expectedURL }) {
  if (location.href !== expectedURL)
    throw new Error("Page changed before scroll.");
  if (
    document.querySelector(
      'input[type="password"],input[autocomplete^="cc-"],[data-private="true"]',
    )
  )
    throw new Error("Sensitive page excluded.");
  const target =
    direction === "bottom"
      ? Math.max(0, document.documentElement.scrollHeight - innerHeight)
      : 0;
  window.scrollTo({ top: target, behavior: "instant" });
  return { url: location.href, position: window.scrollY, target };
}
function url(value) {
  const normalized = readingURL(value);
  if (
    !normalized ||
    /^[0-9.]+$/.test(new URL(value).hostname) ||
    new URL(value).hostname.includes(":") ||
    /\.(local|internal)$/i.test(new URL(value).hostname) ||
    !new URL(value).hostname.includes(".") ||
    normalized !== new URL(value).href
  )
    throw new Error(
      "Use a public readable HTTP(S) URL without credentials, query or fragment.",
    );
  return normalized;
}
export class ChromeAutomation {
  constructor(chrome, assertEnabled = async () => {}) {
    this.chrome = chrome;
    this.assertEnabled = assertEnabled;
    this.queue = Promise.resolve();
    this.active = new Map();
    this.loaded = false;
  }
  async transaction(fn) {
    const next = this.queue.then(async () => {
      const stored =
        (await this.chrome.storage.session.get("chromeAutomation"))
          .chromeAutomation || [];
      const jobs = stored
        .filter((j) => j.updatedAt > Date.now() - 86400000)
        .slice(-50);
      if (!this.loaded) {
        for (const j of jobs)
          if (j.status === "running") {
            j.status = "interrupted";
            j.error =
              "Extension restarted during task. Inspect the tab before creating another task.";
          }
        this.loaded = true;
      }
      const result = await fn(jobs);
      await this.chrome.storage.session.set({ chromeAutomation: jobs });
      return result;
    });
    this.queue = next.catch(() => {});
    return next;
  }
  async request(m) {
    if (!["cancel", "delete", "history", "status"].includes(m.operation))
      await this.assertEnabled();
    if (m.operation === "tabs")
      return (await this.chrome.tabs.query({}))
        .filter((t) => !t.incognito && readingURL(t.url) === t.url)
        .map((t) => ({ id: t.id, url: t.url, title: t.title }));
    if (m.operation === "create") {
      const action = m.action;
      if (!["open", "read", "scroll-top", "scroll-bottom"].includes(action))
        throw new Error("Unsupported Chrome action.");
      const target = url(m.url);
      if (action !== "open" && (!Number.isSafeInteger(m.tabId) || m.tabId < 0))
        throw new Error("Choose an existing browser tab.");
      if (
        typeof m.requestKey !== "string" ||
        !/^[\w-]{8,100}$/.test(m.requestKey)
      )
        throw new Error("Provide an idempotency key.");
      const plan = {
        action,
        url: target,
        ...(action !== "open" ? { tabId: m.tabId } : {}),
      };
      const planHash = Array.from(
        new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(JSON.stringify(plan)),
          ),
        ),
        (b) => b.toString(16).padStart(2, "0"),
      ).join("");
      return this.transaction((jobs) => {
        const old = jobs.find((j) => j.requestKey === m.requestKey);
        if (old) {
          if (old.planHash !== planHash)
            throw new Error("Idempotency key conflict.");
          return old;
        }
        if (jobs.length >= 50)
          throw new Error("Delete an old Chrome task first.");
        const job = {
          id: crypto.randomUUID(),
          requestKey: m.requestKey,
          plan,
          planHash,
          status: "ready",
          updatedAt: Date.now(),
        };
        jobs.push(job);
        return job;
      });
    }
    if (m.operation === "history")
      return this.transaction((jobs) =>
        jobs
          .slice()
          .reverse()
          .map((j) => ({
            ...j,
            result: j.result ? { ...j.result, text: undefined } : undefined,
          })),
      );
    const job = await this.transaction((jobs) => {
      const job = jobs.find((j) => j.id === m.jobId);
      if (!job) throw new Error("Chrome task unavailable.");
      return structuredClone(job);
    });
    if (m.operation === "status") return job;
    if (m.operation === "delete") {
      if (this.active.has(job.id)) throw new Error("Stop the task first.");
      return this.transaction((jobs) => {
        jobs.splice(
          jobs.findIndex((j) => j.id === job.id),
          1,
        );
        return { deleted: true, tabsRetained: true };
      });
    }
    if (m.operation === "cancel") {
      this.active.get(job.id)?.abort();
      return this.update(job.id, (j) => {
        if (["ready", "running"].includes(j.status)) j.status = "cancelled";
      });
    }
    if (m.operation === "run") {
      if (m.confirmed !== true || m.planHash !== job.planHash)
        throw new Error("Review this exact Chrome plan first.");
      const control = new AbortController();
      await this.transaction((jobs) => {
        const j = jobs.find((j) => j.id === job.id);
        if (j.status !== "ready")
          throw new Error("Only a new ready task can run.");
        if (this.active.size) throw new Error("Another Chrome task is active. Wait or stop it first.");
        j.status = "running";
        j.updatedAt = Date.now();
        this.active.set(job.id, control);
      });
      this.run(job, control).catch(() => {});
      return { ...job, status: "running" };
    }
    throw new Error("Unsupported Chrome automation operation.");
  }
  update(id, fn) {
    return this.transaction((jobs) => {
      const j = jobs.find((j) => j.id === id);
      if (!j) throw new Error("Task expired.");
      fn(j);
      j.updatedAt = Date.now();
      return structuredClone(j);
    });
  }
  async run(job, control) {
    let result = {};
    const check = async () => {
      control.signal.throwIfAborted();
      await this.assertEnabled();
    };
    try {
      await check();
      const p = job.plan;
      if (p.action === "open") {
        const tab = await this.chrome.tabs.create({ url: p.url, active: true });
        result = {
          tabId: tab.id,
          url: tab.url || p.url,
          verification: "Tab created; page load not yet verified.",
        };
        await this.update(job.id, (j) => (j.result = result));
        await check();
        const current = await this.chrome.tabs.get(tab.id);
        if (current.url !== p.url || current.incognito)
          throw new Error("Tab target changed.");
        result.verification =
          "Browser tab URL verified; page content not inspected.";
      } else {
        const before = await this.chrome.tabs.get(p.tabId);
        if (before.incognito || before.url !== p.url)
          throw new Error("Tab changed or is private.");
        await check();
        const [{ result: observed }] =
          await this.chrome.scripting.executeScript({
            target: { tabId: p.tabId },
            func: browserObservation,
          });
        if (observed.url !== p.url)
          throw new Error("Page changed during observation.");
        result = { ...observed, tabId: p.tabId };
        if (p.action.startsWith("scroll-")) {
          await check();
          const current = await this.chrome.tabs.get(p.tabId);
          if (current.url !== p.url)
            throw new Error("Page changed before scroll.");
          const [{ result: position }] =
            await this.chrome.scripting.executeScript({
              target: { tabId: p.tabId },
              func: browserScroll,
              args: [
                {
                  direction: p.action === "scroll-bottom" ? "bottom" : "top",
                  expectedURL: p.url,
                },
              ],
            });
          if (
            position.url !== p.url ||
            Math.abs(position.position - position.target) > 2
          )
            throw new Error("Scroll verification failed.");
          result = {
            url: p.url,
            tabId: p.tabId,
            ...position,
            verification: "Scroll position verified",
          };
        } else result.verification = "Readable page text captured locally";
        const after = await this.chrome.tabs.get(p.tabId);
        if (after.url !== p.url || after.incognito)
          throw new Error("Page changed during action.");
      }
      await check();
      await this.update(job.id, (j) => {
        j.status = "succeeded";
        j.result = result;
      });
    } catch (error) {
      await this.update(job.id, (j) => {
        j.status = control.signal.aborted ? "cancelled" : "needs_attention";
        j.error = error.message || "Task stopped";
        j.result = { ...j.result, ...result };
      });
    } finally {
      this.active.delete(job.id);
    }
  }
}
