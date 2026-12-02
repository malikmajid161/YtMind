import { browserTaskRequest, cleanupBrowserJobs } from "./browser-tasks.mjs";
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { mediaRequest } from "./media.mjs";
export function previewServer(port = 4173) {
  const root = path.resolve("dist");
  const types = {
    ".html": "text/html",
    ".css": "text/css",
    ".js": "text/javascript",
    ".png": "image/png",
    ".wasm": "application/wasm",
    ".gz": "application/gzip",
  };
  cleanupBrowserJobs().catch(() => {});
  const server = http.createServer(async (req, res) => {
    try {
      const requestUrl = new URL(req.url, "http://localhost");
      if (await browserTaskRequest(req, res, requestUrl)) return;
      if (await mediaRequest(req, res, requestUrl)) return;
      const url = new URL(req.url, "http://localhost"),
        entryPages = { "/": "/panel.html", "/favicon.ico": "/icons/icon16.png" },
        p = path.resolve(
          root,
          "." +
            decodeURIComponent(
              entryPages[url.pathname] ?? url.pathname,
            ),
        );
      if (!p.startsWith(root + path.sep)) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        types[path.extname(p)] || "application/octet-stream",
      );
      res.setHeader(
        "Content-Security-Policy",
        "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'; worker-src 'self'; connect-src 'self' https://api.groq.com",
      );
      res.end(await readFile(p));
    } catch {
      res.writeHead(404);
      res.end("Not found");
    }
  });
  return new Promise((resolve) =>
    server.listen(port, "127.0.0.1", () => resolve(server)),
  );
}
if (process.argv[1]?.endsWith("preview.mjs")) {
  await previewServer();
  console.log(
    "Design preview (sample data): http://127.0.0.1:4173/panel.html?preview",
  );
  console.log("Working local app: http://127.0.0.1:4173/panel.html?studio");
}
