import test from "node:test";
import assert from "node:assert/strict";
import { agentRequest, validateAgentTask } from "../agents/browser-agent.js";

test("explicit answer reading inspects only the selected provider tab and never sends", async () => {
  let url = "https://claude.ai/chat/example";
  const api = {
    tabs: { get: async () => ({ id: 42, url }) },
    scripting: {
      executeScript: async ({ args: [payload], target }) => {
        assert.equal(target.tabId, 42);
        assert.equal(payload.phase, "read");
        assert.equal(payload.latest, true);
        assert.equal(payload.prompt, undefined);
        return [
          { result: { text: "Explanation from Claude", streaming: false } },
        ];
      },
    },
  };
  assert.equal(
    (await agentRequest({ operation: "read-current", tabId: 42 }, api)).text,
    "Explanation from Claude",
  );
  url = "https://example.com";
  await assert.rejects(
    agentRequest({ operation: "read-current", tabId: 42 }, api),
    /Open a Claude or ChatGPT/,
  );
});
test("browser agent rejects unsupported providers and oversized or mismatched uploads", () => {
  assert.throws(() =>
    validateAgentTask({ provider: "other", prompt: "hello" }),
  );
  assert.throws(() =>
    validateAgentTask({
      provider: "claude",
      prompt: "hello",
      file: { name: "a.txt", size: 4, data: "YQ==" },
    }),
  );
  const task = validateAgentTask({
    provider: "claude",
    prompt: "hello",
    file: { name: "a.txt", size: 1, data: "YQ==" },
  });
  assert.equal(task.file.name, "a.txt");
});
test("provider tasks open a new tab and never resubmit after sending", async () => {
  const phases = [];
  let origin = "https://chatgpt.com/c/task";
  const api = {
    tabs: {
      create: async (x) => {
        assert.equal(x.url, "https://chatgpt.com/");
        return { id: 19 };
      },
      get: async () => ({ url: origin, status: "complete" }),
    },
    scripting: {
      executeScript: async (x) => {
        const p = x.args[0];
        phases.push(p.phase);
        return [
          {
            result:
              p.phase === "send"
                ? { status: "sent", baseline: 0, message: "sent" }
                : { status: "waiting", text: "Result", streaming: false },
          },
        ];
      },
    },
  };
  const job = await agentRequest(
    { operation: "create", provider: "chatgpt", prompt: "Draft my assignment" },
    api,
  );
  assert.equal(job.tabId, 19);
  assert.equal(job.prompt, undefined);
  for (let i = 0; i < 5; i++)
    await agentRequest({ operation: "status", jobId: job.id }, api);
  assert.deepEqual(phases, ["send", "read", "read", "read", "read"]);
  assert.equal(
    (await agentRequest({ operation: "status", jobId: job.id }, api)).status,
    "complete",
  );
  const second = await agentRequest(
    { operation: "create", provider: "chatgpt", prompt: "Task" },
    api,
  );
  origin = "https://example.com/";
  assert.equal(
    (await agentRequest({ operation: "status", jobId: second.id }, api)).status,
    "attention",
  );
  assert.equal(phases.length, 5);
});
test("an unavailable Send control pauses instead of retrying an ambiguous submission", async () => {
  let calls = 0;
  const api = {
    tabs: {
      create: async () => ({ id: 1 }),
      get: async () => ({ url: "https://claude.ai/new" }),
    },
    scripting: {
      executeScript: async () => {
        calls++;
        return [{ result: { status: "prepared", message: "Send manually" } }];
      },
    },
  };
  const job = await agentRequest(
    { operation: "create", provider: "claude", prompt: "Task" },
    api,
  );
  await agentRequest({ operation: "status", jobId: job.id }, api);
  await agentRequest({ operation: "status", jobId: job.id }, api);
  assert.equal(calls, 1);
  await agentRequest({ operation: "cancel", jobId: job.id }, api);
  assert.equal(
    (await agentRequest({ operation: "status", jobId: job.id }, api)).status,
    "cancelled",
  );
});

test("a loading Send button can be retried until clicked, then only response reads run", async () => {
  const phases = [];
  const api = {
    tabs: {
      create: async () => ({ id: 30 }),
      get: async () => ({ url: "https://claude.ai/new", status: "complete" }),
    },
    scripting: {
      executeScript: async ({ args: [payload] }) => {
        phases.push(payload.phase);
        return [
          {
            result:
              phases.length === 1
                ? { status: "preparing", message: "Loading Send" }
                : payload.phase === "send"
                  ? { status: "sent", baseline: 0, message: "Sent" }
                  : { status: "waiting", text: "Done", streaming: false },
          },
        ];
      },
    },
  };
  const job = await agentRequest(
    { operation: "create", provider: "claude", prompt: "Test delayed button" },
    api,
  );
  assert.equal(
    (await agentRequest({ operation: "status", jobId: job.id }, api)).status,
    "preparing",
  );
  await agentRequest({ operation: "status", jobId: job.id }, api);
  await agentRequest({ operation: "status", jobId: job.id }, api);
  assert.deepEqual(phases, ["send", "send", "read"]);
  await agentRequest({ operation: "cancel", jobId: job.id }, api);
});
