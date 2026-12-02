import { isChallengePage, pageIdentity } from "../shared/page-details.js";
import { readingURL, extractReadingText } from "../shared/web-history.js";
import { extensionAvailable, listenToExtension } from "./extension-context.js";

function installReading() {
  globalThis.ytmindReadingLifetime?.abort();
  if (/(^|\.)whatsapp\.com$/i.test(location.hostname)) {
    document.querySelectorAll("#ytmind-page-launcher").forEach((element) => element.remove());
    return;
  }
  const lifetime = new AbortController();
  globalThis.ytmindReadingLifetime = lifetime;
  // The launcher does not collect text, so it also works on history-excluded sites.
  const launcher = document.createElement("div");
  launcher.id = "ytmind-page-launcher";
  const launcherRoot = launcher.attachShadow({ mode: "open" });
  launcherRoot.innerHTML = `<style>:host{all:initial;position:fixed;right:18px;bottom:24px;z-index:2147483647}button{font:600 14px system-ui;cursor:pointer;background:#34513d;color:white;border:1px solid #b7c9ba;border-radius:24px;padding:12px 16px;box-shadow:0 3px 14px #0003}button:focus-visible{outline:3px solid #84b7ff;outline-offset:3px}p{font:13px system-ui;background:white;color:#222;max-width:240px;padding:8px;border-radius:8px}</style><button type="button" title="Open YTMind workspace">YTMind</button><p hidden role="status"></p>`;
  const robot = launcherRoot.querySelector("button");
  robot.textContent = "🤖";
  robot.setAttribute("aria-label", "YTMind");
  robot.title = "Open YTMind · drag to move";
  robot.style.cssText = "width:46px;height:46px;padding:0;font-size:28px;border-radius:50%;touch-action:none;cursor:grab;user-select:none";
  let drag = null;
  let moved = false;
  let preferredPosition = null;
  robot.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const rect = launcher.getBoundingClientRect();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.left, top: rect.top };
    moved = false;
    robot.setPointerCapture(event.pointerId);
  });
  robot.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5 && !moved) return;
    moved = true;
    preferredPosition = {
      left: Math.max(8, Math.min(innerWidth - 54, drag.left + event.clientX - drag.x)),
      top: Math.max(8, Math.min(innerHeight - 54, drag.top + event.clientY - drag.y)),
    };
    launcher.style.left = preferredPosition.left + "px";
    launcher.style.top = preferredPosition.top + "px";
    launcher.style.right = launcher.style.bottom = "auto";
  });
  const endDrag = () => {
    drag = null;
    schedulePlacement();
  };
  robot.addEventListener("pointerup", endDrag);
  robot.addEventListener("pointercancel", endDrag);
  robot.addEventListener("lostpointercapture", endDrag);
  robot.addEventListener("click", async (event) => {
    if (moved && event.detail !== 0) {
      moved = false;
      return;
    }
    const status = launcherRoot.querySelector("p");
    try {
      const reply = await chrome.runtime.sendMessage({ type: "OPEN" });
      if (reply?.error) throw new Error(reply.error);
      status.hidden = true;
    } catch (error) {
      status.textContent = extensionAvailable()
        ? `${error.message} Open YTMind from the Chrome toolbar.`
        : "YTMind was updated. Refresh this page to reconnect.";
      status.hidden = false;
    }
  });
  document.documentElement.append(launcher);
  let placementFrame;
  function placeLauncher() {
    placementFrame = null;
    if (document.hidden || drag) return;
    const button = launcherRoot.querySelector("button");
    const width = button.offsetWidth || 100;
    const height = button.offsetHeight || 44;
    const margin = 12;
    const obstacles = [...document.querySelectorAll(
      'button,a[href],input,select,textarea,[role="button"],[role="combobox"],[role="checkbox"],[role="radio"],[contenteditable="true"]',
    )].flatMap((element) => {
      const rect = element.getBoundingClientRect();
      return rect.width && rect.height && rect.bottom > 0 &&
        rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
        ? [rect] : [];
    });
    const right = innerWidth - width - margin;
    let position;
    if (preferredPosition) {
      const left = Math.max(margin, Math.min(right, preferredPosition.left));
      const top = Math.max(margin, Math.min(innerHeight - height - margin, preferredPosition.top));
      if (!obstacles.some((rect) =>
        left < rect.right + margin && left + width > rect.left - margin &&
        top < rect.bottom + margin && top + height > rect.top - margin))
        position = { left, top };
    }
    for (let top = innerHeight - height - margin; top >= margin && !position; top -= height + margin) {
      for (const left of [right, margin]) {
        if (left < margin) continue;
        const overlaps = obstacles.some((rect) =>
          left < rect.right + margin && left + width > rect.left - margin &&
          top < rect.bottom + margin && top + height > rect.top - margin);
        if (!overlaps) {
          position = { left, top };
          break;
        }
      }
    }
    launcher.style.visibility = position ? "visible" : "hidden";
    if (position) {
      launcher.style.left = position.left + "px";
      launcher.style.top = position.top + "px";
      launcher.style.right = "auto";
      launcher.style.bottom = "auto";
    }
  }
  function schedulePlacement() {
    if (!placementFrame) placementFrame = requestAnimationFrame(placeLauncher);
  }
  window.addEventListener("resize", schedulePlacement, { signal: lifetime.signal });
  document.addEventListener("scroll", schedulePlacement, { capture: true, passive: true, signal: lifetime.signal });
  document.addEventListener("click", schedulePlacement, { signal: lifetime.signal });
  const placementTimer = setInterval(schedulePlacement, 1500);
  placeLauncher();
  lifetime.signal.addEventListener("abort", () => {
    cancelAnimationFrame(placementFrame);
    clearInterval(placementTimer);
    launcher.remove();
  });
  const visitToken =
    crypto.randomUUID?.() ||
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (value) =>
      value.toString(16).padStart(2, "0"),
    ).join("");
  let busy = false;
  async function capturePage() {
    if (!extensionAvailable()) {
      lifetime.abort();
      return;
    }
    if (busy || document.hidden || !readingURL(location.href)) return;
    busy = true;
    const originalURL = location.href;
    try {
      const reply = await chrome.runtime.sendMessage({
        type: "READING_STATUS",
      });
      if (
        !reply?.data?.enabled ||
        document.hidden ||
        location.href !== originalURL
      )
        return;
      const text = extractReadingText(document);
      // An empty article must not turn a private/form page into a stored title.
      const identity = pageIdentity(document, originalURL);
      if (text.length < 20 || isChallengePage(identity.originalTitle, text))
        return;
      const scrollable = document.documentElement.scrollHeight - innerHeight;
      await chrome.runtime.sendMessage({
        type: "PAGE_CAPTURE",
        url: originalURL,
        ...identity,
        text,
        visitToken,
        progress:
          scrollable > 0
            ? Math.min(100, Math.round((scrollY / scrollable) * 100))
            : 100,
      });
    } catch {
      if (!extensionAvailable()) lifetime.abort();
    } finally {
      busy = false;
    }
  }
  let scheduled;
  function scheduleCapture() {
    // Throttle rather than continually resetting a debounce: a live feed or
    // animation must not postpone capture indefinitely.
    if (scheduled) return;
    scheduled = setTimeout(() => {
      scheduled = null;
      capturePage();
    }, 900);
  }
  window.addEventListener("scroll", scheduleCapture, {
    passive: true,
    signal: lifetime.signal,
  });
  document.addEventListener(
    "click",
    async (event) => {
      if (
        !event.isTrusted ||
        !extensionAvailable() ||
        document.hidden ||
        !readingURL(location.href)
      )
        return;
      const enabled = await chrome.runtime.sendMessage({ type: "READING_STATUS" }).catch(() => null);
      if (!enabled?.data?.enabled) return;
      const element = event.target.closest?.(
        'a,button,[role="button"],[role="tab"]',
      );
      if (
        !element ||
        element.closest(
          'form,[contenteditable],input,textarea,[role="textbox"]',
        )
      )
        return;
      const label = (
        element.getAttribute("aria-label") ||
        element.innerText ||
        element.getAttribute("title") ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 200);
      if (!label) return;
      chrome.runtime
        .sendMessage({
          type: "PAGE_EVENT",
          url: location.href,
          visitToken,
          event: {
            kind: element.matches("a") ? "link" : "click",
            label,
            targetURL: readingURL(element.href) || "",
          },
        })
        .catch(() => {});
      scheduleCapture();
    },
    { capture: true, signal: lifetime.signal },
  );
  document.addEventListener("toggle", scheduleCapture, {
    capture: true,
    signal: lifetime.signal,
  });
  window.addEventListener("popstate", scheduleCapture, {
    signal: lifetime.signal,
  });
  window.addEventListener("pageshow", scheduleCapture, {
    signal: lifetime.signal,
  });
  const changes = new MutationObserver(scheduleCapture);
  if (document.body)
    changes.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  lifetime.signal.addEventListener("abort", () => {
    clearTimeout(scheduled);
    changes.disconnect();
  });
  const timer = setInterval(capturePage, 10000);
  const first = setTimeout(capturePage, 250);
  document.addEventListener(
    "visibilitychange",
    () => {
      if (!document.hidden) capturePage();
    },
    { signal: lifetime.signal },
  );
  lifetime.signal.addEventListener("abort", () => {
    clearInterval(timer);
    clearTimeout(first);
  });

  const handleReadingMessage = (message, sender, respond) => {
    if (!extensionAvailable()) {
      lifetime.abort();
      return;
    }
    if (sender?.id !== chrome.runtime.id || message?.type !== "READ_PAGE_NOW")
      return;
    capturePage().then(
      () => respond({ ok: true }),
      () => respond({ error: "Page text is unavailable." }),
    );
    return true;
  };
  if (!listenToExtension(handleReadingMessage, lifetime.signal))
    lifetime.abort();
}
if (extensionAvailable()) installReading();
