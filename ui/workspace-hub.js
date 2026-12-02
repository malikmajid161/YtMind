const icons = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
  play: '<rect x="3" y="4" width="18" height="16" rx="4"/><path d="m10 8 6 4-6 4z"/>',
  task: '<path d="M8 4h8l4 4v12H4V4h4m8 0v5h5M8 12h5m-5 4h8"/>',
  web: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18"/>',
  folder: '<path d="M3 7V5h6l3 3h9v12H3V7z"/><path d="m8 14 3 3 5-5"/>',
  library:
    '<path d="M4 4h5v16H4zM11 4h4v16h-4zM18 5l3 14m-4-13 3-1m-1 15 3-1"/>',
  frames:
    '<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8" cy="9" r="1.5"/><path d="m4 18 6-6 4 4 3-3 4 4"/>',
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
};
const svg = (name) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || icons.grid}</svg>`;
const entries = {
  "browser-agent-open": {
    title: "Browser Agent",
    description: "Give a task, attach a document, and bring an idea to life.",
    group: "web",
    icon: "task",
    tag: "TASKS & DOCUMENTS",
  },
  "web-scraper-open": {
    title: "Web research",
    description: "Collect page content, links, tables or HTML in one place.",
    group: "web",
    icon: "web",
    tag: "COLLECT & EXPORT",
  },
};
export function installWorkspaceHub({
  context = () => ({ kind: "video" }),
  navigate = () => {},
} = {}) {
  const trigger = document.querySelector("#workspace-open");
  if (!trigger) return;
  trigger.innerHTML = `${svg("grid")}<span>Workspace</span>`;
  const dialog = document.createElement("dialog");
  dialog.id = "workspace-hub";
  dialog.className = "workspace-hub";
  dialog.innerHTML = `<header class="hub-heading"><div class="hub-wordmark"><span class="hub-brand-symbol">✳</span> ytmind <small>WORKSPACE</small></div><button type="button" class="icon-button" id="workspace-hub-close" aria-label="Close workspace">&times;</button></header>
 <div class="hub-layout"><nav class="hub-navigation" aria-label="Workspace navigation"><p>YOUR SPACE</p><button type="button" data-hub-group="all" class="selected">${svg("grid")}Overview</button><button type="button" data-hub-group="study">${svg("play")}Learn &amp; remember</button><button type="button" data-hub-group="web">${svg("web")}Browse &amp; research</button><div class="hub-nav-note">A place for what<br>you want to do next.</div></nav>
 <main class="hub-content"><div class="hub-title"><span class="eyebrow">MAKE ROOM FOR YOUR NEXT IDEA</span><h2>One workspace.<br><em>More possibilities.</em></h2><p>Learn something. Find something. Get something done.</p></div>
 <section class="hub-current"><span class="hub-current-icon">${svg("play")}</span><div><small id="hub-current-kind">YOUR CURRENT WORKSPACE</small><strong id="hub-current-title">Continue learning</strong></div><button type="button" data-hub-tab="notes" aria-label="Continue current workspace">${svg("arrow")}</button></section>
 <div class="hub-section-label"><h3 id="hub-section-title">What would you like to do?</h3><span>TOOLS THAT WORK TOGETHER</span></div>
 <div class="workspace-menu-items workspace-feature-grid">
 <button type="button" id="workflow-dashboard-open" data-feature-title="YouTube workflow dashboard" data-feature-description="Follow connected agents, evidence and saved research runs." data-feature-icon="play" data-feature-tag="VIDEO INTELLIGENCE" data-feature-group="study"></button>
 <button type="button" id="open-counterexample-lab-menu" data-feature-title="Counterexample Lab" data-feature-description="Run Python, discover edge cases and replay the smallest failures." data-feature-icon="task" data-feature-tag="TEST THE EXPLANATION" data-feature-group="study"></button>
 <button type="button" id="access-privacy-open" data-feature-title="Access & privacy" data-feature-description="Choose YouTube or Web access and control cloud AI." data-feature-icon="grid" data-feature-tag="YOU CHOOSE THE SCOPE" data-feature-group="all"></button>
 <button type="button" id="browser-agent-open"></button><button type="button" id="web-scraper-open"></button>
 <button type="button" data-hub-tab="library" data-feature-title="Your library" data-feature-description="Return to saved videos, pages, notes and useful answers." data-feature-icon="library" data-feature-tag="SAVED & SEARCHABLE" data-feature-group="study"></button>
 <button type="button" data-hub-tab="vera" data-feature-title="Frames & visual insight" data-feature-description="Explore readable slides, code and captured video moments." data-feature-icon="frames" data-feature-tag="LOOK CLOSER" data-feature-group="study"></button>
 <button type="button" data-hub-tab="actions" data-feature-title="Your next steps" data-feature-description="Turn the current source into a clear, practical action list." data-feature-icon="task" data-feature-tag="IDEAS INTO ACTION" data-feature-group="study"></button>
 </div><footer class="hub-footer"><span class="hub-dot"></span>Your sources stay connected. You choose what happens next.</footer></main></div>`;
  if (!EXTENDED_BUILD) dialog.querySelector("#open-counterexample-lab-menu")?.remove();
  document.body.append(dialog);
  const grid = dialog.querySelector(".workspace-feature-grid");
  let group = "all";
  function filter() {
    for (const card of grid.children)
      card.hidden = group !== "all" && card.dataset.featureGroup !== group;
    dialog.querySelectorAll("[data-hub-group]").forEach((b) => {
      b.classList.toggle("selected", b.dataset.hubGroup === group);
      b.setAttribute(
        "aria-current",
        b.dataset.hubGroup === group ? "page" : "false",
      );
    });
    dialog.querySelector("#hub-section-title").textContent = {
      all: "What would you like to do?",
      study: "Keep learning, your way.",
      web: "Bring the web into your work.",
    }[group];
  }
  function decorate() {
    for (const card of grid.querySelectorAll("button")) {
      if (card.dataset.decorated) continue;
      const data = entries[card.id] || {
        title: card.dataset.featureTitle,
        description: card.dataset.featureDescription,
        group: card.dataset.featureGroup,
        icon: card.dataset.featureIcon,
        tag: card.dataset.featureTag,
      };
      if (!data.title) continue;
      card.dataset.decorated = "true";
      card.dataset.featureGroup = data.group;
      card.classList.add("workspace-feature-card");
      card.innerHTML = `<span class="feature-card-top"><span class="feature-card-icon">${svg(data.icon)}</span><span class="feature-card-arrow">${svg("arrow")}</span></span><strong>${data.title}</strong><span class="feature-card-description">${data.description}</span>`;
    }
    filter();
  }
  decorate();
  new MutationObserver(decorate).observe(grid, { childList: true });
  function open() {
    const current = context();
    dialog.querySelector("#hub-current-kind").textContent =
      current.kind === "reading"
        ? "YOUR READING WORKSPACE"
        : "YOUR YOUTUBE WORKSPACE";
    dialog.querySelector("#hub-current-title").textContent =
      current.title ||
      (current.kind === "reading"
        ? "Understand your current page"
        : "Watch. Understand. Make it yours.");
    grid.querySelector('[data-hub-tab="vera"]').disabled =
      current.kind === "reading";
    group = "all";
    filter();
    dialog.showModal();
  }
  trigger.onclick = open;
  dialog.querySelector("#workspace-hub-close").onclick = () => dialog.close();
  dialog.addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.dataset.hubGroup) {
      group = button.dataset.hubGroup;
      filter();
      return;
    }
    if (button.dataset.hubTab) {
      dialog.close();
      navigate(button.dataset.hubTab);
    }
  });
  // Close before a feature's own click handler opens its task dialog.
  dialog.addEventListener(
    "click",
    (event) => {
      if (
        event.target.closest(".workspace-feature-card") &&
        !event.target.closest("button")?.disabled
      )
        dialog.close();
    },
    true,
  );
}
