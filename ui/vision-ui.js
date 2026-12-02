import { visualTimeline } from "../cv/vision.js";
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const stamp = (value) =>
  `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;

export function visionOverviewHTML(frames) {
  const scenes = visualTimeline(frames);
  if (!scenes.length)
    return '<section class="cv-overview"><h3>Visual video analysis</h3><p>Start indexing or upload frames to build sampled visual sections, candidate frame types and tracked regions.</p></section>';
  return `<section class="cv-overview"><h3>Visual video analysis</h3><p>${scenes.length} observed visual sections · ${scenes.reduce((n, scene) => n + scene.frames.length, 0)} selected frames</p><p class="muted">Pixel-based estimates; not a trained scene classifier. Only sampled frames are covered. A visual boundary is not necessarily a topic change.</p><ol class="cv-timeline">${scenes.map((scene, index) => `<li><button class="source-link" data-seek="${scene.representative.timestamp}" data-video="${escape(scene.frames[0].videoId)}">Section ${index + 1} · ${stamp(scene.start)}–${stamp(scene.end)}</button><span>${scene.labels.map(escape).join(", ")} · ${scene.frames.length} keyframes · representative ${stamp(scene.representative.timestamp)}</span></li>`).join("")}</ol><button type="button" class="secondary" data-export-vision>Download visual analysis JSON</button></section>`;
}

export function visionImageHTML(frame) {
  const boxes = (frame.visual?.regions || [])
    .map(
      (region) =>
        `<span class="cv-region" style="left:${region.x * 100}%;top:${region.y * 100}%;width:${region.width * 100}%;height:${region.height * 100}%" title="Candidate region ${escape(region.id)}"><small>${escape(region.id)}</small></span>`,
    )
    .join("");
  return `<div class="cv-image"><img src="${escape(frame.image)}" alt="Video frame at ${stamp(frame.timestamp)}" loading="lazy">${boxes}</div>`;
}

export function visionDetailsHTML(frame) {
  const visual = frame.visual;
  if (!visual) return "";
  return `<details class="cv-details"><summary>Candidate ${escape(visual.label)} · ${visual.regions.length} tracked regions</summary><p>${escape(visual.summary)} · ${escape(visual.reason)}.</p><p>Contrast ${Math.round(visual.quality.contrast * 100)}% · edge density ${Math.round(visual.quality.edgeDensity * 100)}%${visual.quality.lowContrast ? " · low contrast" : ""}${visual.quality.softEdges ? " · soft edges" : ""}</p><p class="muted">Heuristic score ${Math.round(visual.confidence * 100)}%; not a calibrated probability.${visual.labelEvidence ? " Label refined using OCR code syntax." : ""} Boxes are candidate text/graphic panels, not recognized objects.</p></details>`;
}
