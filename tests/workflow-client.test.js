import test from "node:test";
import assert from "node:assert/strict";
import { WorkflowClient } from "../shared/workflow-client.js";

function extensionContext(t) {
  const previous = globalThis.chrome;
  globalThis.chrome = { runtime: { id: "a".repeat(32) } };
  t.after(() => {
    globalThis.chrome = previous;
  });
}

test("expired workflow sessions reconnect once and preserve POST idempotency", async (t) => {
  extensionContext(t);
  let requests = 0,
    sessions = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.endsWith("/health")) return Response.json({ protocolVersion: 3 });
    if (url.endsWith("/session")) {
      sessions++;
      return Response.json({ token: "renewed" });
    }
    requests++;
    assert.equal(options.headers["Idempotency-Key"], "stable-request-key");
    assert.equal(JSON.parse(options.body).mode, "summary");
    return options.headers.Authorization === "Bearer expired"
      ? Response.json({}, { status: 401 })
      : Response.json({ accepted: true });
  });
  const client = new WorkflowClient();
  client.token = "expired";
  assert.deepEqual(
    await client.json("/runs", {
      method: "POST",
      body: { mode: "summary" },
      headers: { "Idempotency-Key": "stable-request-key" },
    }),
    { accepted: true },
  );
  assert.equal(requests, 2);
  assert.equal(sessions, 1);
});

test("repeated authentication rejection stops after one session renewal", async (t) => {
  extensionContext(t);
  let sessions = 0;
  t.mock.method(globalThis, "fetch", async (url) => {
    if (url.endsWith("/health")) return Response.json({ protocolVersion: 3 });
    if (url.endsWith("/session")) {
      sessions++;
      return Response.json({ token: "renewed" });
    }
    return Response.json({ detail: "Rejected" }, { status: 401 });
  });
  const client = new WorkflowClient();
  client.token = "expired";
  await assert.rejects(client.json("/runs"), (error) => error.status === 401);
  assert.equal(sessions, 1);
});

test("SSE parser handles split CRLF, Unicode and replayed event IDs", async (t) => {
  extensionContext(t);
  const events = [
    { sequence: 1, text: "اردو" },
    { sequence: 1, text: "duplicate" },
    { sequence: 2, text: "Complete" },
  ];
  const text = events
    .map((event) => `data: ${JSON.stringify(event)}\r\n\r\n`)
    .join("");
  const bytes = new TextEncoder().encode(text);
  t.mock.method(globalThis, "fetch", async (url) => {
    if (!url.includes("/events")) return Response.json({ status: "completed" });
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
          controller.close();
        },
      }),
    );
  });
  const client = new WorkflowClient();
  client.token = "fixture";
  const received = [];
  await client.stream(
    "fixture",
    0,
    (event) => received.push(event),
    new AbortController().signal,
  );
  assert.deepEqual(received, [events[0], events[2]]);
});

test("stream connection failures notify the UI and stop promptly when aborted", async (t) => {
  extensionContext(t);
  const controller = new AbortController();
  const states = [];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls++;
    throw new TypeError("Network unavailable");
  });
  const client = new WorkflowClient();
  client.token = "fixture";
  await client.stream(
    "fixture",
    0,
    () => {},
    controller.signal,
    (state) => {
      states.push(state);
      controller.abort();
    },
  );
  assert.deepEqual(states, ["reconnecting"]);
  assert.equal(calls, 1);
});

test("stale backend protocol is detected before any run request", async (t) => {
  extensionContext(t);
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(url);
    return Response.json(
      url.endsWith("/session") ? { token: "fixture" } : { protocolVersion: 2 },
    );
  });
  const client = new WorkflowClient();
  await assert.rejects(client.json("/runs"), (error) => error.status === 426);
  assert.equal(
    calls.some((url) => url.endsWith("/runs")),
    false,
  );
});
