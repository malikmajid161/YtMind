import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../shared/db.js";
import { createService } from "../shared/service.js";
import { defaults } from "../shared/core.js";
import { analyzeVisualFrame, createVisualTracker } from "../cv/vision.js";
import { fixtureFrame } from "./vision-fixtures.js";

test("visual keyframes and region tracks survive duplicate or missing OCR", async () => {
  const [service] = services();
  const videoId = "visual12345";
  await service.dispatch({ type: "SESSION", videoId, title: "CV fixture" });
  const pixels = fixtureFrame("slide");
  const visual = createVisualTracker("stored").sample(
    analyzeVisualFrame(pixels.pixels, pixels.width, pixels.height),
    0,
  ).visual;
  for (let i = 0; i < 2; i++) {
    const id = await service.dispatch({
      type: "FRAME",
      videoId,
      timestamp: i * 5,
      image: "data:image/jpeg;base64,AAAA",
      visual,
    });
    await service.dispatch({
      type: "OCR",
      id,
      text: "def run():\n    return result",
      confidence: 95,
    });
  }
  const empty = await service.dispatch({
    type: "FRAME",
    videoId,
    timestamp: 10,
    image: "data:image/jpeg;base64,AAAA",
    visual,
  });
  await service.dispatch({ type: "OCR", id: empty, text: "", confidence: 0 });
  const frames = await service.dispatch({ type: "FRAMES", videoId });
  assert.equal(frames.length, 3);
  assert.equal(frames.filter((frame) => frame.status === "ready").length, 2);
  assert.equal(frames.find((frame) => frame.id === empty).status, "no-text");
  assert.ok(frames.every((frame) => frame.visual.regions.length > 0));
  assert.equal(
    frames.find((frame) => frame.status === "ready").visual.label,
    "code-screen",
  );
});
function services() {
  const name = "multi-" + crypto.randomUUID();
  const factory = () =>
    createService({
      store: new Store(name),
      readSettings: async () => ({
        ...defaults,
        apiKey: "fixture",
        sage: false,
        deep: false,
      }),
      writeSettings: async () => {},
    });
  return [factory(), factory()];
}
test("clearing in a second workspace invalidates the first workspace's in-flight answer", async () => {
  const [a, b] = services();
  await a.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Tutorial",
  });
  await a.dispatch({
    type: "IMPORT",
    videoId: "abcdefghijk",
    text: "Run npm install.",
  });
  let started, finish;
  const begun = new Promise((r) => (started = r)),
    pending = new Promise((r) => (finish = r));
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    started();
    await pending;
    return Response.json({
      choices: [{ message: { content: "Run npm install. [E1]" } }],
    });
  };
  try {
    const work = a.dispatch({
      type: "GENERATE",
      videoId: "abcdefghijk",
      mode: "notes",
    });
    await begun;
    await b.dispatch({ type: "CLEAR" });
    await b.dispatch({
      type: "SESSION",
      videoId: "abcdefghijk",
      title: "New source",
    });
    finish();
    await assert.rejects(work, /cleared during generation/);
    assert.deepEqual(
      (await b.dispatch({ type: "STATE" })).sessions[0].outputs,
      [],
    );
  } finally {
    globalThis.fetch = oldFetch;
    finish?.();
  }
});
test("reviewed imports reject a changed source instead of overwriting it", async () => {
  const [a, b] = services();
  await a.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Tutorial",
  });
  const initial = (await a.dispatch({ type: "STATE" })).sessions[0];
  await b.dispatch({
    type: "IMPORT",
    videoId: "abcdefghijk",
    text: "Newer source",
  });
  await assert.rejects(
    a.dispatch({
      type: "IMPORT_SEGMENTS",
      videoId: "abcdefghijk",
      expectedCreatedAt: initial.createdAt,
      expectedVersion: initial.transcriptVersion,
      segments: [{ text: "Stale speech", startTime: 3 }],
      source: "audio",
    }),
    /source changed/,
  );
  assert.equal(
    (await a.dispatch({ type: "STATE" })).sessions[0].transcript[0].text,
    "Newer source",
  );
});

