# YTMind visual video analysis — 3.0.43

## What is implemented

The new pipeline analyzes **video pixels**, independently of webpage DOM extraction:

`sampled frame → grayscale/Sobel features → temporal comparison → visual sections → region tracking → keyframes → OCR`

Live YouTube indexing and uploaded frame images both use this pipeline. Open **Frames** to inspect the visual timeline, candidate frame types, region boxes, quality measurements, and selected snapshots. The timeline links to a representative frame chosen using contrast and sharpness. Download visual analysis JSON to inspect the metadata without exporting frame images.

### Image features and regions

Analysis preserves aspect ratio and scales the longest dimension to 320 pixels. It computes a normalized 64-bin RGB histogram, luminance and edge-density grids, Sobel gradients, a nine-bin orientation histogram, contrast, Laplacian sharpness, and horizontal edge bands. Thresholded edge-grid components and horizontal dilation produce candidate text/graphic panels. Bounding boxes use normalized coordinates, so overlays line up with the original frame.

Panels are matched between adjacent samples by intersection over union above 0.25. Region identities survive overlapping motion; appearances, disappearances and changes are recorded. This is panel tracking, not semantic object recognition or optical-flow tracking.

### Sampled sections and keyframes

The boundary score combines color-histogram distance, luminance-grid change and edge-layout change. A new section requires score above 0.26 and changed-tile coverage above 20%. Local changes are compared with the last accepted keyframe, rather than just the previous sample, so gradual edits can accumulate. A sharper image can also become a keyframe. Rejected queue writes do not commit the keyframe baseline.

Backward seeks or unusually large timestamp gaps reset the temporal state. Unique capture-run IDs prevent independent indexing sessions from merging. Capture interval, normal pause/visibility rules, the pending OCR queue limit and manual/periodic overrides remain in effect. Sections end at their last observed frame, not at an inferred unseen boundary.

### Frame-type estimates

The available labels are `slide`, `code-screen`, `diagram-like`, `presenter-like`, `demonstration-like`, `blank`, and `unknown`. They use simple image statistics and temporal motion. Code syntax from OCR can refine a candidate code-screen label; this refinement is explicitly identified as OCR evidence.

These are **heuristic hypotheses, not trained classifier predictions**. Their numerical scores are not calibrated probabilities. The weak skin-color cue used for presenter-like frames is not a face detector and is unreliable across lighting, skin tones, backgrounds and animation. Diagram-like does not mean the diagram has been understood; demonstration-like does not describe an action. Dense drawings can resemble text; camera movement and lighting changes can resemble cuts. No protected traits or identities are inferred.

### OCR preparation

Weak original OCR results can trigger one local retry with grayscale conversion, percentile contrast stretching, bounded upscaling and dark-background inversion. A retry is selected only if it returns accepted text with a sufficiently better recognition score, or if the original had no accepted text. Otherwise the original result is retained. Confidence is not a correctness guarantee; no code symbols or missing lines are repaired by a language model.

Visual keyframes are retained even when OCR finds no text or when another frame has the same OCR text. This prevents text deduplication from deleting scene evidence. Existing records remain usable without visual metadata.

## Verification

```powershell
npm run check
$env:TEST_BROWSER_EXE = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
npm run test:vision
npm run test:ocr
npm run test:ocr:urdu
npm run test:extension
```

The browser executable override is optional if Playwright Chromium is installed.

The controlled visual test uses eight authored synthetic samples: repeated slides, a local edit, a dark editor, another edit and a diagram. It retains five keyframes, skips three duplicates and identifies three section starts including the initial frame. The report is `docs/research/results/vision-controlled.json`. Browser checks additionally exercise actual canvas pixels, blur measurement, dark-background preprocessing, image upload, local OCR, IndexedDB retention, overlays, JSON export and narrow layouts. No external API calls are made by the vision test.

The 11-image English OCR test produced 9 exact normalized matches and mean character error rate approximately 0.0097. Original-only OCR achieved the same error rate on this small set; **these results do not establish an OCR accuracy improvement**. One tiny-text fixture exercised the retry and correctly retained the original when preprocessing was worse. The single authored Urdu phrase was recognized exactly. Reports retain expected text, recognized text and baseline results.

The tests are engineering evidence on authored fixtures. They do not measure real YouTube scene-boundary accuracy, presenter recognition, region-detection IoU against human annotations or classification generalization. A larger labeled real-video evaluation is still required. The pipeline cannot analyze frames that were not sampled, execute notebook code, understand arbitrary diagrams or produce a complete semantic summary of visual actions.

## Source files

- `cv/vision.js`: pixel features, candidate labels, temporal sections, region tracking, keyframe decisions and metadata validation.
- `cv/vision-image.js`: browser image decoding, analysis resizing and OCR preparation.
- `extension/content.js`: live YouTube sampling and keyframe submission.
- `shared/service.js`: persistent visual metadata and OCR refinement.
- `ui/vision-ui.js`: section timeline, region overlays and visual diagnostics.
- `tests/vision.test.js`, `tests/vision-browser.mjs`: controlled algorithm and browser checks.

Baseline scene and region analysis runs locally. The new video workspace can optionally send representative images to Groq Vision when object identification is selected for that run.
