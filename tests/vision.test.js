import test from "node:test";
import assert from "node:assert/strict";
import {
  analyzeVisualFrame,
  compareVisualFrames,
  createVisualTracker,
  regionOverlap,
  refineVisualLabel,
  sanitizeVisual,
  visualTimeline,
} from "../cv/vision.js";
import { fixtureFrame } from "./vision-fixtures.js";
const analyze = (kind, edit) => {
  const f = fixtureFrame(kind, edit);
  return analyzeVisualFrame(f.pixels, f.width, f.height);
};

test("CV uses image pixels to distinguish blank, text-slide and dark-editor candidates", () => {
  assert.equal(analyze("blank").label, "blank");
  const slide = analyze("slide");
  assert.equal(slide.label, "slide");
  assert.equal(analyze("code").label, "code-screen");
  assert.equal(analyze("diagram").label, "diagram-like");
  assert.ok(slide.regions.length > 0);
  assert.ok(slide.orientations.some((value) => value > 0));
  assert.ok(Math.abs(slide.histogram.reduce((a, b) => a + b, 0) - 1) < 1e-6);
  assert.throws(() => analyzeVisualFrame([], 320, 180));
});

test("CV suppresses repeated frames, retains local edits, and starts a section at a sampled cut", () => {
  const tracker = createVisualTracker("fixture");
  const first = tracker.sample(analyze("slide"), 0);
  first.commit();
  assert.equal(first.selected, true);
  const duplicate = tracker.sample(analyze("slide"), 5);
  assert.equal(duplicate.selected, false);
  const edit = tracker.sample(analyze("slide", true), 10);
  assert.equal(edit.selected, true);
  edit.commit();
  assert.equal(edit.visual.sceneBoundary, false);
  const cut = tracker.sample(analyze("code"), 15);
  assert.equal(cut.visual.sceneBoundary, true);
  assert.notEqual(cut.visual.sceneId, first.visual.sceneId);
  assert.ok(
    compareVisualFrames(analyze("slide"), analyze("code")).sceneScore > 0.26,
  );
});

test("region identities survive small changes; seeks and separate capture runs never merge", () => {
  const tracker = createVisualTracker("run-a");
  const first = tracker.sample(analyze("slide"), 20);
  first.commit();
  const next = tracker.sample(analyze("slide"), 25);
  assert.equal(next.visual.regions[0].id, first.visual.regions[0].id);
  assert.equal(next.visual.regions[0].change, "retained");
  const seek = tracker.sample(analyze("slide"), 2);
  assert.equal(seek.visual.discontinuity, true);
  assert.notEqual(seek.visual.sceneId, first.visual.sceneId);
  assert.notEqual(
    createVisualTracker("run-b").sample(analyze("slide"), 2).visual.sceneId,
    seek.visual.sceneId,
  );
  assert.equal(
    regionOverlap(
      { x: 0, y: 0, width: 1, height: 1 },
      { x: 0, y: 0, width: 1, height: 1 },
    ),
    1,
  );
});

test("manual and periodic snapshots bypass visual filtering without semantic claims", () => {
  const tracker = createVisualTracker("blank");
  const first = tracker.sample(analyze("blank"), 0);
  first.commit();
  assert.equal(tracker.sample(analyze("blank"), 5).selected, false);
  assert.equal(
    tracker.sample(analyze("blank"), 10, { manual: true }).selected,
    true,
  );
  assert.equal(
    tracker.sample(analyze("blank"), 15, { periodic: true }).selected,
    true,
  );
});

test("visual metadata stays bounded, OCR refinement cites its source, and timeline includes no-text frames", () => {
  const frame = createVisualTracker("safe").sample(analyze("slide"), 5).visual;
  const safe = sanitizeVisual({
    ...frame,
    regions: [
      { x: -5, y: 0, width: 3, height: 4, id: "r1" },
      ...Array(100).fill({}),
    ],
  });
  assert.equal(safe.regions.length, 12);
  assert.equal(safe.regions[0].x, 0);
  assert.equal(safe.regions[0].width, 1);
  assert.equal(sanitizeVisual({ version: 1 }), undefined);
  const refined = refineVisualLabel(safe, "def run():\n    return result");
  assert.equal(refined.label, "code-screen");
  assert.match(refined.labelEvidence, /OCR/);
  const timeline = visualTimeline([
    { timestamp: 5, createdAt: 1, status: "no-text", visual: safe },
  ]);
  assert.equal(timeline.length, 1);
  assert.equal(timeline[0].frames.length, 1);
  const clearer = {
    timestamp: 10,
    createdAt: 2,
    visual: {
      ...safe,
      quality: {
        ...safe.quality,
        contrast: 0.5,
        sharpness: 0.3,
        softEdges: false,
      },
    },
  };
  const representatives = visualTimeline([
    { timestamp: 5, createdAt: 1, visual: safe },
    clearer,
  ]);
  assert.equal(representatives[0].representative.timestamp, 10);
});
