// A stand-in for the part of Odoo's JSON-RPC API that connectors use
// (T2.10.20), for e2e/e210-connectors-curl.sh. cx-api reaches it through a
// connection's address (http://localhost:9412) with CONNECTORS_ALLOW_PRIVATE_URLS=true.
//
//   node e2e/mock-odoo.mjs            (port 9412, or MOCK_ODOO_PORT)
//
// Signs in with database "e2e" and API key "e2e-odoo-key" (any login). It
// keeps res.partner, crm.lead and notes in memory:
//   GET  /__state          what it holds
//   POST /__crm/off | on   the CRM app is not installed | installed
//   POST /__down/on | off  execute_kw answers 503 (a server that is down)
import http from "node:http";

const PORT = Number(process.env.MOCK_ODOO_PORT ?? 9412);
const DB = "e2e";
const KEY = "e2e-odoo-key";
const UID = 7;

let nextId = 100;
let partners = new Map(); // id -> record
let leads = new Map();
let notes = []; // { partner_id, body, subtype_xmlid }
let crm = true;
let down = false;

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body ?? {}));
}

function rpcError(res, id, name, message) {
  send(res, 200, { jsonrpc: "2.0", id, error: { code: 0, message: "Odoo Server Error", data: { name, message } } });
}

function search(model, domain, kwargs) {
  const [[field, op, raw]] = domain;
  let wanted = String(raw);
  if (op === "=ilike") wanted = wanted.replace(/\\(.)/g, "$1");
  const found = [];
  for (const [id, r] of partners) {
    if (String(r[field] ?? "").toLowerCase() === wanted.toLowerCase()) found.push(id);
  }
  return found.slice(0, kwargs.limit ?? 10);
}

function executeKw([db, uid, key, model, method, args, kwargs], res, id) {
  if (db !== DB || uid !== UID || key !== KEY) return rpcError(res, id, "odoo.exceptions.AccessDenied", "Access Denied");
  if (down) return send(res, 503, {});
  if (model === "crm.lead" && !crm) return rpcError(res, id, "odoo.exceptions.UserError", "Object crm.lead doesn't exist");
  const done = (result) => send(res, 200, { jsonrpc: "2.0", id, result });
  if (method === "fields_get") return done({ id: { type: "integer" } });
  if (model === "res.partner" && method === "search") return done(search(model, args[0], kwargs));
  if (model === "res.partner" && method === "create") {
    const pid = ++nextId;
    partners.set(pid, { ...args[0] });
    return done(pid);
  }
  if (model === "res.partner" && method === "message_post") {
    const pid = args[0][0];
    if (!partners.has(pid)) return rpcError(res, id, "odoo.exceptions.MissingError", "Record does not exist");
    notes.push({ partner_id: pid, body: kwargs.body, subtype_xmlid: kwargs.subtype_xmlid, message_type: kwargs.message_type });
    return done([900 + notes.length]);
  }
  if (model === "crm.lead" && method === "create") {
    const lid = ++nextId;
    leads.set(lid, { ...args[0] });
    return done(lid);
  }
  return rpcError(res, id, "builtins.ValueError", `unsupported ${model}.${method}`);
}

const server = http.createServer((req, res) => {
  const path = new URL(req.url, `http://localhost:${PORT}`).pathname;
  if (path === "/health") return send(res, 200, { ok: true });
  if (path === "/__state") {
    return send(res, 200, {
      partners: [...partners].map(([id, r]) => ({ id, ...r })),
      leads: [...leads].map(([id, r]) => ({ id, ...r })),
      notes,
      crm,
      down,
    });
  }
  let m;
  if ((m = path.match(/^\/__(crm|down)\/(on|off)$/)) && req.method === "POST") {
    if (m[1] === "crm") crm = m[2] === "on";
    else down = m[2] === "on";
    return send(res, 200, { ok: true });
  }
  if (path === "/jsonrpc" && req.method === "POST") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return send(res, 400, {});
      }
      const { service, method, args } = body.params ?? {};
      if (service === "common" && method === "version") {
        return send(res, 200, { jsonrpc: "2.0", id: body.id, result: { server_version: "18.0-e2e" } });
      }
      if (service === "common" && method === "authenticate") {
        const ok = args[0] === DB && args[2] === KEY;
        return send(res, 200, { jsonrpc: "2.0", id: body.id, result: ok ? UID : false });
      }
      if (service === "object" && method === "execute_kw") return executeKw(args, res, body.id);
      return rpcError(res, body.id, "builtins.ValueError", "unsupported");
    });
    return;
  }
  send(res, 404, {});
});

server.listen(PORT, "127.0.0.1", () => console.log(`mock odoo on ${PORT}`));
