import { pythonHarness } from "./counterexample-python.js";
let python;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === "boot") {
      const urls = new Map(
        Object.entries(data.assets).map(([name, bytes]) => [
          name,
          URL.createObjectURL(
            new Blob([bytes], {
              type: name.endsWith(".js")
                ? "text/javascript"
                : name.endsWith(".wasm")
                  ? "application/wasm"
                  : "application/octet-stream",
            }),
          ),
        ]),
      );
      const originalFetch = self.fetch.bind(self),
        originalImport = self.importScripts.bind(self);
      const asset = (url) => {
        const name = String(url).split("/").at(-1);
        if (!urls.has(name)) throw new Error("Runner network access denied");
        return urls.get(name);
      };
      self.fetch = (url, options) =>
        originalFetch(asset(url instanceof Request ? url.url : url), {
          ...options,
          credentials: "omit",
        });
      self.importScripts = (...urls) => originalImport(...urls.map(asset));
      self.importScripts("pyodide.js");
      python = await self.loadPyodide({
        indexURL: "https://runner.invalid/",
        fullStdLib: false,
        stdout: () => {},
        stderr: () => {},
      });
      python.runPython(pythonHarness);
      // The loader no longer needs network after initialization.
      self.fetch = () =>
        Promise.reject(new Error("Runner network access denied"));
      self.importScripts = () => {
        throw new Error("Dynamic scripts denied");
      };
      self.postMessage({
        type: "ready",
        runtime: python.version,
        capabilities: {
          extension: typeof globalThis.chrome?.runtime !== "undefined",
        },
      });
    } else if (data.type === "run" && python) {
      python.globals.set("request_json", JSON.stringify(data.request));
      const result = JSON.parse(python.runPython("run_case(request_json)"));
      python.globals.delete("request_json");
      self.postMessage({ type: "result", id: data.id, result });
    }
  } catch (error) {
    self.postMessage({
      type: "error",
      id: data.id,
      error: String(error.message).slice(0, 1000),
    });
  }
};
