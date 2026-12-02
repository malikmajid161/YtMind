import test from "node:test";
import assert from "node:assert/strict";
import {
  extensionAvailable,
  contextMessage,
  listenToExtension,
} from "../extension/extension-context.js";
test("reading listener safely handles absent APIs, reload races, and cleanup", () => {
  const lifetime = new AbortController();
  const listener = () => {};
  assert.equal(listenToExtension(listener, lifetime.signal, {}), false);
  assert.equal(
    listenToExtension(listener, lifetime.signal, {
      runtime: { id: "test", getManifest: () => ({}) },
    }),
    false,
  );
  const runtime = {
    id: "test",
    getManifest: () => ({}),
    onMessage: {
      addListener() {
        throw Error("Extension context invalidated");
      },
    },
  };
  assert.equal(
    listenToExtension(listener, lifetime.signal, { runtime }),
    false,
  );
  let removed = false;
  runtime.onMessage = {
    addListener(value) {
      assert.equal(value, listener);
    },
    removeListener(value) {
      assert.equal(value, listener);
      removed = true;
    },
  };
  const api = { runtime };
  assert.equal(listenToExtension(listener, lifetime.signal, api), true);
  api.runtime = undefined;
  assert.doesNotThrow(() => lifetime.abort());
  assert.equal(removed, true);
});
test("extension lifecycle detects missing and invalidated APIs without throwing", () => {
  assert.equal(extensionAvailable({}), false);
  assert.equal(
    extensionAvailable({
      runtime: {
        id: "fixture",
        getManifest() {
          throw Error("Extension context invalidated.");
        },
      },
    }),
    false,
  );
  assert.equal(
    extensionAvailable({
      runtime: { id: "fixture", getManifest: () => ({ version: "1" }) },
    }),
    true,
  );
});
test("context invalidation gives actionable recovery without hiding other errors", () => {
  assert.match(
    contextMessage("Extension context invalidated."),
    /Refresh this YouTube page/,
  );
  assert.match(
    contextMessage("Extension context invalidated."),
    /saved history is retained/,
  );
  assert.equal(contextMessage("Groq rate limit"), "Groq rate limit");
});
