import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStudyRequest,
  relatedStudyContext,
  selectStudyEvidence,
  videoStudyEvidence,
} from "../agents/video-study-context.js";

test("video study keeps source timestamps and includes caption and CV context", () => {
  const session = {
    id: "abcdefghijk",
    title: "Prism",
    transcript: [
      { startTime: 5, text: "White light enters a prism." },
      { startTime: 17, text: "The spectrum spreads." },
    ],
  };
  const frames = [
    {
      id: "f1",
      timestamp: 12,
      visual: {
        label: "Slide",
        summary: "A diagram of a light beam",
      },
    },
  ];
  const evidence = selectStudyEvidence(
    videoStudyEvidence(session, frames),
    "light",
  );
  const { context, question } = JSON.parse(
    buildStudyRequest(evidence, {}, "What happens to light?", "quiz"),
  );
  assert.equal(question, "What happens to light?");
  assert.deepEqual(
    context.relevant_transcript_chunks.map((row) => row.timestamp),
    ["0:05", "0:17"],
  );
  assert.equal(context.relevant_frame_descriptions[0].reference, "[E2]");
  assert.equal(context.relevant_frame_descriptions[0].timestamp, "0:12");
  assert.match(context.relevant_frame_descriptions[0].text, /diagram/);
});

test("video study does not read saved pages if web access is off", async () => {
  const session = {
    id: "abcdefghijk",
    title: "Prism",
    personalNotes: "Review dispersion.",
  };
  const store = {
    async read(name) {
      assert.equal(name, "sessions");
      return [
        session,
        {
          id: "lmnopqrstuv",
          title: "Optics",
          transcript: [{ startTime: 20, text: "A prism separates light." }],
        },
      ];
    },
  };
  const context = await relatedStudyContext(store, session, "prism", false);
  assert.equal(context.related_past_videos[0].title, "Optics");
  assert.deepEqual(context.saved_articles_on_topic, []);
  assert.deepEqual(context.user_notes, ["Review dispersion."]);
});
