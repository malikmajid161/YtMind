import assert from "node:assert/strict";
import test from "node:test";
import { runVideoAgent } from "../agents/video-pipeline.js";
import { detectObjects } from "../cv/object-detection.js";

test("fact-check uses frame, CV, claim planning, lookup, reasoning and formatter in order", async () => {
  const order = [];
  const states = [];
  const expected = { answer: "Checked" };
  const result = await runVideoAgent({
    mode: "facts",
    signal: new AbortController().signal,
    sampleCount: 2,
    publish: (state) => states.push(state),
    tools: {
      extract: async (index) => (order.push("extract"), { timestamp: index }),
      analyze: async (frame) => (order.push("analyze"), frame),
      scenes: () => (order.push("scenes"), []),
      transcript: async () => (order.push("transcript"), [{ text: "Claim" }]),
      reason: async (_, evidence, options) => {
        order.push(options?.json ? "plan" : "reason");
        if (options?.json) return { queries: ["claim"] };
        assert.equal(evidence.sources[0].pages[0].title, "Evidence");
        return expected.answer;
      },
      lookup: async (queries) => {
        order.push("lookup");
        assert.deepEqual(queries, ["claim"]);
        return [{ pages: [{ title: "Evidence" }] }];
      },
      format: async ({ answer }) => (order.push("format"), { answer }),
    },
  });
  assert.deepEqual(result, expected);
  assert.deepEqual(order, [
    "extract",
    "analyze",
    "extract",
    "analyze",
    "scenes",
    "transcript",
    "plan",
    "lookup",
    "reason",
    "format",
  ]);
  assert.equal(states[0].frames.length, 0);
  assert.equal(states.at(-1).status, "complete");
});

test("optional object recognition sends one image and filters invalid confidence", async () => {
  const frame = { image: "data:image/jpeg;base64,test" };
  const objects = await detectObjects(frame, async (_, content, options) => {
    assert.equal(content[1].image_url.url, frame.image);
    assert.equal(options.json, true);
    return {
      objects: [
        { label: " Chair ", confidence: 0.9 },
        { label: "Invalid", confidence: 2 },
      ],
    };
  });
  assert.deepEqual(objects, [{ label: "Chair", confidence: 0.9 }]);
});
