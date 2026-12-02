# Browser answer structure pilot — 27 October 2026

## Question and implementation
Can YTMind display provider answers more faithfully by preserving the visible assistant DOM rather than passing `innerText` to its reader?

The implementation captures only the selected assistant reply on Claude or ChatGPT, converts supported visible headings/lists/code/tables/source links to Markdown, and renders it through the same sanitizer and typography used by the YouTube notes interface. Hidden text, user turns, scripts, toolbar buttons and unsafe links are excluded. Code-fence length adapts to embedded backticks. Raw text is retained separately. Long capture is explicitly marked partial.

A local **At a glance** panel shows up to three selected paragraph excerpts. These are quoted source extracts, not an AI paraphrase or independently verified summary. Existing webpage Summary generation is unchanged.

## Controlled results
Command: `node tests/browser-structure.mjs`.

Ten unique synthetic content fixtures were tested under both provider selector profiles: **20 executions, not 20 independent documents**. There are 36 predefined structural units in total and six code-block executions. A separate long-answer case checks truncation disclosure.

| Display/capture method | Structural units reconstructed | Exact typed code blocks |
|---|---:|---:|
| Plain text with line breaks (current behavior baseline) | 0/36 | 0/6 |
| Existing plain capture parsed as Markdown | 4/36 | 0/6 |
| Visible DOM structure captured as Markdown | 36/36 | 6/6 |

**Metric interpretation:** These are reconstruction checks, not factual accuracy, user preference or downstream reasoning scores. The plain-text baseline has no structural tags by definition; its zero is not evidence of zero information. Raw text already retained code characters in all six cases. The improvement measured here is recovering typed boundaries/links/tables and preserving code inside a rendered `pre/code` block. It does not establish better AI-generated content or summary accuracy.

Fixtures cover headings, lists, ordered steps, tables, source links, Python whitespace and blank lines, embedded Markdown fences, inline backticks, hidden/tool controls, nested assistant wrappers and multilingual code. The extension integration test additionally checks that provider headings, code, tables and excerpts reach the real panel safely at narrow widths. Provider pages in that test are controlled HTML fixtures; no private/live provider account was used.

## Reproducibility

- Fixture definitions, assertions and three-way comparison: `tests/browser-structure.mjs`.
- Extension workflow and safe rendered-output regression: `tests/browser-agent-browser.mjs`.
- Capturer: `src/browser-agent.js` (`providerStep`, injected into the selected provider tab).
- UI: `src/browser-agent-ui.js`; safe shared reader: `src/panel.js`.
- Full results: `artifacts/browser-structure-results.json`.

## Prior work and novelty boundary

HTML/document conversion to structure-preserving Markdown already exists. Microsoft MarkItDown explicitly targets structured document conversion, and Jina Reader provides webpage-to-Markdown extraction. ReaderLM-v2 also studies HTML conversion. This pilot is an application-specific integration and ablation; it is **not evidence of a new conversion algorithm or a novel research contribution**.

Primary references checked on 27 October 2026:
- Microsoft MarkItDown: https://github.com/microsoft/markitdown
- Jina Reader: https://github.com/jina-ai/reader
- ReaderLM-v2 paper: https://arxiv.org/abs/2503.01151

## Candidate research direction and next gate

A defensible next question is whether source-bounded, truncation-aware capture preserves actionable code and citation traceability under real provider streaming/layout changes. Before making a paper claim, freeze a held-out corpus of real, consented answers; compare against a strong HTML-to-Markdown baseline; test incremental DOM revisions, virtualized replies, complex tables and math; and obtain blinded human judgments plus downstream task-accuracy measurements. Report costs, latency and failure rates. No significance, superiority or summary-quality claim is made from the present small synthetic test.

Current limits: only Claude/ChatGPT selectors are covered; rich math, spanning table cells, images and provider artifacts are not reconstructed. Excerpts may omit important context. Captured source material remains unverified. The 20,000-node/200,000-character guard can produce partial capture, which is shown in the UI.
