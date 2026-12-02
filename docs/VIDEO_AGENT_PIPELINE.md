# Video agent pipeline

```mermaid
flowchart LR
  Popup --> Workspace
  Workspace --> Worker
  Worker --> Player
  Player --> FrameExtractor
  FrameExtractor --> VisualAnalyzer
  VisualAnalyzer --> SceneTracker
  SceneTracker --> Reasoner
  TranscriptStore --> Reasoner
  Reasoner --> Formatter
  Formatter --> Workspace
  Reasoner -->|Fact-check| Wikipedia
  Wikipedia --> Reasoner
  SceneTracker -->|Opt-in object identification| GroqVision
  GroqVision --> Reasoner
```

The workspace owns each run and exposes the current stage, sampled frames, completion or failure, and cancellation. The Chrome worker checks YouTube access and verifies the live tab and video ID for each frame. Provider calls recheck YouTube and Cloud AI permissions. Closing the workspace cancels its in-flight requests. The run does not modify the video playback position.

The scanner uses lightweight pixel analysis and region tracking on six samples. Scene detection groups layout changes locally. Optional Groq Vision labels objects in representative frames from up to three scenes. Its confidence scores are model estimates. Other tasks combine scene metadata with a bounded sample of saved transcript segments. Fact-checking uses a claim extraction pass, up to three Wikipedia searches, and an evidence-based assessment. The assessment links to retrieved pages and can leave claims unresolved.

The standard build omits the offline OCR and Python runtimes. The extended build includes them for the original side panel workflows. Neither build depends on the Windows companion.
