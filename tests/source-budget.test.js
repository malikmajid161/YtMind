import test from "node:test";
import assert from "node:assert/strict";
import { complete } from "../agents/groq.js";
import { generate } from "../agents/agents.js";
import { reduceEvidence } from "../shared/source-budget.js";
const settings = { apiKey: "fixture-secret", sage: false };
const evidence = Array.from({ length: 10 }, (_, i) => ({
  id: "source-" + i,
  text: ("Topic " + i + " source information. ").repeat(50),
  kind: "caption",
  title: "Fixture",
  startTime: i * 10,
  videoId: "v",
}));
test("provider marks 413 and context length 400 as capacity failures without exposing details", async () => {
  for (const [status, error] of [
    [413, { message: "private provider detail" }],
    [
      400,
      { code: "context_length_exceeded", message: "maximum context exceeded" },
    ],
  ]) {
    await assert.rejects(
      complete(settings, "policy", "source", {
        retries: 0,
        fetcher: async () =>
          new Response(JSON.stringify({ error }), { status }),
      }),
      (e) =>
        e.code === "SOURCE_TOO_LARGE" &&
        e.status === status &&
        !e.message.includes("private provider detail"),
    );
  }
});
test("size rejection retries smaller evidence, keeps citations mapped and discloses selection", async () => {
  const original = structuredClone(evidence),
    requests = [],
    drafts = [];
  const call = (s, system, user) =>
    complete(s, system, user, {
      retries: 0,
      fetcher: async (_url, options) => {
        const body = JSON.parse(options.body);
        requests.push(body.messages[1].content.length);
        return user.length > 8000
          ? new Response(JSON.stringify({ error: { message: "Too large" } }), {
              status: 413,
            })
          : new Response(
              JSON.stringify({
                choices: [
                  {
                    message: { content: "The source explains the topic. [E1]" },
                  },
                ],
              }),
              { status: 200 },
            );
      },
    });
  const output = await generate(
    settings,
    "notes",
    "overview",
    evidence,
    call,
    (d) => drafts.push(d),
  );
  assert.ok(requests.length > 1);
  assert.ok(requests[1] < requests[0]);
  assert.deepEqual(evidence, original);
  assert.ok(output.evidence.length < evidence.length);
  assert.match(output.answer, /Source coverage/);
  assert.equal(output.sourceCoverage.reduced, true);
  assert.ok(drafts.every((d) => d.answer.includes("Source coverage")));
  assert.equal(output.verification.status, "unchecked");
});
test("one oversized excerpt is reduced around query and retains original offsets", async () => {
  const original = [
    {
      ...evidence[0],
      text:
        "filler ".repeat(1500) + "needle answer is 42. " + "tail ".repeat(1000),
    },
  ];
  const before = structuredClone(original);
  let count = 0;
  const output = await generate(
    settings,
    "chat",
    "needle",
    original,
    async (s, policy, request) => {
      count++;
      if (request.length > 7000) {
        const e = new Error("capacity");
        e.code = "SOURCE_TOO_LARGE";
        throw e;
      }
      return "Needle answer is 42. [E1]";
    },
  );
  assert.ok(count > 1);
  assert.match(output.evidence[0].text, /needle answer/);
  assert.ok(output.evidence[0].sourceExcerpt.start > 0);
  assert.deepEqual(original, before);
  assert.match(output.answer, /shortened text/);
});
test("capacity retries are bounded and auth failures never trigger source reduction", async () => {
  let calls = 0;
  await assert.rejects(
    generate(settings, "notes", "", evidence, async () => {
      calls++;
      const e = new Error("too big");
      e.code = "SOURCE_TOO_LARGE";
      throw e;
    }),
    /too big/,
  );
  assert.equal(calls, 4);
  calls = 0;
  await assert.rejects(
    generate(settings, "notes", "", evidence, async () => {
      calls++;
      throw new Error("unauthorized");
    }),
    /unauthorized/,
  );
  assert.equal(calls, 1);
});
test("summaries select across source timeline while chat keeps prior relevance ordering", () => {
  assert.deepEqual(
    reduceEvidence(evidence, "overview", "notes").map((e) => e.id),
    ["source-0", "source-2", "source-5", "source-7", "source-9"],
  );
  assert.deepEqual(
    reduceEvidence(evidence, "specific", "chat").map((e) => e.id),
    evidence.slice(0, 5).map((e) => e.id),
  );
  assert.equal(reduceEvidence([{ text: "tiny" }]), null);
});
