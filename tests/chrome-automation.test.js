import test from "node:test";
import assert from "node:assert/strict";
import { ChromeAutomation } from "../agents/chrome-automation.js";
function fixture() {
  let saved = {},
    created = 0,
    allow = true;
  const tabs = new Map([
    [1, { id: 1, url: "https://example.com/", title: "Example" }],
  ]);
  const chrome = {
    storage: {
      session: {
        get: async (key) => ({ [key]: structuredClone(saved[key]) }),
        set: async (v) => {
          Object.assign(saved, structuredClone(v));
        },
      },
    },
    tabs: {
      query: async () => [...tabs.values()],
      get: async (id) => {
        if (!tabs.has(id)) throw Error("Tab missing");
        return { ...tabs.get(id) };
      },
      create: async (args) => {
        const id = ++created + 10,
          tab = { id, url: args.url };
        tabs.set(id, tab);
        return tab;
      },
    },
    scripting: {
      executeScript: async (args) => [
        {
          result:
            args.func.name === "browserObservation"
              ? {
                  url: tabs.get(args.target.tabId).url,
                  title: "Example",
                  text: "Public readable source",
                  coverage: "readable DOM text",
                }
              : {
                  url: tabs.get(args.target.tabId).url,
                  position: 100,
                  target: 100,
                },
        },
      ],
    },
  };
  const manager = new ChromeAutomation(chrome, async () => {
    if (!allow) throw Error("Web access off");
  });
  return {
    manager,
    chrome,
    tabs,
    setAllow: (v) => (allow = v),
    saved: () => saved,
    created: () => created,
  };
}
async function complete(manager, id) {
  for (let i = 0; i < 100; i++) {
    const j = await manager.request({ operation: "status", jobId: id });
    if (j.status !== "running") return j;
    await new Promise((r) => setTimeout(r, 2));
  }
  throw Error("Test timeout");
}
const input = {
  operation: "create",
  action: "open",
  url: "https://example.com/",
  requestKey: "request-1234",
};
test("Chrome opens reviewed URL and verifies tab without native host", async () => {
  const f = fixture(),
    j = await f.manager.request(input);
  await f.manager.request({
    operation: "run",
    jobId: j.id,
    planHash: j.planHash,
    confirmed: true,
  });
  const result = await complete(f.manager, j.id);
  assert.equal(result.status, "succeeded");
  assert.equal(f.created(), 1);
  assert.match(result.result.verification, /URL verified/);
});
test("Chrome read captures bounded observed content", async () => {
  const { manager } = fixture();
  const j = await manager.request({ ...input, action: "read", tabId: 1 });
  await manager.request({
    operation: "run",
    jobId: j.id,
    planHash: j.planHash,
    confirmed: true,
  });
  assert.equal(
    (await complete(manager, j.id)).result.text,
    "Public readable source",
  );
  const history = await manager.request({ operation: "history" });
  assert.equal(history[0].result.text, undefined);
});
test("Chrome scroll verifies returned position", async () => {
  const { manager } = fixture();
  const j = await manager.request({
    ...input,
    action: "scroll-bottom",
    tabId: 1,
  });
  await manager.request({
    operation: "run",
    jobId: j.id,
    planHash: j.planHash,
    confirmed: true,
  });
  assert.equal((await complete(manager, j.id)).result.position, 100);
});
test("Chrome rejects stale approval and never sends external form actions", async () => {
  const { manager } = fixture();
  const j = await manager.request(input);
  await assert.rejects(
    manager.request({
      operation: "run",
      jobId: j.id,
      confirmed: true,
      planHash: "stale",
    }),
    /Review/,
  );
  await assert.rejects(
    manager.request({ ...input, action: "click-send" }),
    /Unsupported/,
  );
});
test("Chrome rejects changed tab and incognito contexts", async () => {
  const { manager, tabs } = fixture();
  const j = await manager.request({ ...input, action: "read", tabId: 1 });
  tabs.get(1).incognito = true;
  await manager.request({
    operation: "run",
    jobId: j.id,
    confirmed: true,
    planHash: j.planHash,
  });
  assert.equal((await complete(manager, j.id)).status, "needs_attention");
});
test("Chrome has idempotency conflict protection", async () => {
  const { manager } = fixture();
  const a = await manager.request(input),
    b = await manager.request(input);
  assert.equal(a.id, b.id);
  await assert.rejects(
    manager.request({ ...input, url: "https://example.org/" }),
    /conflict/,
  );
});
test("Chrome cancelled ready task never opens a tab", async () => {
  const { manager, created } = fixture();
  const j = await manager.request(input);
  await manager.request({ operation: "cancel", jobId: j.id });
  await assert.rejects(
    manager.request({
      operation: "run",
      jobId: j.id,
      confirmed: true,
      planHash: j.planHash,
    }),
    /ready/,
  );
  assert.equal(created(), 0);
});
test("Chrome privacy revocation blocks execution", async () => {
  const { manager, setAllow } = fixture();
  const j = await manager.request(input);
  setAllow(false);
  await assert.rejects(
    manager.request({
      operation: "run",
      jobId: j.id,
      confirmed: true,
      planHash: j.planHash,
    }),
    /off/,
  );
});
test("Chrome restart marks running records interrupted", async () => {
  const { manager, chrome } = fixture();
  const j = await manager.request(input);
  await manager.update(j.id, (v) => (v.status = "running"));
  const restarted = new ChromeAutomation(chrome);
  assert.equal(
    (await restarted.request({ operation: "status", jobId: j.id })).status,
    "interrupted",
  );
});
for (const url of [
  "file:///C:/private",
  "https://user:pass@example.com/",
  "https://example.com/?token=123",
  "https://example.com/login",
  "https://web.whatsapp.com/",
  "http://127.0.0.1/",
])
  test("Chrome excludes " + url, async () => {
    const { manager } = fixture();
    await assert.rejects(manager.request({ ...input, url }));
  });
