// A stand-in for a Teams Workflows webhook (T3.6.7), for e2e/teams-curl.sh and
// e2e/workflow-deadlines-curl.sh. cx-api reaches it with
// CONNECTORS_ALLOW_PRIVATE_URLS=true (the test-only switch).
//
//   node e2e/mock-teams.mjs            (port 9414, or MOCK_TEAMS_PORT)
//
//   POST .../workflows/<id>/triggers/manual/paths/invoke?sig=...
//                           records {id, payload, bytes, type}, answers 202 with
//                           no body; over 28 KB it answers 413, as Teams does
//   GET  /__state           what it received and accepted so far
//   GET  /__tried           how many posts came, whatever it answered
//   POST /__reset           forgets both
//   POST /__answer/<status> answers that status from now on (202 is the usual):
//                           200, 4xx and 5xx with no body, a 3xx with a
//                           Location to /__elsewhere, which counts as a try
//                           and is recorded as "elsewhere". Or "text": 200 with
//                           words in it, "hang": never answers, "drop": hangs up
//   POST /__fail/on | off   answers 404 (a deleted flow), or 202 again
import http from "node:http";

const PORT = Number(process.env.MOCK_TEAMS_PORT ?? 9414);
const HOOK = /\/workflows\/([^/]+)\/triggers\/manual\/paths\/invoke$/;
const MAX_BYTES = 28 * 1024;
let received = [];
let tried = 0;
let answer = "202";

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const json = (value) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/health") return res.end("ok");
  if (url.pathname === "/__state") return json(received);
  if (url.pathname === "/__tried") return json(tried);
  if (url.pathname === "/__reset") { received = []; tried = 0; return res.end("ok"); }
  if (url.pathname === "/__fail/on" || url.pathname === "/__fail/off") {
    answer = url.pathname.endsWith("on") ? "404" : "202";
    return res.end("ok");
  }
  const chosen = url.pathname.match(/^\/__answer\/(\d{3}|text|hang|drop)$/);
  if (chosen) { answer = chosen[1]; return res.end("ok"); }
  if (url.pathname === "/__elsewhere") {
    tried += 1;
    received.push({ id: "elsewhere", method: req.method });
    return res.end("ok");
  }
  const hook = url.pathname.match(HOOK);
  if (req.method === "POST" && hook && url.searchParams.get("sig")) {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      tried += 1;
      const body = Buffer.concat(chunks);
      if (answer === "hang") return;
      if (answer === "drop") return req.socket.destroy();
      if (/^3/.test(answer)) {
        res.writeHead(Number(answer), { location: `http://localhost:${PORT}/__elsewhere` });
        return res.end();
      }
      if (/^[45]/.test(answer)) { res.writeHead(Number(answer)); return res.end(); }
      if (body.length > MAX_BYTES) { res.writeHead(413); return res.end(); }
      let payload = null;
      try { payload = JSON.parse(body.toString("utf8")); } catch {}
      received.push({ id: hook[1], payload, bytes: body.length, type: req.headers["content-type"] });
      if (answer === "text") return res.end("Message accepted");
      res.writeHead(Number(answer));
      res.end();
    });
    return;
  }
  res.writeHead(404);
  res.end("not found");
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock teams on ${PORT}`));
