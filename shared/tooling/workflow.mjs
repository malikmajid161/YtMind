/** Starts or installs the local Python runtime without adding models to Chrome. */
import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
try {
  process.loadEnvFile(path.join(root, ".env.local"));
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
const environment = path.join(root, "artifacts", "workflow-venv");
const executable = path.join(
  environment,
  process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
);
const run = (python, args) =>
  new Promise((resolve, reject) => {
    const child = spawn(python, args, {
      cwd: root,
      windowsHide: true,
      stdio: "inherit",
      env: { ...process.env, PYTHONUTF8: "1" },
    });
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`Workflow process exited (${code})`)),
    );
    for (const signal of ["SIGINT", "SIGTERM"])
      process.once(signal, () => child.kill(signal));
  });
if (process.argv.includes("--setup")) {
  await run(process.env.YTMIND_PYTHON || "python", [
    "-m",
    "venv",
    "--system-site-packages",
    environment,
  ]);
  await run(executable, [
    "-m",
    "pip",
    "install",
    "-r",
    "workflow/requirements.txt",
  ]);
} else {
  const python = await access(executable)
    .then(() => executable)
    .catch(() => process.env.YTMIND_PYTHON || "python");
  const mode = process.argv[2];
  const commands = {
    "--mcp": ["-m", "workflow.mcp_server"],
    "--models": ["-m", "workflow.download_models", ...process.argv.slice(3)],
    "--evaluate": ["-m", "workflow.evaluate", ...process.argv.slice(3)],
    "--test": [
      "-m",
      "unittest",
      "discover",
      "-s",
      "workflow",
      "-p",
      "test_*.py",
    ],
  };
  await run(python, commands[mode] || ["-m", "workflow.server"]);
}
