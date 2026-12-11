// A stand-in for the part of Vercel's API that custom domains use (T2.10.17),
// for e2e/e210-extras-curl.sh. cx-api reaches it through VERCEL_API_URL.
//
//   node e2e/mock-vercel.mjs            (port 9410, or MOCK_VERCEL_PORT)
//
// A domain starts unverified, asking for a TXT record. POST /__dns/<host>
// plays its owner adding the DNS records; the next check verifies it. A
// domain whose first label starts with "taken-" is on another Vercel account.
import http from "node:http";

const PORT = Number(process.env.MOCK_VERCEL_PORT ?? 9410);
const TOKEN = process.env.MOCK_VERCEL_TOKEN ?? "e2e-vercel-token";
const domains = new Map(); // hostname -> { dns: boolean }

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? {}));
}

function projectDomain(name, d) {
  return {
    name,
    verified: d.dns,
    verification: d.dns ? [] : [{ type: "TXT", domain: `_vercel.${name}`, reason: "pending_domain_verification", value: `vc-domain-verify=${name},e2e` }],
  };
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const path = url.pathname;
  if (path === "/health") return send(res, 200, { ok: true });
  let m;
  if ((m = path.match(/^\/__dns\/([^/]+)$/)) && req.method === "POST") {
    const d = domains.get(m[1]);
    if (!d) return send(res, 404, { error: { code: "not_found" } });
    d.dns = true;
    return send(res, 200, { ok: true });
  }
  if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(res, 403, { error: { code: "forbidden" } });

  if ((m = path.match(/^\/v10\/projects\/([^/]+)\/domains$/)) && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let name = "";
      try {
        name = JSON.parse(raw).name ?? "";
      } catch {
        return send(res, 400, { error: { code: "bad_request" } });
      }
      if (name.startsWith("taken-")) return send(res, 409, { error: { code: "domain_taken" } });
      if (domains.has(name)) return send(res, 409, { error: { code: "domain_already_in_use_by_project" } });
      domains.set(name, { dns: false });
      send(res, 200, projectDomain(name, domains.get(name)));
    });
    return;
  }
  if ((m = path.match(/^\/v9\/projects\/[^/]+\/domains\/([^/]+)\/verify$/)) && req.method === "POST") {
    const d = domains.get(m[1]);
    if (!d) return send(res, 404, { error: { code: "not_found" } });
    return d.dns ? send(res, 200, projectDomain(m[1], d)) : send(res, 400, { error: { code: "missing_txt_record" } });
  }
  if ((m = path.match(/^\/v9\/projects\/[^/]+\/domains\/([^/]+)$/))) {
    const d = domains.get(m[1]);
    if (req.method === "DELETE") {
      domains.delete(m[1]);
      return send(res, d ? 200 : 404, {});
    }
    if (req.method === "GET") return d ? send(res, 200, projectDomain(m[1], d)) : send(res, 404, { error: { code: "not_found" } });
  }
  if ((m = path.match(/^\/v6\/domains\/([^/]+)\/config$/)) && req.method === "GET") {
    const d = domains.get(m[1]);
    return send(res, 200, { misconfigured: !d?.dns });
  }
  send(res, 404, { error: { code: "not_found" } });
});

server.listen(PORT, () => console.log(`mock vercel on :${PORT}`));
