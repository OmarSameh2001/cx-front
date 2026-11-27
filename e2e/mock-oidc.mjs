// A stand-in for Google and Microsoft sign-in, for the e2e tests only.
//
// It speaks just enough OpenID Connect for cx-api's real sign-in code:
// discovery documents, a sign-in page, a token endpoint that checks the
// client secret, the redirect URI, one-use codes and PKCE (S256), and ID
// tokens signed with a fresh RSA key (RS256) published as a JWKS.
//
//   node e2e/mock-oidc.mjs            listens on :9400 (MOCK_OIDC_PORT)
//
// Point cx-api at it (playwright.config.ts does this):
//   SSO_ALLOW_INSECURE_URLS=true
//   GOOGLE_CLIENT_ID=mock-google        GOOGLE_CLIENT_SECRET=mock-secret
//   GOOGLE_DISCOVERY_URL=http://localhost:9400/google/.well-known/openid-configuration
//   MICROSOFT_CLIENT_ID=mock-microsoft  MICROSOFT_CLIENT_SECRET=mock-secret
//   MICROSOFT_DISCOVERY_URL=http://localhost:9400/microsoft/common/v2.0/.well-known/openid-configuration
//
// The sign-in page lets a test choose who signs in (email, whether the
// address is verified, personal or work account, directory id) instead of
// asking for a password.
import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.MOCK_OIDC_PORT ?? 9400);
const BASE = `http://localhost:${PORT}`;
const SECRETS = { "mock-google": "mock-secret", "mock-microsoft": "mock-secret" };
const CONSUMER_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const KID = "mock-key-1";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const codes = new Map(); // code -> what the token endpoint must check, and the claims

const b64url = (data) => Buffer.from(data).toString("base64url");
const idFor = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24);

function sign(claims) {
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: KID }));
  const body = b64url(JSON.stringify(claims));
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${body}`);
  return `${header}.${body}.${signer.sign(privateKey).toString("base64url")}`;
}

function discovery(provider) {
  const issuer = provider === "google" ? `${BASE}/google` : `${BASE}/microsoft/{tenantid}/v2.0`;
  return {
    issuer,
    authorization_endpoint: `${BASE}/${provider}/authorize`,
    token_endpoint: `${BASE}/${provider}/token`,
    jwks_uri: `${BASE}/jwks`,
    response_types_supported: ["code"],
    id_token_signing_alg_values_supported: ["RS256"],
    code_challenge_methods_supported: ["S256"],
  };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function signInPage(provider, query) {
  const hidden = [...query.entries()]
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
  const extra =
    provider === "google"
      ? `<label><input type="checkbox" name="email_verified" checked> Email verified</label>
         <label>Workspace domain (hd) <input name="hd" placeholder="empty: personal Gmail"></label>`
      : `<label>Account type
           <select name="account">
             <option value="personal">Personal (Outlook.com)</option>
             <option value="work">Work, domain not verified</option>
             <option value="work_verified">Work, domain verified (xms_edov)</option>
           </select></label>
         <label>Directory id (tid) <input name="tid" value="11111111-2222-3333-4444-555555555555"></label>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Mock ${esc(provider)} sign-in</title></head>
<body><h1>Mock ${esc(provider)} sign-in</h1>
<form method="post">${hidden}
  <label>Email <input name="email" type="email" required></label>
  <label>Account id (sub) <input name="sub" placeholder="empty: derived from the email"></label>
  ${extra}
  <button type="submit" name="action" value="continue">Continue</button>
  <button type="submit" name="action" value="cancel" formnovalidate>Cancel</button>
