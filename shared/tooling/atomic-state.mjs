import { writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
// Never remove the previous state to work around a Windows file lock.
// Bounded retry preserves atomic replacement and surfaces permanent failures.
export async function atomicStateWrite(
  filename,
  value,
  {
    renameFile = rename,
    wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {},
) {
  const temporary = path.join(
    path.dirname(filename),
    `state-${randomUUID()}.tmp`,
  );
  try {
    await writeFile(temporary, JSON.stringify(value), {
      mode: 0o600,
      flag: "wx",
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await renameFile(temporary, filename);
        break;
      } catch (error) {
        if (!["EPERM", "EACCES", "EBUSY"].includes(error.code) || attempt >= 6)
          throw error;
        await wait(10 * 2 ** attempt);
      }
    }
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}
