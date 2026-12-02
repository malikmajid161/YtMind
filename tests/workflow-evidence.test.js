import test from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { Store } from "../shared/db.js";
import { createService } from "../shared/service.js";

test("workflow source includes every stored segment and projects OCR without captured image payloads", async () => {
  const store = new Store(`workflow-evidence-${crypto.randomUUID()}`);
  const videoId = "abcdefghijk";
  const transcript = Array.from({ length: 240 }, (_, index) => ({
    startTime: index * 5,
    text: `Source segment ${index}`,
  }));
  await store.put("sessions", {
    id: videoId,
    title: "Lecture",
    transcript,
    captionSource: "captions",
  });
  await store.put("frames", {
    id: "frame",
    videoId,
    timestamp: 12,
    ocrText: "Readable slide",
    image: "heavy-image-payload",
  });
  const service = createService({
    store,
    readSettings: async () => ({ autoNotes: false, autoCode: false }),
  });
  const source = await service.dispatch({ type: "AGENT_EVIDENCE", videoId });
  assert.equal(source.transcript.length, 240);
  assert.equal(source.transcript.at(-1).text, "Source segment 239");
  assert.deepEqual(source.ocr, [{ startTime: 12, text: "Readable slide" }]);
  assert.ok(!JSON.stringify(source).includes("heavy-image-payload"));
});
