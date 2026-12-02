# Contributing to YTMind

Use the project folders in [README.md](README.md). Keep one source of truth for every implementation, fixture, and document. Reuse or move a file when another module needs it. If two modules need the same utility or type, move the common definition to the appropriate shared module and update its imports. Generated builds and test artifacts belong in ignored output directories.

Run `npm run check` before submission. The duplicate check fails on byte-identical files across the source, test and documentation directories. Review changes for semantically duplicate code as well.

Register a video task in `agents/video-tasks.js`. Add a tool in its owning directory and wire it through the workspace tool adapter when the task needs a new capability. Keep DOM rendering in `ui/` and Chrome permissions and messaging in `extension/`.
