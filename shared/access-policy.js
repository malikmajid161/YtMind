export const ACCESS_PRESETS = Object.freeze({
  youtube: { youtube: true, web: false, desktop: false },
  web: { youtube: false, web: true, desktop: false },
  desktop: { youtube: false, web: false, desktop: true },
  browser: { youtube: true, web: true, desktop: false },
  paused: { youtube: false, web: false, desktop: false },
});
// Existing installations retain previously authorized scopes until changed.
// The UI makes those scopes explicit; no host permissions are added here.
export function accessPolicy(value) {
  const legacy = value === undefined;
  return Object.fromEntries(
    ["youtube", "web", "desktop", "cloud"].map((k) => [
      k,
      legacy ? true : value?.[k] === true,
    ]),
  );
}
export function validateAccessPolicy(value) {
  if (
    !value ||
    Object.keys(value).some(
      (k) => !["youtube", "web", "desktop", "cloud"].includes(k),
    ) ||
    ["youtube", "web", "desktop", "cloud"].some(
      (k) => typeof value[k] !== "boolean",
    )
  )
    throw new Error("Choose explicit access settings for every module.");
  return accessPolicy(value);
}
export function privacyScopeFor(m) {
  if(m.type === "CHROME_AUTOMATION" && ["cancel","delete","history","status"].includes(m.operation)) return null;
  if (m.type === "CE_SAVE") return m.sourceKind === "page" ? "web" : "youtube";
  if (
    [
      "PAGE_CAPTURE",
      "PAGE_EVENT",
      "PAGE_GENERATE",
      "PAGE_GRAPH",
      "REFRESH_PAGE",
      "AGENT_PAGE_CONTEXT",
      "BROWSER_AGENT",
      "BROWSER_TASK",
      "CHROME_AUTOMATION",
      "CHROME_HISTORY_SYNC",
      "CHROME_HISTORY_STATUS",
    ].includes(m.type)
  )
    return "web";
  if (m.type === "DESKTOP") return "desktop";
  if (
    [
      "AGENT_FRAME",
      "AGENT_EVIDENCE",
      "AGENT_STORYBOARD",
      "WORKFLOW_OPEN",
      "AGENT_TRANSCRIPT",
      "SESSION",
      "TRANSCRIPT",
      "AUDIO_APPEND",
      "FRAME",
      "CAPTURE_ERROR",
      "ENDED",
      "CONNECT_VIDEO",
      "START_ACTIVE_VIDEO",
      "MEDIA_HELPER",
      "AUDIO_START",
      "AUDIO_CLOCK",
      "AUDIO_HEARTBEAT",
      "IMPORT",
      "IMPORT_SEGMENTS",
      "CODE",
      "LAB",
      "CE_SAVE",
    ].includes(m.type)
  )
    return "youtube";
  if (["GENERATE", "GRAPH", "BATCH_START", "BATCH_STEP"].includes(m.type))
    return m.sourceKind === "page" ? "web" : "youtube";
  return null;
}
export function assertAccess(policy, message) {
  const p = accessPolicy(policy),
    scope = privacyScopeFor(message);
  if (scope && !p[scope])
    throw new Error(
      `${scope === "youtube" ? "YouTube" : scope === "web" ? "Web" : "Desktop"} access is off. Change Access & privacy to enable it.`,
    );
  const cloud = [
    "GENERATE",
    "PAGE_GENERATE",
    "PAGE_GRAPH",
    "GRAPH",
    "LAB",
    "CODE",
    "CE_PROPOSE",
    "BATCH_START",
    "BATCH_STEP",
    "PROBE",
    "AUDIO_START",
    "AUDIO_HEARTBEAT",
  ].includes(message.type);
  if (cloud && !p.cloud)
    throw new Error(
      "Cloud AI is off. Local capture, search and Python testing can still be used.",
    );
  if (
    message.type === "BROWSER_AGENT" &&
    ["create", "start"].includes(message.operation) &&
    !p.cloud
  )
    throw new Error("Cloud AI is off; provider task submission is disabled.");
  return p;
}
