import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";

const roots = [
  "extension",
  "agents",
  "cv",
  "ui",
  "desktop",
  "shared",
  "docs",
  "tests",
];
const seen = new Map();
const duplicates = [];

async function visit(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await visit(file);
    if (!entry.isFile()) continue;
    const digest = createHash("sha256")
      .update(await readFile(file))
      .digest("hex");
    if (seen.has(digest)) duplicates.push([seen.get(digest), file]);
    else seen.set(digest, file);
  }
}
for (const root of roots) await visit(root);
for (const pair of duplicates)
  console.error(`Duplicate files: ${pair.join(" and ")}`);
if (duplicates.length) process.exitCode = 1;
else
  console.log(
    `No duplicate files across ${seen.size} source, documentation and test files.`,
  );
