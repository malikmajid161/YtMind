import { ACCESS_PRESETS, accessPolicy } from "../shared/access-policy.js";
export function installPrivacyControls({ api, settingsDialog }) {
  const section = document.createElement("section");
  section.id = "privacy-controls";
  section.className = "batch-card";
  section.innerHTML = `<h3>Access & privacy</h3><p>Choose where YTMind may collect new content and perform actions.</p><label for="access-preset">Workspace access</label><select id="access-preset"><option value="custom">Custom</option><option value="youtube">YouTube only</option><option value="web">Web only</option><option value="browser">YouTube + Web</option><option value="paused">Pause all collection</option></select><div class="privacy-scopes"><label><input type="checkbox" id="access-youtube"> YouTube videos and Shorts</label><label><input type="checkbox" id="access-web"> Other websites and browser tasks</label><label><input type="checkbox" id="access-cloud"> Cloud AI for selected operations</label></div><button type="button" class="primary" id="save-access">Apply access choices</button><p id="access-status" role="status" aria-live="polite"></p><p class="muted">Turning a module off keeps its saved history. Use Clear data separately to delete extension history. Cookies and passwords are not exported. Existing browser site permissions remain broader than these app controls; you can also restrict site access in Chrome.</p>`;
  settingsDialog.querySelector("#settings-form").before(section);
  const automaticNote=document.createElement("p");automaticNote.className="muted";automaticNote.textContent="When Cloud AI is on, enabled automatic notes/audio settings may also send source content. Turn those options off below for manual-only generation.";section.append(automaticNote);
  const $ = (s) => section.querySelector(s);
  async function load() {
    const p = accessPolicy(await api("PRIVACY_STATUS"));
    for (const k of ["youtube", "web", "cloud"])
      $("#access-" + k).checked = p[k];
    $("#access-preset").value =
      Object.keys(ACCESS_PRESETS).filter(k => k !== "desktop").find((k) =>
        Object.entries(ACCESS_PRESETS[k]).every(([s, v]) => p[s] === v),
      ) || "custom";
  }
  $("#access-preset").onchange = () => {
    const p = ACCESS_PRESETS[$("#access-preset").value];
    if (p)
      for (const [k, v] of Object.entries(p)) if (k !== "desktop") $("#access-" + k).checked = v;
  };
  for (const el of section.querySelectorAll("input"))
    el.onchange = () => {
      $("#access-preset").value = "custom";
    };
  $("#save-access").onclick = async () => {
    const b = $("#save-access");
    b.disabled = true;
    try {
      const value = Object.fromEntries(
        ["youtube", "web", "cloud"].map((k) => [
          k,
          $("#access-" + k).checked,
        ]),
      );
      await api("PRIVACY_SET", { value: { ...value, desktop: false } });
      $("#access-status").textContent = "Access choices applied. Saved history has been retained.";
    } catch (e) {
      $("#access-status").textContent = e.message;
    } finally {
      b.disabled = false;
    }
  };
  const observer = new MutationObserver(() => {
    if (settingsDialog.open)
      load().catch((e) => ($("#access-status").textContent = e.message));
  });
  observer.observe(settingsDialog, {
    attributes: true,
    attributeFilter: ["open"],
  });
  return { load };
}
