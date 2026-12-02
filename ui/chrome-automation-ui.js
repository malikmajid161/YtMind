const escape = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
export function installChromeAutomation({ api }) {
  const menu = document.querySelector(".workspace-menu-items");
  if (!menu) return;
  const entry = document.createElement("button");
  entry.type = "button";
  entry.id = "chrome-automation-open";
  Object.assign(entry.dataset, {
    featureTitle: "Chrome tasks",
    featureDescription:
      "Open public pages, read text and verify scrolling. Runs through the extension.",
    featureGroup: "web",
    featureIcon: "web",
    featureTag: "LOCAL BROWSER ACTIONS",
  });
  entry.textContent = "Chrome tasks";
  menu.append(entry);
  const dialog = document.createElement("dialog");
  dialog.id = "chrome-automation-dialog";
  dialog.innerHTML = `<header class="desktop-heading"><div><span class="eyebrow">CHROME TASKS</span><h2>Work with a webpage</h2></div><button type="button" id="chrome-task-close" class="icon-button" aria-label="Close Chrome tasks">×</button></header>
 <p>Open a public page, capture its readable text, or scroll an existing tab. No native Windows host or cloud AI is used.</p>
 <form id="chrome-task-form"><label>Action<select id="chrome-task-action"><option value="open">Open a new tab</option><option value="read">Read a tab</option><option value="scroll-top">Scroll to top</option><option value="scroll-bottom">Scroll to bottom</option></select></label>
 <button type="button" id="chrome-task-tabs" class="secondary">Find readable tabs</button><label>Existing tab<select id="chrome-task-tab"><option value="">Choose a tab for read/scroll</option></select></label>
 <label>Public URL<input id="chrome-task-url" type="url" placeholder="https://example.com/" required></label><button type="submit" class="primary">Prepare Chrome task</button></form>
 <p id="chrome-task-error" role="alert"></p><div id="chrome-task-result" aria-live="polite"></div><div class="toolbar"><button type="button" id="chrome-task-run" class="primary" hidden>Run reviewed task</button><button type="button" id="chrome-task-stop" class="secondary" hidden>Stop task</button><button type="button" id="chrome-task-history" class="secondary">Task history</button></div><div id="chrome-task-records"></div>
 <p class="muted">Only supported public pages. Password, payment, private-chat and sign-in pages are excluded. Stop does not close tabs already opened.</p>`;
  document.body.append(dialog);
  const $ = (s) => dialog.querySelector(s);
  let job, key, timer;
  const call = (operation, args = {}) =>
    api("CHROME_AUTOMATION", { operation, ...args });
  function show(j) {
    job = j;
    $("#chrome-task-result").innerHTML =
      `<article class="desktop-card"><strong>${escape(j.status)}</strong><p>${escape(j.plan.action)}: ${escape(j.plan.url)}</p><p>${escape(j.error || j.result?.verification || "Review this action before running it.")}</p>${j.result?.text ? `<pre>${escape(j.result.text)}</pre><small>${escape(j.result.coverage)}</small>` : ""}</article>`;
    $("#chrome-task-run").hidden = j.status !== "ready";
    $("#chrome-task-stop").hidden = !["ready", "running"].includes(j.status);
  }
  async function poll() {
    clearTimeout(timer);
    if (!dialog.open || !job) return;
    try {
      show(await call("status", { jobId: job.id }));
      if (job.status === "running") timer = setTimeout(poll, 600);
    } catch (e) {
      $("#chrome-task-error").textContent = e.message;
    }
  }
  entry.onclick = () => {
    dialog.showModal();
    if (job) poll();
  };
  $("#chrome-task-close").onclick = () => dialog.close();
  dialog.addEventListener("close", () => clearTimeout(timer));
  $("#chrome-task-form").addEventListener("input", () => (key = null));
  $("#chrome-task-tab").onchange = () => {
    $("#chrome-task-url").value =
      $("#chrome-task-tab").selectedOptions[0].dataset.url || "";
    key = null;
  };
  $("#chrome-task-form").onsubmit = async (event) => {
    event.preventDefault();
    event.submitter.disabled = true;
    try {
      key ||=
        crypto.randomUUID?.() ||
        Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
          b.toString(16).padStart(2, "0"),
        ).join("");
      show(
        await call("create", {
          action: $("#chrome-task-action").value,
          url: $("#chrome-task-url").value,
          tabId: Number($("#chrome-task-tab").value),
          requestKey: key,
        }),
      );
    } catch (e) {
      $("#chrome-task-error").textContent = e.message;
    } finally {
      event.submitter.disabled = false;
    }
  };
  dialog.addEventListener("click", async (event) => {
    const b = event.target.closest("button");
    if (!b || b.type === "submit" || b.id === "chrome-task-close") return;
    b.disabled = true;
    $("#chrome-task-error").textContent = "";
    try {
      if (b.id === "chrome-task-tabs") {
        const tabs = await call("tabs");
        $("#chrome-task-tab").innerHTML =
          '<option value="">Choose a tab</option>' +
          tabs
            .map(
              (t) =>
                `<option value="${t.id}" data-url="${escape(t.url)}">${escape(t.title || t.url)}</option>`,
            )
            .join("");
      }
      if (b.id === "chrome-task-run" && job) {
        show(
          await call("run", {
            jobId: job.id,
            planHash: job.planHash,
            confirmed: true,
          }),
        );
        poll();
      }
      if (b.id === "chrome-task-stop" && job) {
        show(await call("cancel", { jobId: job.id }));
        poll();
      }
      if (b.id === "chrome-task-history") {
        const jobs = await call("history");
        $("#chrome-task-records").innerHTML =
          jobs
            .map(
              (j) =>
                `<article class="desktop-card"><button type="button" data-chrome-job="${escape(j.id)}">${escape(j.plan.action)} — ${escape(j.status)}</button><p>${escape(j.plan.url)}</p><button type="button" data-chrome-delete="${escape(j.id)}">Delete record</button></article>`,
            )
            .join("") || "<p>No Chrome tasks yet.</p>";
      }
      if (b.dataset.chromeJob) {
        show(await call("status", { jobId: b.dataset.chromeJob }));
        poll();
      }
      if (b.dataset.chromeDelete) {
        await call("delete", { jobId: b.dataset.chromeDelete });
        b.closest("article").remove();
      }
    } catch (e) {
      $("#chrome-task-error").textContent = e.message;
    } finally {
      b.disabled = false;
    }
  });
}
