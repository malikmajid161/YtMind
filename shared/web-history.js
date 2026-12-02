// Reading history stores page content, never form values or browser keystrokes.
export function readingURL(value) {
  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      return null;
    if (/^(?:localhost|127\.|\[::1\])/.test(url.hostname)) return null;
    if (
      /(?:^|\.)(?:youtube\.com|youtu\.be|mail\.google\.com|outlook\.(?:com|live\.com|office\.com)|proton\.me|slack\.com|discord\.com|web\.whatsapp\.com|web\.telegram\.org|messenger\.com|chatgpt\.com|claude\.ai|gemini\.google\.com|paypal\.com|stripe\.com)$/.test(
        url.hostname,
      )
    )
      return null;
    if (
      /bank|banking/.test(url.hostname) ||
      /\/(?:login|log-?in|sign-?in|sign-?up|auth|oauth|account|accounts|billing|checkout|payment|payments|inbox|messages|chat|settings|admin)(?:[/._-]|$)/i.test(
        url.pathname,
      )
    )
      return null;
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function extractReadingText(doc) {
  return captureReadingText(false, doc).text;
}

// Chrome also runs this function directly inside each frame for an Ask request.
export function captureReadingText(forQuestion, doc = document) {
  const result = { url: doc.URL, text: "", private: false };
  if (
    doc.querySelector(
      'input[type="password"], input[autocomplete^="cc-"], [data-private="true"]',
    )
  )
    return { ...result, private: true };
  const root =
    doc.body || doc.querySelector("main") || doc.querySelector("article");
  if (!root) return result;
  const excluded =
    'script,style,noscript,nav,header,footer,input,textarea,option,optgroup,button,[contenteditable],[role="textbox"],[hidden],[inert],[aria-hidden="true"]' +
    (forQuestion ? "" : ',form,select,[id*="cookie" i],[class*="cookie-banner" i],[class*="cookie-consent" i],[id*="onetrust" i],[id*="CybotCookiebot"],[aria-label*="cookie" i]');
  const walker = doc.createTreeWalker(root, forQuestion ? 5 : 4);
  const choiceContainers = new Set();
  const choiceText = new Map();
  if (forQuestion) {
    for (const radio of root.querySelectorAll('input[type="radio"],[role="radio"]')) {
      let container = radio.closest('label,[role="radio"]') || radio.parentElement;
      for (let depth = 0; container && depth < 4; depth++, container = container.parentElement) {
        if (container.querySelectorAll('input[type="radio"],[role="radio"]').length > 1)
          break;
        choiceContainers.add(container);
      }
    }
  }
  const pieces = [];
  const dropdown = '[role="combobox"],[aria-haspopup="listbox"]';
  let length = 0,
    blank = 0,
    count = 0;
  while (walker.nextNode() && count++ < 20000 && length < 40000) {
    const node = walker.currentNode;
    const parent = node.nodeType === 1 ? node : node.parentElement;
    const customBlank = forQuestion && node.nodeType === 1 &&
      node.matches(dropdown) && !node.parentElement?.closest(dropdown) &&
      !node.matches('input,[contenteditable]');
    let choice;
    if (forQuestion && parent) {
      for (let ancestor = parent; ancestor; ancestor = ancestor.parentElement)
        if (choiceContainers.has(ancestor)) choice = ancestor;
    }
    if (
      !parent ||
      parent.closest(customBlank ? excluded.replace(',button', '') :
        choice ? excluded.replace(',[aria-hidden="true"]', '') : excluded) ||
      (node.nodeType === 1 && !node.matches('select,img[alt],label,[role="radio"],[role="option"],[role="checkbox"]') &&
        !choice && !customBlank)
    )
      continue;
    const rects = parent.getClientRects();
    if (
      !rects.length ||
      ![...rects].some(
        (r) => r.bottom > 0 && r.top < doc.defaultView.innerHeight &&
          (!forQuestion || (r.right > 0 && r.left < doc.defaultView.innerWidth)),
      )
    )
      continue;
    if (forQuestion && doc.defaultView.getComputedStyle(parent).visibility !== "visible")
      continue;
    // Some quiz widgets draw their letter with CSS rather than a text node.
    // Capture the displayed label without reading the input value or state.
    const text = node.nodeType === 1
      ? customBlank
        ? `[Blank ${++blank}: dropdown]`
        : node.matches("select")
        ? `[Blank ${++blank}. Choices: ${Array.from(node.options)
            .filter((option) => !option.hidden && !option.disabled)
            .map((option) => option.text.trim().slice(0, 200))
            .filter(Boolean).slice(0, 20).join(" | ")}]`
        : node.matches("img[alt]")
        ? node.alt.trim()
        : doc.defaultView.getComputedStyle(node, "::before").content
            .match(/^["']\s*([A-Z][.):])\s*["']$/)?.[1] ||
          node.getAttribute("aria-label")?.match(/^(?:Option\s+)?([A-Z])[.):]?$/)?.[1]?.concat(".") || ""
      : parent.closest("pre,code")
      ? node.textContent.trim()
      : node.textContent.replace(/\s+/g, " ").trim();
    if (text) {
      if (choice) {
        if (!choiceText.has(choice)) choiceText.set(choice, []);
        choiceText.get(choice).push(text);
      }
      pieces.push(text);
      length += text.length + 1;
    }
  }
  const options = [...choiceText.values()].flatMap((parts) => {
    const text = parts.join(" ");
    const match = text.match(/(?:^|\s)([A-Z])[.):]\s+(.+)/);
    return match ? [`Option ${match[1]}: ${match[2]}`] : [];
  });
  if (options.length > 1) pieces.unshift("Visible quiz choices:", ...options, "");
  return { ...result, text: pieces.join("\n").slice(0, 40000) };
}
