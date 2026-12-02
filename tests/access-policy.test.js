import "fake-indexeddb/auto";
import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCESS_PRESETS,
  accessPolicy,
  assertAccess,
  validateAccessPolicy,
} from "../shared/access-policy.js";
import { Store } from "../shared/db.js";
import { createService } from "../shared/service.js";
import { complete } from "../agents/groq.js";
import { transcribeAudio } from "../shared/audio.js";
import { scrubSensitiveText } from "../shared/privacy-text.js";
test("module presets allow exactly their selected scopes; forged policies fail closed", () => {
  for (const [preset, p] of Object.entries(ACCESS_PRESETS)) {
    const policy = { ...p, cloud: false };
    for (const [scope, type] of Object.entries({
      youtube: "SESSION",
      web: "PAGE_CAPTURE",
      desktop: "DESKTOP",
    })) {
      if (p[scope]) assert.doesNotThrow(() => assertAccess(policy, { type }));
      else assert.throws(() => assertAccess(policy, { type }), /access is off/);
    }
    assert.throws(
      () => assertAccess(policy, { type: "CE_PROPOSE" }),
      /Cloud AI is off/,
    );
  }
  assert.throws(() => validateAccessPolicy({ youtube: true }));
  assert.equal(accessPolicy({ web: true }).desktop, false);
});
test("privacy enforcement blocks writes at service boundary and preserves existing history", async () => {
  let settings = {
    privacy: { youtube: true, web: true, desktop: false, cloud: false },
  };
  const store = new Store("privacy-" + crypto.randomUUID());
  const service = createService({
    store,
    readSettings: async () => settings,
    writeSettings: async (v) => {
      settings = v;
    },
  });
  const page = {
    type: "PAGE_CAPTURE",
    url: "https://example.test/article",
    title: "Example",
    text: "A readable article. ".repeat(8),
    visitToken: "one",
  };
  await service.dispatch(page);
  await service.dispatch({
    type: "SESSION",
    videoId: "Uinx1py7Jsg",
    title: "Test",
  });
  await service.dispatch({
    type: "PRIVACY_SET",
    value: { youtube: false, web: false, desktop: false, cloud: false },
  });
  assert.equal(
    (await service.dispatch({ type: "READING_STATUS" })).enabled,
    false,
  );
  await assert.rejects(
    service.dispatch({ ...page, url: "https://example.test/blocked" }),
    /access is off/,
  );
  await assert.rejects(
    service.dispatch({ type: "FRAME", videoId: "Uinx1py7Jsg" }),
    /access is off/,
  );
  const state = await service.dispatch({ type: "STATE" });
  assert.equal(state.pages.length, 1);
  assert.equal(state.sessions.length, 1);
  await service.dispatch({
    type: "PRIVACY_SET",
    value: { youtube: true, web: false, desktop: false, cloud: false },
  });
  await service.dispatch({
    type: "SESSION",
    videoId: "abcdefghijk",
    title: "Allowed",
  });
  assert.equal((await store.read("sessions")).length, 2);
});
test("cloud-off blocks chat and audio before any fetch", async () => {
  let calls = 0;
  const fetcher = async () => {
    calls++;
    throw new Error("Must not call");
  };
  const privacy = { youtube: true, web: true, desktop: false, cloud: false };
  await assert.rejects(
    complete({ apiKey: "test", privacy }, "system", "content", { fetcher }),
    /Cloud AI is off/,
  );
  await assert.rejects(
    transcribeAudio(new Blob(["audio"]), "test", { privacy, fetcher }),
    /Cloud AI is off/,
  );
  assert.equal(calls, 0);
});
test("selected AI-operation redaction removes seeded credential, OTP and ID patterns",()=>{
  const privateText=['gsk_'+"A".repeat(40),'Bearer '+"B".repeat(30),"password='not-a-real-secret'","12345-1234567-1","OTP: 123456"].join("\n");
  const result=scrubSensitiveText(privateText);assert.equal(result.redactions,5);assert.ok(!result.text.includes("not-a-real-secret"));assert.ok(!result.text.includes("123456"));assert.equal(scrubSensitiveText("def solve(xs): return sorted(xs)").redactions,0);
});
