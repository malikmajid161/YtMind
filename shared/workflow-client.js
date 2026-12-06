/** Authenticated loopback workflow transport. Replays durable events after reconnect.
 * Credentials live in memory. Closing the view disconnects streaming only.
 */
export class WorkflowClient {
  constructor() {
    this.base = "http://127.0.0.1:7432";
    this.token = null;
  }
  async request(
    path,
    { method = "GET", body, rawBody, signal, headers = {}, retrySession = true, acceptProviderError = false } = {},
  ) {
    if (!this.token && path !== "/session") await this.connect(signal);
    const response = await fetch(this.base + path, {
      method,
      signal,
      credentials: "omit",
      headers: {
        "X-YTMind-Extension": chrome.runtime.id,
        ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}),
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: rawBody ?? (body ? JSON.stringify(body) : undefined),
    });
    if (!response.ok) {
      if (acceptProviderError && response.headers.get("X-YTMind-Provider-Response"))
        return response;
      if (response.status === 401) {
        this.token = null;
        if (path !== "/session" && retrySession) {
          await this.connect(signal);
          return this.request(path, {
            method,
            body,
            rawBody,
            acceptProviderError,
            signal,
            headers,
            retrySession: false,
          });
        }
      }
      if (acceptProviderError) return response;
      const error = await response.json().catch(() => ({}));
      const failure = new Error(
        error.detail ||
          error.error ||
          `Workflow service returned ${response.status}`,
      );
      failure.status = response.status;
      throw failure;
    }
    return response;
  }
  async connect(signal) {
    const response = await this.request("/session", { method: "POST", signal });
    this.token = (await response.json()).token;
    const health = await (
      await this.request("/health", { signal, retrySession: false })
    ).json();
    if (health.protocolVersion !== 3) {
      this.token = null;
      const error = new Error(
        "The local workflow service needs a restart to load the updated backend.",
      );
      error.status = 426;
      throw error;
    }
  }
  async json(path, options) {
    return (await this.request(path, options)).json();
  }
  async stream(runId, after, onEvent, signal, onConnectionChange = () => {}) {
    let cursor = after;
    let failures = 0;
    while (!signal.aborted) {
      try {
        const response = await this.request(
          `/runs/${runId}/events?after=${cursor}`,
          { signal },
        );
        failures = 0;
        onConnectionChange("connected");
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer = (buffer + decoder.decode(value, { stream: true })).replace(
              /\r\n/g,
              "\n",
            );
            if (buffer.length > 1_000_000)
              throw new Error("Workflow event exceeded the client budget");
            let split;
            while ((split = buffer.indexOf("\n\n")) !== -1) {
              const block = buffer.slice(0, split);
              buffer = buffer.slice(split + 2);
              const data = block
                .split("\n")
                .filter((line) => line.startsWith("data: "))
                .map((line) => line.slice(6))
                .join("\n");
              if (!data) continue;
              const event = JSON.parse(data);
              if (event.sequence <= cursor) continue;
              await onEvent(event);
              cursor = event.sequence;
            }
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
        const record = await this.json(`/runs/${runId}`, { signal });
        if (!["running", "queued"].includes(record.status)) return record;
      } catch (error) {
        if (signal.aborted) throw error;
        if ([400, 403, 404, 413, 422, 426].includes(error.status)) throw error;
        // Re-establish an expired service session after a process restart.
        this.token = null;
        failures++;
        onConnectionChange("reconnecting");
      }
      if (signal.aborted) return;
      await new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener("abort", finish);
          resolve();
        };
        const timer = setTimeout(
          finish,
          Math.min(15000, 1500 * 2 ** Math.min(failures, 4)),
        );
        signal.addEventListener("abort", finish, { once: true });
      });
    }
  }
}
