let worker, port;
window.addEventListener("message", (event) => {
  if (
    event.source !== parent ||
    event.data?.type !== "ce-connect" ||
    port ||
    !event.ports[0]
  )
    return;
  port = event.ports[0];
  port.onmessage = ({ data }) => {
    if (data.type === "boot") {
      worker?.terminate();
      const url = URL.createObjectURL(
        new Blob([data.workerSource], { type: "text/javascript" }),
      );
      worker = new Worker(url);
      worker.onmessage = (e) => port.postMessage(e.data);
      worker.onerror = (e) =>
        port.postMessage({
          type: "error",
          error: e.message || "Worker failed",
        });
      worker.postMessage({ type: "boot", assets: data.assets });
    } else if (data.type === "stop") {
      worker?.terminate();
      worker = null;
    } else if (data.type === "run") worker?.postMessage(data);
  };
  port.postMessage({ type: "connected" });
});
