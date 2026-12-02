# Source tree

The application root is `app/`. Dependency installations, generated builds, and local QA artifacts are omitted.

```text
app/
├── .github/
│   └── workflows/
│       └── ci.yml
├── agents/
│   ├── agent-page-context.js
│   ├── agents.js
│   ├── browser-agent.js
│   ├── browser-task-client.js
│   ├── chrome-automation.js
│   ├── claim-lookup.js
│   ├── code.js
│   ├── counterexample-ai.js
│   ├── counterexample-contract.js
│   ├── counterexample-engine.js
│   ├── counterexample-mutations.js
│   ├── counterexample-python.js
│   ├── counterexample-runner.js
│   ├── counterexample-sandbox.js
│   ├── counterexample-worker.js
│   ├── english.js
│   ├── groq.js
│   ├── lab.js
│   ├── talkshow.js
│   ├── video-pipeline.js
│   ├── video-study-context.js
│   └── video-tasks.js
├── cv/
│   ├── frame-extractor.js
│   ├── object-detection.js
│   ├── ocr-quality.js
│   ├── ocr.js
│   ├── vision-image.js
│   ├── vision.js
│   └── visual-source.js
├── desktop/
│   └── README.md
├── docs/
│   ├── research/
│   │   ├── baselines/
│   │   │   └── v1-embedder.js
│   │   ├── results/
│   │   │   ├── caption-debug.json
│   │   │   ├── counterexample-benchmark.json
│   │   │   ├── counterexample-challenge.json
│   │   │   ├── groq-initial-unavailable-models.json
│   │   │   ├── groq-live-controlled.json
│   │   │   ├── groq-qwen-rate-limited.json
│   │   │   ├── live-art-track.json
│   │   │   ├── live-audio.json
│   │   │   ├── live-code.json
│   │   │   ├── live-lecture-batch-before-retry.json
│   │   │   ├── live-lecture-batch-node-failure.json
│   │   │   ├── live-lecture-batch.json
│   │   │   ├── live-link-FhMFEq6_G-k.json
│   │   │   ├── live-link.json
│   │   │   ├── live-studio.json
│   │   │   ├── native-audio-initial-failure.json
│   │   │   ├── native-audio-smoke.json
│   │   │   ├── native-helper-live.json
│   │   │   ├── ocr-controlled.json
│   │   │   ├── ocr-segmentation-trial.json
│   │   │   ├── retrieval-controlled.json
│   │   │   ├── urdu-ocr.json
│   │   │   ├── vision-controlled.json
│   │   │   ├── youtube-before-metadata-fix.json
│   │   │   ├── youtube-initial-probe.json
│   │   │   ├── youtube-live.json
│   │   │   ├── youtube-second-probe.json
│   │   │   └── youtube-title-fixed-probe.json
│   │   ├── analyze-counterexample-study.mjs
│   │   ├── ANNOTATION_RUBRIC.md
│   │   ├── BROWSER_STRUCTURE_PILOT.md
│   │   ├── corpus.json
│   │   ├── counterexample-challenge.json
│   │   ├── counterexample-corpus.json
│   │   ├── COUNTEREXAMPLE_CHALLENGE_RESULTS.md
│   │   ├── COUNTEREXAMPLE_PROTOCOL.md
│   │   ├── COUNTEREXAMPLE_RESULTS.md
│   │   ├── live-cases.json
│   │   ├── live-report.mjs
│   │   ├── LIVE_PILOT.md
│   │   ├── PAPER_DRAFT.md
│   │   ├── PILOT_RESULTS.md
│   │   ├── PROTOCOL.md
│   │   ├── provider-check.mjs
│   │   ├── references.bib
│   │   ├── report.mjs
│   │   ├── run-counterexample.mjs
│   │   ├── run-live.mjs
│   │   ├── run-retrieval.mjs
│   │   └── stress-corpus.json
│   ├── ARCHITECTURE_MAP.md
│   ├── COMPETITORS.md
│   ├── COMPUTER_VISION.md
│   ├── COUNTEREXAMPLE_LAB_PLAN.md
│   ├── CRITIQUE.md
│   ├── FILE_TREE.md
│   ├── VALIDATION.md
│   ├── VIDEO_AGENT_PIPELINE.md
│   └── VIDEO_COVERAGE.md
├── extension/
│   ├── icons/
│   │   ├── icon128.png
│   │   ├── icon16.png
│   │   └── icon48.png
│   ├── licenses/
│   │   ├── DOMPurify-Apache-2.0.txt
│   │   ├── English-data-source.md
│   │   ├── fflate-MIT.txt
│   │   ├── marked-MIT.txt
│   │   ├── Pyodide-MPL-2.0.txt
│   │   ├── Python-3.13.2-license.txt
│   │   ├── Tesseract-Apache-2.0.txt
│   │   ├── Tesseract-core-license.txt
│   │   ├── Urdu-data-source.md
│   │   └── wasm-feature-detect-Apache-2.0.txt
│   ├── background.js
│   ├── capture-audio.js
│   ├── connection.js
│   ├── content.js
│   ├── counterexample-sandbox.html
│   ├── extension-context.js
│   ├── manifest.json
│   ├── offscreen.html
│   ├── offscreen.js
│   ├── THIRD_PARTY_NOTICES.md
│   └── web-content.js
├── shared/
│   ├── tooling/
│   │   ├── atomic-state.mjs
│   │   ├── browser-job.py
│   │   ├── browser-tasks.mjs
│   │   ├── build.mjs
│   │   ├── check-duplicates.mjs
│   │   ├── check-secrets.mjs
│   │   ├── media-job.py
│   │   ├── media.mjs
│   │   ├── native-helper.mjs
│   │   ├── ocr-loader.mjs
│   │   ├── package.mjs
│   │   ├── preview.mjs
│   │   ├── setup-browser.mjs
│   │   └── setup-media.mjs
│   ├── access-policy.js
│   ├── audio.js
│   ├── chrome-history.js
│   ├── core.js
│   ├── db.js
│   ├── drawer-preferences.js
│   ├── editor-context.js
│   ├── helper-client.js
│   ├── library-search.js
│   ├── page-details.js
│   ├── page-source.js
│   ├── privacy-text.js
│   ├── service.js
│   ├── shorts-follow.js
│   ├── source-budget.js
│   ├── source-timeline.js
│   ├── source.js
│   ├── transcript.js
│   └── web-history.js
├── tests/
│   ├── access-policy.test.js
│   ├── agent-page-context.test.js
│   ├── agents.test.js
│   ├── atomic-state.test.js
│   ├── background.test.js
│   ├── browser-agent-browser.mjs
│   ├── browser-agent.test.js
│   ├── browser-scraper.mjs
│   ├── browser-structure.mjs
│   ├── browser-tasks.test.js
│   ├── caption-diagnostic.mjs
│   ├── capture-audio.test.js
│   ├── chrome-automation-browser.mjs
│   ├── chrome-automation-dom.mjs
│   ├── chrome-automation.test.js
│   ├── chrome-history.test.js
│   ├── code.test.js
│   ├── connection.test.js
│   ├── core.test.js
│   ├── counterexample-browser.mjs
│   ├── counterexample-study.test.js
│   ├── counterexample-ui.mjs
│   ├── counterexample.test.js
│   ├── db.test.js
│   ├── drawer-preferences.test.js
│   ├── english.test.js
│   ├── extension-context.test.js
│   ├── extension.mjs
│   ├── helper-client.test.js
│   ├── lab.test.js
│   ├── library-search.test.js
│   ├── live-art-track.mjs
│   ├── live-audio.mjs
│   ├── live-batch.mjs
│   ├── live-code.mjs
│   ├── live-link.mjs
│   ├── live-studio.mjs
│   ├── live-youtube.mjs
│   ├── media.test.js
│   ├── native-audio.mjs
│   ├── ocr-loader.test.js
│   ├── ocr-quality.test.js
│   ├── ocr-urdu.mjs
│   ├── ocr.mjs
│   ├── page-source.test.js
│   ├── provider.test.js
│   ├── reading-browser.mjs
│   ├── service.test.js
│   ├── shorts-follow.test.js
│   ├── source-budget.test.js
│   ├── source-timeline.test.js
│   ├── source.test.js
│   ├── studio.mjs
│   ├── talkshow.test.js
│   ├── transcript.test.js
│   ├── ui.mjs
│   ├── video-pipeline.test.js
│   ├── video-study-context.test.js
│   ├── video-workspace.mjs
│   ├── vision-browser.mjs
│   ├── vision-fixtures.js
│   ├── vision.test.js
│   ├── visual-source.test.js
│   └── web-history.test.js
├── ui/
│   ├── browser-agent-ui.js
│   ├── chrome-automation-ui.js
│   ├── counterexample-ui.js
│   ├── panel.css
│   ├── panel.html
│   ├── panel.js
│   ├── pdf-export.js
│   ├── preview-data.js
│   ├── print.css
│   ├── print.html
│   ├── print.js
│   ├── privacy-ui.js
│   ├── studio.js
│   ├── video-workspace.css
│   ├── video-workspace.html
│   ├── video-workspace.js
│   ├── vision-ui.js
│   └── workspace-hub.js
├── .gitignore
├── CONTRIBUTING.md
├── package-lock.json
├── package.json
└── README.md
```

