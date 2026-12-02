// Classical, local image analysis. Labels are visual hypotheses, not semantic
// understanding or a trained classifier. No DOM text enters this pipeline.
const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
const mean = (a) =>
  a.reduce((sum, value) => sum + value, 0) / Math.max(1, a.length);
const difference = (a, b) =>
  !a || a.length !== b.length ? 1 : mean(a.map((v, i) => Math.abs(v - b[i])));

export function regionOverlap(a, b) {
  const width = Math.max(
    0,
    Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
  );
  const height = Math.max(
    0,
    Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  );
  const intersection = width * height;
  return (
    intersection /
    Math.max(1e-9, a.width * a.height + b.width * b.height - intersection)
  );
}

export function analyzeVisualFrame(pixels, width, height) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 8 ||
    height < 8 ||
    width * height > 1000000 ||
    pixels?.length !== width * height * 4
  )
    throw new Error(
      "CV analysis requires an RGBA frame of 8–1,000,000 pixels per dimension-bounded image.",
    );
  const count = width * height;
  const gray = new Float32Array(count);
  const histogram = Array(64).fill(0);
  let sum = 0,
    square = 0,
    skin = 0;
  for (let p = 0; p < count; p++) {
    const i = p * 4,
      r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2];
    const y = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    gray[p] = y;
    sum += y;
    square += y * y;
    histogram[(r >> 6) * 16 + (g >> 6) * 4 + (b >> 6)]++;
    // Weak portrait cue only; never a face/person identity detector.
    const cb = 128 - 0.168736 * r - 0.331264 * g + 0.5 * b;
    const cr = 128 + 0.5 * r - 0.418688 * g - 0.081312 * b;
    if (cb > 77 && cb < 127 && cr > 133 && cr < 173 && r > g && r > b) skin++;
  }
  const cols = 20,
    rows = 12;
  const luminance = Array(cols * rows).fill(0),
    edges = Array(cols * rows).fill(0),
    sizes = Array(cols * rows).fill(0);
  const orientations = Array(9).fill(0),
    rowEdges = Array(height).fill(0);
  let edgeCount = 0,
    lapSum = 0,
    lapSquare = 0,
    lapCount = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const p = y * width + x;
      const tile =
        Math.min(rows - 1, Math.floor((y * rows) / height)) * cols +
        Math.min(cols - 1, Math.floor((x * cols) / width));
      luminance[tile] += gray[p];
      sizes[tile]++;
      if (!x || !y || x === width - 1 || y === height - 1) continue;
      const gx =
        -gray[p - width - 1] +
        gray[p - width + 1] -
        2 * gray[p - 1] +
        2 * gray[p + 1] -
        gray[p + width - 1] +
        gray[p + width + 1];
      const gy =
        -gray[p - width - 1] -
        2 * gray[p - width] -
        gray[p - width + 1] +
        gray[p + width - 1] +
        2 * gray[p + width] +
        gray[p + width + 1];
      const magnitude = Math.hypot(gx, gy) / 4;
      if (magnitude > 0.1) {
        edges[tile]++;
        rowEdges[y]++;
        edgeCount++;
        const angle = (Math.atan2(gy, gx) + Math.PI) % Math.PI;
        orientations[Math.min(8, Math.floor((angle / Math.PI) * 9))] +=
          magnitude;
      }
      const lap =
        gray[p - width] +
        gray[p + width] +
        gray[p - 1] +
        gray[p + 1] -
        4 * gray[p];
      lapSum += lap;
      lapSquare += lap * lap;
      lapCount++;
    }
  for (let i = 0; i < sizes.length; i++) {
    luminance[i] /= Math.max(1, sizes[i]);
    edges[i] /= Math.max(1, sizes[i]);
  }
  const active = edges.map((value) => value > 0.06);
  // Horizontal dilation joins text/graphics into panel-sized components.
  const joined = active.map(
    (value, i) =>
      value ||
      (i % cols > 0 && active[i - 1]) ||
      (i % cols < cols - 1 && active[i + 1]),
  );
  const visited = new Set(),
    regions = [];
  for (let start = 0; start < joined.length; start++) {
    if (!joined[start] || visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    let left = cols,
      right = 0,
      top = rows,
      bottom = 0,
      strength = 0;
    for (let n = 0; n < queue.length; n++) {
      const i = queue[n],
        x = i % cols,
        y = Math.floor(i / cols);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      strength += edges[i];
      for (const next of [
        x > 0 ? i - 1 : -1,
        x < cols - 1 ? i + 1 : -1,
        y > 0 ? i - cols : -1,
        y < rows - 1 ? i + cols : -1,
      ]) {
        if (next >= 0 && joined[next] && !visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    if (queue.length < 2 || strength < 0.1) continue;
    regions.push({
      x: left / cols,
      y: top / rows,
      width: (right - left + 1) / cols,
      height: (bottom - top + 1) / rows,
      kind: "text-or-graphic",
      strength: clamp(strength / queue.length),
    });
  }
  regions.sort((a, b) => b.width * b.height - a.width * a.height);
  let lineBands = 0,
    inBand = false;
  for (const value of rowEdges) {
    const next = value / width > 0.06;
    if (next && !inBand) lineBands++;
    inBand = next;
  }
  const brightness = sum / count;
  const contrast = Math.sqrt(
    Math.max(0, square / count - brightness * brightness),
  );
  const sharpness = Math.max(
    0,
    lapSquare / Math.max(1, lapCount) - (lapSum / Math.max(1, lapCount)) ** 2,
  );
  const edgeDensity = edgeCount / count;
  const directionSum = orientations.reduce((a, b) => a + b, 0);
  const quality = {
    brightness,
    contrast,
    sharpness,
    edgeDensity,
    lineBands,
    lowContrast: contrast < 0.055,
    softEdges: edgeDensity > 0.003 && sharpness < 0.006,
  };
  let label = "unknown",
    confidence = 0.25;
  if (edgeDensity < 0.002 || contrast < 0.012) {
    label = "blank";
    confidence = 0.95;
  } else if (lineBands >= 6 && brightness < 0.42) {
    label = "code-screen";
    confidence = 0.55;
  } else if (lineBands >= 6 && brightness > 0.55) {
    label = "slide";
    confidence = 0.6;
  } else if (skin / count > 0.16 && lineBands < 4) {
    label = "presenter-like";
    confidence = 0.45;
  } else if (edgeDensity > 0.008 && edgeDensity < 0.22 && regions.length) {
    label = "diagram-like";
    confidence = 0.4;
  }
  return {
    version: 1,
    method: "classical-cv",
    label,
    confidence,
    quality,
    histogram: histogram.map((value) => value / count),
    luminance,
    edges,
    orientations: orientations.map(
      (value) => value / Math.max(1e-9, directionSum),
    ),
    regions: regions.slice(0, 12),
  };
}

export function compareVisualFrames(previous, current) {
  if (!previous)
    return {
      sceneScore: 1,
      layoutChange: 1,
      localChange: 1,
      motion: 1,
      changedTiles: 1,
    };
  const color = difference(previous.histogram, current.histogram) * 32;
  const light = difference(previous.luminance, current.luminance);
  const layoutChange = difference(previous.edges, current.edges);
  const changes = current.luminance.map(
    (value, i) =>
      Math.abs(value - previous.luminance[i]) * 0.5 +
      Math.abs(current.edges[i] - previous.edges[i]) * 0.5,
  );
  const strongest = [...changes].sort((a, b) => b - a).slice(0, 8);
  return {
    sceneScore: clamp(color * 0.45 + light * 0.35 + layoutChange * 0.2),
    layoutChange,
    localChange: mean(strongest),
    motion: light,
    changedTiles:
      changes.filter((value) => value > 0.08).length / changes.length,
  };
}

export function createVisualTracker(runId = globalThis.crypto.randomUUID()) {
  let previous = null,
    keyframe = null,
    lastTime = null,
    scene = 0,
    nextRegion = 1,
    tracks = [],
    sample = 0,
    seekGeneration = 0;
  return {
    sample(
      analysis,
      timestamp,
      { manual = false, periodic = false, maxGap = 12 } = {},
    ) {
      if (!Number.isFinite(timestamp) || timestamp < 0)
        throw new Error("CV timestamp must be non-negative.");
      const discontinuity =
        lastTime !== null &&
        (timestamp < lastTime - 0.25 || timestamp - lastTime > maxGap);
      if (discontinuity) {
        previous = null;
        keyframe = null;
        tracks = [];
        seekGeneration++;
      }
      const delta = compareVisualFrames(previous, analysis);
      const newScene =
        !previous || (delta.sceneScore > 0.26 && delta.changedTiles > 0.2);
      if (newScene) {
        scene++;
        tracks = [];
      }
      const used = new Set();
      const regions = analysis.regions.map((region) => {
        let best = null,
          overlap = 0.25;
        for (const track of tracks) {
          const score = regionOverlap(region, track);
          if (!used.has(track.id) && score > overlap) {
            best = track;
            overlap = score;
          }
        }
        const id = best?.id || `r${nextRegion++}`;
        used.add(id);
        const tiles = [];
        if (best && previous) {
          for (let y = 0; y < 12; y++)
            for (let x = 0; x < 20; x++) {
              if (
                (x + 0.5) / 20 >= region.x &&
                (x + 0.5) / 20 <= region.x + region.width &&
                (y + 0.5) / 12 >= region.y &&
                (y + 0.5) / 12 <= region.y + region.height
              ) {
                const i = y * 20 + x;
                tiles.push(
                  Math.abs(analysis.luminance[i] - previous.luminance[i]) +
                    Math.abs(analysis.edges[i] - previous.edges[i]),
                );
              }
            }
        }
        return {
          ...region,
          id,
          change: !best
            ? "appeared"
            : mean(tiles) > 0.06
              ? "changed"
              : "retained",
        };
      });
      const disappeared = tracks
        .filter((track) => !used.has(track.id))
        .map((track) => track.id);
      const baseline = compareVisualFrames(keyframe, analysis);
      const motion = delta.motion > 0.07 && delta.changedTiles > 0.35;
      const label =
        motion && !newScene && analysis.label === "unknown"
          ? "demonstration-like"
          : analysis.label;
      const useful =
        analysis.label !== "blank" && !analysis.quality.lowContrast;
      const clearer =
        !!keyframe &&
        analysis.quality.sharpness > keyframe.quality.sharpness * 1.8 &&
        analysis.quality.sharpness - keyframe.quality.sharpness > 0.008;
      const selected =
        manual ||
        periodic ||
        newScene ||
        (useful && (baseline.localChange > 0.055 || clearer));
      const reason = manual
        ? "manual snapshot"
        : newScene
          ? discontinuity
            ? "seek boundary"
            : "scene boundary"
          : periodic
            ? "periodic snapshot"
            : clearer
              ? "clearer keyframe"
              : "region change";
      const visual = {
        version: 1,
        method: "classical-cv",
        sceneId: `${runId}:s${seekGeneration}-${scene}`,
        sceneIndex: scene,
        timestamp,
        sampleIndex: ++sample,
        label,
        confidence: analysis.confidence,
        sceneBoundary: newScene,
        discontinuity,
        sceneScore: delta.sceneScore,
        localChange: baseline.localChange,
        motion,
        quality: analysis.quality,
        regions,
        disappeared,
        keyframe: selected,
        reason,
        summary: newScene
          ? "New sampled visual section"
          : regions.some((region) => region.change === "changed")
            ? `Tracked regions changed: ${regions
                .filter((region) => region.change === "changed")
                .map((region) => region.id)
                .join(", ")}`
            : disappeared.length
              ? "Detected region layout changed"
              : selected
                ? "Visual detail changed from the last selected frame"
                : "Similar to the previous selected frame",
      };
      previous = analysis;
      lastTime = timestamp;
      tracks = regions;
      return {
        selected,
        visual,
        commit() {
          keyframe = analysis;
        },
      };
    },
  };
}

export function sanitizeVisual(value) {
  const labels = [
    "unknown",
    "blank",
    "slide",
    "code-screen",
    "diagram-like",
    "presenter-like",
    "demonstration-like",
  ];
  if (
    value?.version !== 1 ||
    value.method !== "classical-cv" ||
    !labels.includes(value.label) ||
    typeof value.sceneId !== "string"
  )
    return undefined;
  const unit = (value) => (Number.isFinite(value) ? clamp(value) : 0);
  const regions = (Array.isArray(value.regions) ? value.regions : [])
    .slice(0, 12)
    .map((region) => {
      const x = unit(region.x),
        y = unit(region.y);
      return {
        id: String(region.id || "").slice(0, 40),
        x,
        y,
        width: Math.min(unit(region.width), 1 - x),
        height: Math.min(unit(region.height), 1 - y),
        kind: "text-or-graphic",
        change: ["retained", "changed"].includes(region.change)
          ? region.change
          : "appeared",
      };
    });
  return {
    version: 1,
    method: "classical-cv",
    sceneId: value.sceneId.slice(0, 100),
    label: value.label,
    confidence: unit(value.confidence),
    sceneBoundary: !!value.sceneBoundary,
    discontinuity: !!value.discontinuity,
    sceneScore: unit(value.sceneScore),
    localChange: unit(value.localChange),
    motion: !!value.motion,
    keyframe: !!value.keyframe,
    reason: String(value.reason || "").slice(0, 60),
    summary: String(value.summary || "").slice(0, 200),
    quality: {
      brightness: unit(value.quality?.brightness),
      contrast: unit(value.quality?.contrast),
      sharpness: unit(value.quality?.sharpness),
      edgeDensity: unit(value.quality?.edgeDensity),
      lowContrast: !!value.quality?.lowContrast,
      softEdges: !!value.quality?.softEdges,
    },
    regions,
  };
}

export function refineVisualLabel(visual, text = "") {
  if (!visual) return undefined;
  const codeLines = text
    .split(/\n/)
    .filter((line) =>
      /\b(?:const|let|function|def|class|import|return|print|for|while)\b|[\w\]]\s*(?:=|\+=|=>)/.test(
        line,
      ),
    ).length;
  return codeLines >= 2
    ? {
        ...visual,
        label: "code-screen",
        confidence: 0.8,
        labelEvidence: "pixel analysis plus OCR code syntax",
      }
    : visual;
}

export function visualTimeline(frames) {
  const ordered = frames
    .filter((frame) => frame.visual?.version === 1)
    .slice()
    .sort((a, b) => a.timestamp - b.timestamp || a.createdAt - b.createdAt);
  const scenes = new Map();
  for (const frame of ordered) {
    const key = frame.visual.sceneId;
    if (!scenes.has(key))
      scenes.set(key, {
        id: key,
        start: frame.timestamp,
        end: frame.timestamp,
        frames: [],
        labels: new Set(),
      });
    const scene = scenes.get(key);
    scene.end = frame.timestamp;
    scene.frames.push(frame);
    scene.labels.add(frame.visual.label);
  }
  return [...scenes.values()].map((scene) => {
    const score = (frame) => {
      const q = frame.visual.quality;
      return (
        q.contrast * 0.3 +
        Math.min(q.sharpness, 0.3) * 0.7 -
        (q.softEdges ? 0.1 : 0)
      );
    };
    const representative = scene.frames.reduce((best, frame) =>
      score(frame) > score(best) ? frame : best,
    );
    return { ...scene, labels: [...scene.labels], representative };
  });
}
