# YTMind architecture

The [source tree](FILE_TREE.md) lists the application and test files. The [video pipeline diagram](VIDEO_AGENT_PIPELINE.md) follows a run from the YouTube player to the workspace result.

| Layer | Responsibilities |
| --- | --- |
| [Extension](../extension) | Manifest V3 registration, popup, browser messaging, privacy checks, content capture and offscreen audio |
| [Agents](../agents) | Video task registry, bounded orchestration, Groq reasoning, reference lookup and study workflows |
| [Computer vision](../cv) | Frame extraction, local layout and scene tracking, optional object labels and offline OCR |
| [UI](../ui) | Video workspace, side panel, citation rendering, settings and print |
| [Shared](../shared) | IndexedDB storage, settings, source normalization, retrieval and build tooling |
| [Desktop](../desktop) | Reservation for the replacement Windows companion |

The extension worker checks message senders and live tab identity. IndexedDB holds saved sources and study outputs. Extension-local storage holds configuration. The video workspace owns transient run state and thumbnails. It sends sampled text to Groq for cloud reasoning and sends images only when the run enables object recognition. Fact-check searches send short query strings to Wikipedia.

The legacy side panel continues to use the storage and service APIs. The optional local media and browser helper uses loopback HTTP at `127.0.0.1:4175`. Run `npm run build:extended` for the side panel features that require bundled OCR and Python runtimes.