test("five lecture notes persist and resume across service instances with one API call per source", async () => {
  const [a, b] = services();
  for (let index = 1; index <= 5; index++) {
    const videoId = `lecture000${index}`;
    await a.dispatch({ type: "SESSION", videoId, title: `Lecture ${index}` });
    await a.dispatch({
      type: "IMPORT",
      videoId,
      text: `Lecture ${index} explains source concept ${index}.`,
    });
    await a.dispatch({ type: "PIN", videoId, pinned: true });
  }
  const original = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async () => {
    requests++;
    return Response.json({
      choices: [{ message: { content: "Source-linked notes. [E1]" } }],
    });
  };
  try {
    await a.dispatch({ type: "BATCH_START" });
    let job;
    for (let i = 0; i < 5; i++)
      job = await (i % 2 ? a : b).dispatch({ type: "BATCH_STEP" });
    assert.equal(job.status, "complete");
    assert.equal(requests, 5);
    const state = await a.dispatch({ type: "STATE" });
    assert.equal(
      state.sessions.filter((s) => s.outputs.length === 1).length,
      5,
    );
    await a.dispatch({ type: "CLEAR" });
    assert.equal((await b.dispatch({ type: "STATE" })).batch, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("failed caption retry preserves previously saved caption evidence", async () => {
  const [service] = services();
  await service.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Tutorial",
  });
  await service.dispatch({
    type: "TRANSCRIPT",
    videoId: "abcdefghijk",
    segments: [{ text: "Install Python", startTime: 10 }],
    source: "player captions",
  });
  await service.dispatch({
    type: "TRANSCRIPT",
    videoId: "abcdefghijk",
    segments: [],
    status: "blocked",
    message: "Sign in",
  });
  const saved = (await service.dispatch({ type: "STATE" })).sessions[0];
  assert.equal(saved.captionStatus, "ready");
  assert.deepEqual(saved.transcript, [
    { text: "Install Python", startTime: 10 },
  ]);
});

test("Ask uses captured foreign-language context even when English keywords do not match", async () => {
  const [service] = services();
  await service.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Urdu lecture",
  });
  await service.dispatch({
    type: "IMPORT",
    videoId: "abcdefghijk",
    text: "یہ ایک کتاب ہے",
  });
  const oldFetch = globalThis.fetch;
  let request;
  globalThis.fetch = async (_, options) => {
    const body = JSON.parse(options.body);
    if (!body.response_format) request = body;
    return Response.json({
      choices: [{ message: { content: body.response_format
        ? JSON.stringify({ status: "supported", reason: "Matches the caption.", claims: [{ text: "The source describes a book.", verdict: "supported", refs: [1] }] })
        : "The source describes a book. [E1]" } }],
    });
  };
  try {
    const output = await service.dispatch({
      type: "GENERATE",
      videoId: "abcdefghijk",
      mode: "chat",
      query: "What object is discussed?",
    });
    assert.equal(output.coverage.selected, output.coverage.total);
    assert.ok(output.evidence.length > 0);
    assert.ok(JSON.stringify(request).includes("یہ ایک کتاب ہے"));
    assert.ok(JSON.stringify(request).includes("clear English"));
    assert.equal(output.verification.status, "supported");
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("Roman Urdu questions retain source context and speaking notes process the captured source", async () => {
  const [service] = services();
  await service.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Setup lesson",
  });
  await service.dispatch({
    type: "IMPORT",
    videoId: "abcdefghijk",
    text: "Install Node.js. Run npm install.",
  });
  const previousFetch = globalThis.fetch;
  const requests = [];
  globalThis.fetch = async (_, options) => {
    requests.push(JSON.parse(options.body));
    return Response.json({
      choices: [
        { message: { content: "Install Node.js and run npm install. [E1]" } },
      ],
    });
  };
  try {
    const answer = await service.dispatch({
      type: "GENERATE",
      mode: "chat",
      videoId: "abcdefghijk",
      query: "is ko shuru kesay karna hai?",
    });
    assert.ok(answer.evidence.length);
    assert.match(requests[0].messages[0].content, /Roman Urdu/);
    assert.match(requests[0].messages[1].content, /is ko shuru kesay/);
    const notes = await service.dispatch({
      type: "GENERATE",
      mode: "speaking",
      videoId: "abcdefghijk",
    });
    assert.equal(notes.mode, "speaking");
    assert.equal(notes.coverage.selected, notes.coverage.total);
    assert.match(requests.at(-1).messages[1].content, /natural script/);
    const state = await service.dispatch({ type: "STATE" });
    assert.equal(
      state.sessions[0].outputs.filter((output) => output.mode === "speaking")
        .length,
      1,
    );
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test("automatic history retains unpinned sources and outputs after expiry and reopening", async () => {
  const name = "history-" + crypto.randomUUID();
  const store = new Store(name);
  const old = await store.session({ id: "abcdefghijk", title: "Old lecture" });
  await store.put("sessions", {
    ...old,
    expiresAt: 0,
    outputs: [
      {
        id: "saved-answer",
        mode: "notes",
        answer: "Stored explanation",
        evidence: [],
      },
    ],
  });
  await store.addFrame({
    id: "old-frame",
    videoId: old.id,
    timestamp: 5,
    createdAt: 1,
    image: "stored-image",
  });
  const factory = () =>
    createService({
      store: new Store(name),
      readSettings: async () => defaults,
      writeSettings: async () => {},
    });
  const service = factory();
  const state = await service.dispatch({ type: "STATE" });
  assert.equal(state.sessions.length, 1);
  assert.equal(state.sessions[0].saved, true);
  assert.equal(state.sessions[0].pinned, false);
  await service.cleanup();
  const reopened = factory();
  assert.equal(
    (await reopened.dispatch({ type: "STATE" })).sessions[0].outputs[0].answer,
    "Stored explanation",
  );
  assert.equal(
    (await reopened.dispatch({ type: "FRAMES", videoId: old.id })).length,
    1,
  );
  await reopened.dispatch({
    type: "SESSION",
    videoId: "lmnopqrstuv",
    title: "New video",
  });
  assert.equal(
    (await reopened.dispatch({ type: "STATE" })).sessions.find(
      (s) => s.id === "lmnopqrstuv",
    ).saved,
    true,
  );
});

test("talk-show analysis processes all speech sections with deep disabled and resumes from saved history", async () => {
  const [a, b] = services();
  const videoId = "Uinx1py7Jsg";
  await a.dispatch({ type: "SESSION", videoId, title: "Short or talk show" });
  await a.dispatch({
    type: "TRANSCRIPT",
    videoId,
    segments: Array.from({ length: 20 }, (_, i) => ({
      startTime: i * 30,
      text: "The army policy is wrong. " + "Discussion context. ".repeat(70),
    })),
  });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [
                {
                  category: "institutional_criticism",
                  target: "Army policy",
                  rendering: "The speaker criticizes army policy.",
                  context: "Policy discussion.",
                  stance: "speaker statement",
                  keywords: ["policy"],
                  support: { ref: 1, quote: "The army policy is wrong." },
                },
              ],
            }),
          },
        },
      ],
    });
  try {
    let result = await a.dispatch({
      type: "GENERATE",
      videoId,
      mode: "talkshow",
    });
    assert.ok(result.totalBatches > 1);
    const total = result.totalBatches;
    const jobId = result.jobId;
    for (let i = 1; i < total; i++)
      result = await b.dispatch({
        type: "GENERATE",
        videoId,
        mode: "talkshow",
        jobId,
        batchIndex: i,
      });
    const session = (await b.dispatch({ type: "STATE" })).sessions[0];
    const outputs = session.outputs.filter((o) => o.jobId === jobId);
    assert.equal(outputs.length, total);
    assert.equal(
      outputs.reduce((n, o) => n + o.coverage.selected, 0),
      outputs[0].coverage.total,
    );
    assert.ok(
      outputs.every((o) => o.evidence.every((e) => e.kind === "caption")),
    );
    assert.equal(session.saved, true);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("a silent video generates and saves frame-backed analysis without an audio request", async () => {
  const [service] = services();
  const videoId = "silent12345";
  await service.dispatch({ type: "SESSION", videoId, title: "Silent setup" });
  const id = await service.dispatch({
    type: "FRAME",
    videoId,
    image: "data:image/jpeg;base64,AAAA",
    timestamp: 8,
  });
  await service.dispatch({
    type: "OCR",
    id,
    text: "Install Python using the setup wizard.",
    confidence: 95,
  });
  const oldFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async (url, request) => {
    calls++;
    assert.match(url, /chat\/completions/);
    assert.match(
      JSON.parse(request.body).messages[1].content,
      /Install Python/,
    );
    return Response.json({
      choices: [
        {
          message: {
            content: JSON.stringify({
              findings: [
                {
                  category: "instruction",
                  speaker: "",
                  target: "Python setup",
                  rendering: "The screen shows how to install Python.",
                  context: "Use the setup wizard shown in the instructions.",
                  keywords: ["Python"],
                  stance: "uncertain",
                  support: {
                    ref: 1,
                    quote: "Install Python using the setup wizard.",
                  },
                },
              ],
              moreFindings: false,
            }),
          },
        },
      ],
    });
  };
  try {
    const output = await service.dispatch({
      type: "GENERATE",
      videoId,
      mode: "talkshow",
    });
    assert.equal(calls, 1);
    assert.equal(output.evidence[0].kind, "frame");
    assert.match(output.answer, /On-screen text/);
    const session = (await service.dispatch({ type: "STATE" })).sessions[0];
    assert.equal(session.transcript.length, 0);
    assert.equal(session.outputs.length, 1);
  } finally {
    globalThis.fetch = oldFetch;
  }
});