</form></body></html>`;
}

function claimsFor(provider, form, clientId, nonce) {
  const now = Math.floor(Date.now() / 1000);
  const email = String(form.get("email") ?? "").trim();
  const common = { aud: clientId, iat: now, exp: now + 600, nonce, email };
  if (provider === "google") {
    const hd = String(form.get("hd") ?? "").trim();
    return {
      ...common,
      iss: `${BASE}/google`,
      sub: String(form.get("sub") || `g-${idFor(email)}`),
      email_verified: form.get("email_verified") === "on" || form.get("email_verified") === "true",
      ...(hd ? { hd } : {}),
    };
  }
  const account = String(form.get("account") ?? "personal");
  const tid = account === "personal" ? CONSUMER_TENANT : String(form.get("tid") ?? "").trim();
  return {
    ...common,
    iss: `${BASE}/microsoft/${tid}/v2.0`,
    tid,
    oid: String(form.get("sub") || `o-${idFor(`${tid}:${email}`)}`),
    sub: `pairwise-${idFor(email)}`,
    ...(account === "work_verified" ? { xms_edov: true } : {}),
  };
}

async function readForm(req) {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 64 * 1024) throw new Error("too large");
  }
  return new URLSearchParams(raw);
}

function send(res, status, body, headers = {}) {
  const json = typeof body !== "string";
  res.writeHead(status, { "Content-Type": json ? "application/json" : "text/html; charset=utf-8", ...headers });
  res.end(json ? JSON.stringify(body) : body);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", BASE);
    const path = url.pathname;
    if (path === "/health") return send(res, 200, { ok: true });
    if (path === "/jwks") {
      const jwk = publicKey.export({ format: "jwk" });
      return send(res, 200, { keys: [{ ...jwk, kid: KID, use: "sig", alg: "RS256" }] });
    }
    if (path === "/google/.well-known/openid-configuration") return send(res, 200, discovery("google"));
    if (/^\/microsoft\/[^/]+\/v2\.0\/\.well-known\/openid-configuration$/.test(path))
      return send(res, 200, discovery("microsoft"));

    const match = /^\/(google|microsoft)\/(authorize|token)$/.exec(path);
    if (!match) return send(res, 404, { error: "not_found" });
    const [, provider, endpoint] = match;

    if (endpoint === "authorize") {
      const query = req.method === "POST" ? await readForm(req) : url.searchParams;
      const clientId = query.get("client_id");
      const redirectUri = query.get("redirect_uri");
      if (!clientId || !SECRETS[clientId] || !redirectUri || query.get("response_type") !== "code")
        return send(res, 400, { error: "invalid_request" });
      if (query.get("code_challenge_method") !== "S256" || !query.get("code_challenge"))
        return send(res, 400, { error: "invalid_request", error_description: "PKCE S256 required" });
      if (req.method === "GET") return send(res, 200, signInPage(provider, url.searchParams));

      const back = new URL(redirectUri);
      back.searchParams.set("state", query.get("state") ?? "");
      if (query.get("action") === "cancel") {
        back.searchParams.set("error", "access_denied");
      } else {
        const code = randomBytes(24).toString("base64url");
        codes.set(code, {
          provider,
          clientId,
          redirectUri,
          challenge: query.get("code_challenge"),
          claims: claimsFor(provider, query, clientId, query.get("nonce") ?? ""),
          expires: Date.now() + 60_000,
        });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { Location: back.toString() });
      return res.end();
    }

    // token endpoint
    if (req.method !== "POST") return send(res, 405, { error: "invalid_request" });
    const form = await readForm(req);
    const entry = codes.get(form.get("code") ?? "");
    codes.delete(form.get("code") ?? ""); // one use, right or wrong
    const clientId = form.get("client_id") ?? "";
    const verifier = form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (
      !entry ||
      entry.expires < Date.now() ||
      entry.provider !== provider ||
      entry.clientId !== clientId ||
      SECRETS[clientId] !== form.get("client_secret") ||
      entry.redirectUri !== form.get("redirect_uri") ||
      form.get("grant_type") !== "authorization_code" ||
      entry.challenge !== challenge
    )
      return send(res, 400, { error: "invalid_grant" });
    return send(res, 200, { access_token: randomBytes(16).toString("hex"), token_type: "Bearer", expires_in: 3600, id_token: sign(entry.claims) });
  } catch (error) {
    return send(res, 500, { error: String(error) });
  }
});

server.listen(PORT, () => console.log(`mock OpenID provider on ${BASE}`));
