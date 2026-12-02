import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  writeFile,
  readdir,
  rename,
  rm,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { atomicStateWrite } from "../shared/tooling/atomic-state.mjs";
test("state replacement retries transient Windows locks without deleting previous state", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ytmind-state-")),
    file = path.join(dir, "state.json");
  try {
    await writeFile(file, '{"old":true}');
    let attempts = 0;
    const waits = [];
    await atomicStateWrite(
      file,
      { new: true },
      {
        renameFile: async (a, b) => {
          attempts++;
          if (attempts < 3) {
            assert.equal(await readFile(file, "utf8"), '{"old":true}');
            throw Object.assign(new Error("locked"), { code: "EPERM" });
          }
          await rename(a, b);
        },
        wait: async (ms) => waits.push(ms),
      },
    );
    assert.equal(attempts, 3);
    assert.deepEqual(waits, [10, 20]);
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")), { new: true });
    assert.deepEqual(await readdir(dir), ["state.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("permanent replacement failure preserves old state and cleans its own temporary file", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ytmind-state-")),
    file = path.join(dir, "state.json");
  try {
    await writeFile(file, "old");
    let attempts = 0;
    await assert.rejects(
      atomicStateWrite(
        file,
        { new: true },
        {
          renameFile: async () => {
            attempts++;
            throw Object.assign(new Error("locked"), { code: "EPERM" });
          },
          wait: async () => {},
        },
      ),
      /locked/,
    );
    assert.equal(attempts, 7);
    assert.equal(await readFile(file, "utf8"), "old");
    assert.deepEqual(await readdir(dir), ["state.json"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
