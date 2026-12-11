// A stand-in for a Slack incoming webhook (E2.10), for e2e/e210-slack-curl.sh.
// cx-api reaches it with CONNECTORS_ALLOW_PRIVATE_URLS=true (the test-only switch).
//
//   node e2e/mock-slack.mjs            (port 9413, or MOCK_SLACK_PORT)
//
//   POST /services/...      records {path, text}, answers "ok" (like Slack)
//   GET  /__state           what it received so far
//   POST /__fail/on | off   answers 404 "no_service" (a deleted webhook)
import http from "node:http";

const PORT = Number(process.env.MOCK_SLACK_PORT ?? 9413);
let received = [];
let failing = false;

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (url.pathname === "/health") return res.end("ok");
  if (url.pathname === "/__state") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify(received));
  }
  if (url.pathname === "/__reset") { received = []; return res.end("ok"); }
  if (url.pathname === "/__fail/on" || url.pathname === "/__fail/off") {
    failing = url.pathname.endsWith("on");
    return res.end("ok");
  }
  if (req.method === "POST" && url.pathname.startsWith("/services/")) {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (failing) { res.writeHead(404); return res.end("no_service"); }
      let text = "";
      try { text = JSON.parse(raw).text ?? ""; } catch {}
      received.push({ path: url.pathname, text });
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("ok");
    });
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock slack on ${PORT}`));
