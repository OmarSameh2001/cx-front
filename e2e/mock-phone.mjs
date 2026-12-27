// A stand-in for Twilio (SMS) and the WhatsApp Cloud API of Meta (T3.9.3), for
// e2e/m3-curl.sh. cx-api has both addresses written in its code
// (common/services/messaging/phone.py), so the script that sends the messages
// swaps "https://api.twilio.com" for <here>/twilio and
// "https://graph.facebook.com" for <here>/meta; the rest is the real request.
//
//   node e2e/mock-phone.mjs            (port 9419, or MOCK_PHONE_PORT)
//
//   POST /twilio/2010-04-01/Accounts/<sid>/Messages.json   as Twilio takes it:
//                           a form, signed in with the sid and the token
//   POST /meta/<version>/<number id>/messages              as Meta does: JSON
//                           with a bearer token
//                           both record {via, to, from, text} and answer an id
//                           as the real ones do. Another sign-in than the made
//                           up one below gets 401, and an empty text or number 400
//   GET  /__state           what it received and accepted so far
//   POST /__reset           forgets it
import http from "node:http";

const PORT = Number(process.env.MOCK_PHONE_PORT ?? 9419);
// nobody's: the only ones it takes, so that a real one is never sent by mistake
const TWILIO = { sid: "ACmock", token: "mock-token" };
const META = { token: "mock-token", number: "1000001" };
let received = [];

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const json = (status, value) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (url.pathname === "/health") return res.end("ok");
  if (url.pathname === "/__state") return json(200, received);
  if (url.pathname === "/__reset") { received = []; return res.end("ok"); }
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const signedIn = req.headers.authorization ?? "";
    const take = (message, answer) => {
      if (!message.to || !message.text) return json(400, { error: { message: "to and a text are required" } });
      received.push(message);
      json(200, answer(received.length));
    };
    if (req.method === "POST" && url.pathname === `/twilio/2010-04-01/Accounts/${TWILIO.sid}/Messages.json`) {
      const basic = `Basic ${Buffer.from(`${TWILIO.sid}:${TWILIO.token}`).toString("base64")}`;
      if (signedIn !== basic) return json(401, { code: 20003, message: "Authenticate" });
      const form = new URLSearchParams(raw);
      return take({ via: "twilio", to: form.get("To"), from: form.get("From"), text: form.get("Body") },
        (n) => ({ sid: `SMmock${n}`, status: "queued" }));
    }
    const meta = url.pathname.match(/^\/meta\/v\d+\.\d+\/(\d+)\/messages$/);
    if (req.method === "POST" && meta) {
      if (signedIn !== `Bearer ${META.token}` || meta[1] !== META.number) return json(401, { error: { code: 190, message: "Invalid token" } });
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      if (body.messaging_product !== "whatsapp" || body.type !== "text") return json(400, { error: { code: 100, message: "Unsupported" } });
      return take({ via: "meta", to: body.to, from: meta[1], text: body.text?.body },
        (n) => ({ messaging_product: "whatsapp", messages: [{ id: `wamid.mock${n}` }] }));
    }
    json(404, { error: { message: "not found" } });
  });
});
server.listen(PORT, "127.0.0.1", () => console.log(`mock phone on ${PORT}`));
