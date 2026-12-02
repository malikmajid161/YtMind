let assetsPromise;
const names = [
  "pyodide.js",
  "pyodide.asm.js",
  "pyodide.asm.wasm",
  "python_stdlib.zip",
  "pyodide-lock.json",
];
async function assets() {
  if (!assetsPromise)
    assetsPromise = Promise.all(
      names.map(async (name) => {
        const r = await fetch(new URL(`runner/${name}`, location.href), {
          credentials: "omit",
        });
        if (!r.ok) throw new Error(`Missing local Python asset: ${name}`);
        return [name, await r.arrayBuffer()];
      }),
    )
      .then(Object.fromEntries)
      .catch((e) => {
        assetsPromise = null;
        throw e;
      });
  return assetsPromise;
}
export class CounterexampleRunner {
  constructor({ timeout = 1500, bootTimeout = 45000 } = {}) {
    this.timeout = timeout;
    this.bootTimeout = bootTimeout;
  }
  async boot() {
    if (this.ready) return this.ready;
    const epoch = (this.epoch = Symbol());
    this.ready = (async () => {
      const [files, response] = await Promise.all([
        assets(),
        fetch(new URL("counterexample-worker.js", location.href), {
          credentials: "omit",
        }),
      ]);
      if (!response.ok) throw new Error("Missing runner worker bundle");
      const workerSource = await response.text();
      if (this.epoch !== epoch) throw new Error("cancelled");
      this.frame = document.createElement("iframe");
      this.frame.hidden = true;
      this.frame.sandbox = "allow-scripts";
      this.frame.src = new URL(
        "counterexample-sandbox.html",
        location.href,
      ).href;
      const channel = new MessageChannel();
      this.port = channel.port1;
      return new Promise((resolve, reject) => {
        this.bootReject = reject;
        const timer = (this.bootTimer = setTimeout(() => {
          this.bootReject = null;
          reject(new Error("Python startup timed out"));
          this.stop();
        }, this.bootTimeout));
        this.port.onmessage = ({ data }) => {
          if (data.type === "connected")
            this.port.postMessage({
              type: "boot",
              assets: files,
              workerSource,
            });
          if (data.type === "ready") {
            clearTimeout(timer);
            this.bootReject = null;
            this.runtime = data.runtime;
            resolve(data);
          }
          if (data.type === "error") {
            if (this.pending) {
              const p = this.pending;
              this.pending = null;
              clearTimeout(p.timer);
              p.reject(new Error(data.error));
            } else {
              clearTimeout(timer);
              reject(new Error(data.error));
              this.stop();
            }
          }
          if (data.type === "result" && this.pending?.id === data.id) {
            const p = this.pending;
            this.pending = null;
            clearTimeout(p.timer);
            p.resolve(data.result);
          }
        };
        this.frame.onload = () =>
          this.frame?.contentWindow.postMessage({ type: "ce-connect" }, "*", [
            channel.port2,
          ]);
        document.body.append(this.frame);
      });
    })().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }
  async run(request) {
    await this.boot();
    if (this.pending) throw new Error("Runner is busy");
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending = null;
        this.stop();
        resolve({
          status: "timeout",
          error: `Execution exceeded ${this.timeout} ms; worker terminated.`,
        });
      }, this.timeout);
      this.pending = { id, resolve, reject, timer };
      this.port.postMessage({ type: "run", id, request });
    });
  }
  stop() {
    this.epoch = null;
    clearTimeout(this.bootTimer);
    this.port?.postMessage({ type: "stop" });
    this.port?.close();
    this.frame?.remove();
    this.frame = null;
    this.port = null;
    this.ready = null;
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending.reject(new Error("cancelled"));
      this.pending = null;
    }
    const reject = this.bootReject;
    this.bootReject = null;
    reject?.(new Error("cancelled"));
  }
}
