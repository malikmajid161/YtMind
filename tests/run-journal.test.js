import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { RunJournal } from "../shared/run-journal.js";

test("run journal commits ordered events and restores final output without image payloads", async () => {
  const journal = new RunJournal();
  const videoId = crypto.randomUUID();
  const runId = await journal.create(videoId, "notes");
  const first = await journal.append(runId, {
    status: "running",
    stage: 0,
    detail: "Capture",
    frames: [{ image: "large" }],
  });
  const last = await journal.append(runId, {
    status: "complete",
    stage: 3,
    detail: "Complete",
    frames: [],
    output: {
      answer: "Saved",
      scenes: [{ representative: { image: "large" } }],
      sources: [],
    },
  });
  assert.equal(first.sequence, 1);
  assert.equal(last.sequence, 2);
  const restored = await new RunJournal().latest(videoId);
  assert.equal(restored.status, "complete");
  assert.equal(restored.snapshot.output.answer, "Saved");
  assert.deepEqual(restored.snapshot.output.scenes, []);
  assert.deepEqual(restored.snapshot.frames, []);
});

test("missing run aborts atomically and leaves other records intact", async () => {
  const journal = new RunJournal();
  const videoId = crypto.randomUUID();
  await journal.create(videoId, "scenes");
  await assert.rejects(journal.append("missing-run", { status: "failed" }));
  assert.equal((await journal.latest(videoId)).status, "running");
});
