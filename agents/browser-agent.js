const providers = {
  claude: "https://claude.ai/new",
  chatgpt: "https://chatgpt.com/",
};
const jobs = new Map();
export function validateAgentTask(m) {
  if (!providers[m.provider]) throw new Error("Choose Claude or ChatGPT.");
  const prompt = String(m.prompt || "").trim();
  if (!prompt || prompt.length > 20000)
    throw new Error("Write a task of 1-20,000 characters.");
  let file = null;
  if (m.file) {
    if (
      !/\.(pdf|docx|txt|md|csv)$/i.test(m.file.name || "") ||
      !Number.isFinite(m.file.size) ||
      m.file.size < 1 ||
      m.file.size > 8 * 1024 * 1024 ||
      typeof m.file.data !== "string" ||
      m.file.data.length > 11200000 ||
      !/^[A-Za-z0-9+/]*={0,2}$/.test(m.file.data)
    )
      throw new Error(
        "Upload a PDF, DOCX, TXT, Markdown or CSV file up to 8 MB.",
      );
    const actual = atob(m.file.data).length;
    if (actual !== m.file.size)
      throw new Error("The attachment is incomplete.");
    file = {
      name: m.file.name.slice(0, 180),
      type: String(m.file.type || "application/octet-stream").slice(0, 100),
      size: m.file.size,
      data: m.file.data,
    };
  }
  return { provider: m.provider, prompt, file };
}
// Executed only on the chosen provider tab, with task data explicitly supplied
// by the user. Never reads cookies, password fields, or other conversations.
export function providerStep(payload) {
  const visible = (e) =>
    e &&
    e.getClientRects().length &&
    !e.disabled &&
    e.getAttribute("aria-disabled") !== "true";
  const composer = [
    ...document.querySelectorAll(
      '#prompt-textarea,textarea[placeholder],[contenteditable="true"].ProseMirror,[contenteditable="true"][role="textbox"]',
    ),
  ].find(visible);
  if (!composer && payload.phase !== "read")
    return {
      status: "attention",
      message:
        "Sign in or finish the security check in the new tab, then click Continue.",
    };
  const assistants = () =>
    [
      ...document.querySelectorAll(
        payload.provider === "chatgpt"
          ? '[data-message-author-role="assistant"]'
          : '.font-claude-response,.font-claude-response-body,[data-testid="assistant-message"],[data-message-author-role="assistant"],[data-is-streaming] .standard-markdown',
      ),
    ]
      .filter(visible)
      .filter(
        (node, index, all) =>
          !all.some(
            (parent, other) => other !== index && parent.contains(node),
          ),
      );
  if (payload.phase === "read") {
    const replies = assistants();
    const fresh = payload.latest
      ? replies.slice(-1)
      : replies.slice(payload.baseline);
    const text = fresh
      .map((e) => e.innerText)
      .join("\n\n")
      .trim();
    // Capture only the selected assistant reply, preserving rendered structure.
    const capture = { headings: 0, tables: 0, codeBlocks: 0, links: 0, excerpts: [], truncated: false };
    let visited = 0;
    const literal = value => String(value).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/([\\`*_[\]])/g,"\\$1");
    const walk = node => {
      if (++visited > 20000) { capture.truncated = true; return ""; }
      if (node.nodeType === 3) return literal(node.textContent);
      if (node.nodeType !== 1 || !node.getClientRects().length || node.closest('[hidden],[aria-hidden="true"]')) return "";
      const tag = node.tagName.toLowerCase();
      if (!node.querySelector("pre,code,p") && /^(?:Ran \d+ commands?|\d+ (?:seconds?|minutes?|hours?) ago)$/.test(node.innerText?.trim() || "")) return "";
      if (["script","style","button","input","textarea","nav","svg"].includes(tag)) return "";
      if (tag === "pre") {
        capture.codeBlocks++;
        const code = node.querySelector("code") || node, value = code.textContent.replace(/\n$/, "");
        const runs = value.match(/`+/g) || [], fence = "`".repeat(Math.max(3, ...runs.map(r=>r.length+1)));
        const language = (code.className || "").match(/language-([a-z0-9_+-]+)/i)?.[1] || "";
        return "\n\n"+fence+language+"\n"+value+"\n"+fence+"\n\n";
      }
      if (tag === "table") {
        const rows = [...node.querySelectorAll("tr")].filter(visible).map(row=>[...row.children].filter(c=>/^(TD|TH)$/.test(c.tagName)).map(cell=>[...cell.childNodes].map(walk).join("").trim().replace(/\n+/g,"<br>")));
        if (!rows.length) return "";
        capture.tables++;
        const width=Math.max(...rows.map(r=>r.length)), padded=rows.map(r=>Array.from({length:width},(_,i)=>(r[i]||"").replace(/(?<!\\)\|/g,"\\|")));
        const header = node.querySelector("th") ? padded.shift() : Array.from({length:width},(_,i)=>"Column "+(i+1));
        return "\n\n| "+header.join(" | ")+" |\n| "+Array(width).fill("---").join(" | ")+" |\n"+padded.map(r=>"| "+r.join(" | ")+" |").join("\n")+"\n\n";
      }
      const children = [...node.childNodes].map(walk).join("");
      if (/^h[1-6]$/.test(tag)) { capture.headings++; return "\n\n"+"#".repeat(Number(tag[1]))+" "+children.trim()+"\n\n"; }
      if (tag === "a") {
        try { const url=new URL(node.getAttribute("href"),location.href); if (/^https?:$/.test(url.protocol)) { capture.links++; return "["+children+"]("+url.href.replace(/[()<> ]/g,c=>encodeURIComponent(c))+")"; } } catch {}
        return children;
      }
      if (tag === "code") { const value=node.textContent,runs=value.match(/`+/g)||[],fence="`".repeat(Math.max(1,...runs.map(r=>r.length+1)));return fence+" "+value+" "+fence; }
      if (["strong","b"].includes(tag)) return "**"+children+"**";
      if (["em","i"].includes(tag)) return "*"+children+"*";
      if (tag === "li") {
        const parent=node.parentElement, index=[...parent.children].indexOf(node)+Number(parent.getAttribute("start")||1);
        return "\n"+(parent.tagName==="OL"?index+". ":"- ")+children.trim().replace(/\n/g,"\n  ");
      }
      if (tag === "br") return "\n";
      if (tag === "p") {
        const excerpt=node.innerText.trim();
        if (excerpt.length>=40 && capture.excerpts.length<3 && !node.closest("table,li,blockquote")) capture.excerpts.push(excerpt.slice(0,320)+(excerpt.length>320?"…":""));
      }
      return ["p","div","section","article","ul","ol","blockquote"].includes(tag)?"\n\n"+children+"\n\n":children;
    };
    let markdown = fresh.map(walk).join("\n\n").trim();
    if (markdown.length > 200000) {markdown=markdown.slice(0,200000);capture.truncated=true;}
    const streaming = [
      ...document.querySelectorAll(
        'button[aria-label*="Stop"],button[data-testid="stop-button"]',
      ),
    ].some(visible);
    return {
      status: "waiting",
      text,
      markdown,
      capture,
      streaming,
      message: text
        ? "Receiving the response..."
        : "Waiting for the provider's response. Open its tab if it needs attention.",
    };
  }
  if (payload.phase === "attach") {
    const input = document.querySelector('input[type="file"]');
    if (!input)
      return {
        status: "attention",
        message:
          "Open the attachment control in the provider tab, then click Continue. Nothing has been sent.",
      };
    const bytes = Uint8Array.from(atob(payload.file.data), (c) =>
      c.charCodeAt(0),
    );
    const transfer = new DataTransfer();
    transfer.items.add(
      new File([bytes], payload.file.name, { type: payload.file.type }),
    );
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return {
      status: "attached",
      message: "Attachment selected. Waiting for the provider to accept it.",
    };
  }
  if (
    payload.phase === "send" &&
    payload.fileName &&
    !document.body.innerText.includes(payload.fileName)
  )
    return {
      status: "attention",
      message:
        "The attachment is not visibly confirmed yet. Check it in the provider tab, then Continue.",
    };
  const current = (composer.value ?? composer.innerText ?? "").trim();
  const prepared = globalThis.ytmindProviderDraft;
  const ownDraft =
    prepared?.composer === composer &&
    prepared.prompt === payload.prompt &&
    prepared.rendered === current;
  if (current && current !== payload.prompt && !ownDraft)
    return {
      status: "attention",
      message:
        "The provider has an existing draft. Clear it in the new tab, then Continue.",
    };
  if (current !== payload.prompt && !ownDraft) {
    composer.focus();
    if (composer.tagName === "TEXTAREA") {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value",
      ).set.call(composer, payload.prompt);
      composer.dispatchEvent(new Event("input", { bubbles: true }));
    } else {
      document.execCommand("insertText", false, payload.prompt);
      composer.dispatchEvent(
        new InputEvent("input", {
          bubbles: true,
          inputType: "insertText",
          data: payload.prompt,
        }),
      );
    }
    // Contenteditable editors can render multiline insertText with extra line
    // breaks. Remember the exact result so a delayed Send retry recognizes our
    // own unchanged draft without overwriting edits made by the user.
    globalThis.ytmindProviderDraft = {
      composer,
      prompt: payload.prompt,
      rendered: (composer.value ?? composer.innerText ?? "").trim(),
    };
  }
  const send =
    [
      ...document.querySelectorAll(
        'button[data-testid="send-button"],button[data-testid="send-message"],button[data-testid="send-message-button"],button[aria-label="Send" i],button[aria-label="Send message" i],button[aria-label="Send prompt" i],button[aria-label="Submit message" i]',
      ),
    ].find(visible) ||
    [
      ...(composer.closest("form")?.querySelectorAll('button[type="submit"]') ||
        []),
    ].find(visible);
  if (!send)
    return {
      status: "preparing",
      message:
        "Task prepared. Waiting for the provider's Send button to become available.",
    };
  const baseline = assistants().length;
  send.click();
  delete globalThis.ytmindProviderDraft;
  return {
    status: "sent",
    baseline,
    message: "Task sent. Waiting for the response.",
  };
}
export async function agentRequest(m, api = chrome) {
  if (m.operation === "read-current") {
    const tab = await api.tabs.get(m.tabId);
    const provider = Object.keys(providers).find((name) => {
      try {
        return new URL(tab.url).origin === new URL(providers[name]).origin;
      } catch {
        return false;
      }
    });
    if (!provider || tab.incognito)
      throw new Error(
        "Open a Claude or ChatGPT conversation to read its latest answer.",
      );
    const [{ result }] = await api.scripting.executeScript({
      target: { tabId: tab.id },
      func: providerStep,
      args: [{ provider, phase: "read", baseline: 0, latest: true }],
    });
    if (!result?.text)
      throw new Error(
        "No assistant answer is readable yet. Wait for the reply to appear in the provider tab, then try again.",
      );
    return { ...result, provider, tabId: tab.id };
  }
  if (m.operation === "create") {
    for (const [id, old] of jobs)
      if (Date.now() - old.createdAt > 15 * 60 * 1000) jobs.delete(id);
    if (
      [...jobs.values()].filter(
        (j) => !["complete", "cancelled"].includes(j.status),
      ).length >= 3
    )
      throw new Error("Stop an existing browser task before starting another.");
    const input = validateAgentTask(m);
    const tab = await api.tabs.create({
      url: providers[input.provider],
      active: true,
    });
    const job = {
      ...input,
      fileName: input.file?.name || "",
      id: crypto.randomUUID(),
      tabId: tab.id,
      status: "opening",
      phase: input.file ? "attach" : "send",
      createdAt: Date.now(),
      message: "Opening your provider in a new tab.",
      baseline: 0,
      stable: 0,
    };
    jobs.set(job.id, job);
    return view(job);
  }
  const job = jobs.get(m.jobId);
  if (!job) throw new Error("This task is no longer active. Start a new task.");
  if (m.operation === "cancel") {
    job.status = "cancelled";
    job.file = null;
    job.prompt = "";
    job.message =
      "Stopped monitoring. A message already sent stays with the provider.";
    return view(job);
  }
  if (m.operation === "read") {
    job.phase = "read";
    job.status = "waiting";
    job.file = null;
    job.prompt = "";
  }
  if (!["status", "continue", "read"].includes(m.operation))
    throw new Error("Unknown agent operation.");
  if (["complete", "cancelled"].includes(job.status)) return view(job);
  if (Date.now() - job.createdAt > 15 * 60 * 1000) {
    job.status = "attention";
    job.message =
      "Monitoring timed out. Check the provider tab for your result.";
    job.file = null;
    return view(job);
  }
  if (job.status === "attention" && m.operation !== "continue")
    return view(job);
  if (job.busy) return view(job);
  job.busy = true;
  try {
    const tab = await api.tabs.get(job.tabId);
    if (
      !tab.url ||
      tab.url === "about:blank" ||
      tab.status === "loading" ||
      (job.readyAt && Date.now() < job.readyAt)
    )
      return view(job);
    if (new URL(tab.url).origin !== new URL(providers[job.provider]).origin)
      throw new Error(
        "The task tab left the selected provider. Return to its tab to continue.",
      );
    if (tab.status === "loading" || (job.readyAt && Date.now() < job.readyAt))
      return view(job);
    // Once submitted, monitoring can never submit a second time.
    job.pendingDispatch = job.phase === "send";
    const [{ result: r }] = await api.scripting.executeScript({
      target: { tabId: job.tabId },
      func: providerStep,
      args: [
        {
          phase: job.phase,
          provider: job.provider,
          prompt: job.prompt,
          file: job.file,
          baseline: job.baseline,
          fileName: job.fileName,
        },
      ],
    });
    job.pendingDispatch = false;
    if (
      r.status === "attention" &&
      /Sign in or finish/.test(r.message) &&
      Date.now() - job.createdAt < 15000
    ) {
      job.status = "opening";
      job.message = "Waiting for the provider workspace to load.";
      return view(job);
    }
    job.message = r.message;
    job.status = r.status;
    if (r.status === "preparing") {
      job.preparingAt ||= Date.now();
      if (Date.now() - job.preparingAt > 15000) {
        job.status = "attention";
        job.message =
          "Send is still unavailable. Check the provider tab, then Continue to retry, or send manually and choose Read response.";
      }
    } else job.preparingAt = null;
    if (r.status === "attached") {
      job.phase = "send";
      job.readyAt = Date.now() + 4000;
      job.file = null;
    }
    if (r.status === "sent") {
      job.phase = "read";
      job.baseline = r.baseline;
      job.prompt = "";
    }
    if (r.status === "prepared") {
      job.status = "attention";
      job.message =
        "If you sent the task manually, use Read response to monitor it; otherwise send it in the provider tab.";
    }
    if (r.text) {
      job.stable = r.text === job.text && !r.streaming ? job.stable + 1 : 0;
      job.text = r.text;
      job.markdown = r.markdown;
      job.capture = r.capture;
      if (job.stable >= 3) {
        job.status = "complete";
        job.message = "Response captured. Review it before use.";
      }
    }
  } catch (error) {
    job.status = "attention";
    if (job.pendingDispatch) {
      job.phase = "read";
      job.pendingDispatch = false;
      job.message =
        "Submission could not be confirmed. Check the provider tab. Continue will only read the response; it will not resend your task.";
    } else job.message = error.message;
  } finally {
    job.busy = false;
  }
  return view(job);
}
function view(j) {
  return {
    id: j.id,
    tabId: j.tabId,
    status: j.status,
    message: j.message,
    text: j.text || "",
    markdown: j.markdown || "",
    capture: j.capture || null,
    provider: j.provider,
  };
}
