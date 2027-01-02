import { defineConfig, devices } from "@playwright/test";

// End-to-end tests. Run with `npm run e2e` (or `npm run e2e:ui` for the UI mode).
// Both servers are started automatically:
//   - frontend: a production build (`next build` + `next start`) on :3000,
//               built fresh on every run so the tests always see the current
//               code. Not `next dev`: on this machine's hard disk it compiles
//               each page for minutes and times the tests out. Stop any
//               `npm run dev` on :3000 first, or the run can't start.
//   - backend:  `python scripts.py dev` in ../cx-api on :8000 (reused if
//               already running), against the DATABASE_URL in cx-api/.env
//               (seeded with `db:seed`)
const PORT = 3000;
const BASE_URL = `http://localhost:${PORT}`;
const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000";

// The cx-api virtualenv's python; override with E2E_API_PYTHON (e.g. in CI).
const API_PYTHON =
  process.env.E2E_API_PYTHON ??
  (process.platform === "win32" ? "venv\\Scripts\\python.exe" : "venv/bin/python");

// Sign-in with Google and Microsoft goes to e2e/mock-oidc.mjs, which checks
// PKCE, client secrets and one-use codes like the real providers do.
const MOCK_OIDC_URL = "http://localhost:9400";
const SSO_MOCK_ENV = {
  SSO_ALLOW_INSECURE_URLS: "true",
  SSO_CALLBACK_BASE_URL: API_URL,
  SSO_APP_URL: BASE_URL,
  GOOGLE_CLIENT_ID: "mock-google",
  GOOGLE_CLIENT_SECRET: "mock-secret",
  GOOGLE_DISCOVERY_URL: `${MOCK_OIDC_URL}/google/.well-known/openid-configuration`,
  MICROSOFT_CLIENT_ID: "mock-microsoft",
  MICROSOFT_CLIENT_SECRET: "mock-secret",
  MICROSOFT_DISCOVERY_URL: `${MOCK_OIDC_URL}/microsoft/common/v2.0/.well-known/openid-configuration`,
  // every test signs in from this one machine, again and again; the limits
  // themselves are tested in cx-api/tests and e2e/sso-i18n-curl.sh
  LOGINS_PER_MINUTE_PER_IP: "1000",
  SSO_STARTS_PER_MINUTE_PER_IP: "1000",
  SSO_CALLBACKS_PER_MINUTE_PER_IP: "1000",
  SSO_LINKS_PER_HOUR_PER_EMPLOYEE: "1000",
};

// The specs answer public forms again and again from this one machine, two
// at a time; the limits themselves are tested in cx-api/tests.
const PUBLIC_LIMITS_ENV = {
  PUBLIC_FORM_LOADS_PER_MINUTE_PER_IP: "5000",
  PUBLIC_SUBMITS_PER_MINUTE_PER_IP: "1000",
  PUBLIC_SUBMITS_PER_HOUR_PER_RESPONDENT: "100",
  PUBLIC_DRAFT_SAVES_PER_MINUTE_PER_IP: "1000",
  // the specs share each user's saved session, and a refresh token works
  // once: the access token outlives the run instead
  ACCESS_TOKEN_EXPIRE_MINUTES: "120",
  // e2e/password-reset.spec.ts asks for reset links again and again from this
  // one machine; the limits themselves are tested in cx-api/tests
  PASSWORD_FORGOTS_PER_HOUR_PER_IP: "1000",
  PASSWORD_RESETS_PER_MINUTE_PER_IP: "1000",
  // one admin publishes, checks, imports and delegates for every spec
  WORKFLOW_CHECKS_PER_MINUTE: "1000",
  WORKFLOW_SIMULATIONS_PER_MINUTE: "1000",
  IMPORTS_PER_MINUTE: "1000",
  DELEGATIONS_PER_MINUTE: "1000",
  DELEGATIONS_PER_HOUR: "1000",
};

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "html",
  use: {
    baseURL: BASE_URL,
    trace: "on-first-retry",
    // a cold `next dev` route can take a while to compile on first visit
    navigationTimeout: 60_000,
  },
  projects: [
    // Logs in once per seeded user and saves the session to .auth/; after all
    // tests, "cleanup" removes the data they created.
    { name: "setup", testMatch: /.*\.setup\.ts/, teardown: "cleanup" },
    { name: "cleanup", testMatch: /.*\.teardown\.ts/ },
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
      dependencies: ["setup"],
    },
  ],
  webServer: [
    {
      command: `${API_PYTHON} scripts.py dev --no-reload`,
      cwd: "../cx-api",
      url: `${API_URL}/docs`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      // notification tests send email: log it instead of sending; sign-in
      // tests use the mock Google/Microsoft below (only applies when
      // Playwright starts the API; a reused one keeps its own settings)
      env: {
        EMAIL_PROVIDERS: process.env.EMAIL_PROVIDERS ?? "log",
        EMAIL_FROM: process.env.EMAIL_FROM ?? "CX <no-reply@cx.test>",
        // PNG and PDF files of dashboards, drawn by the API itself here: needs
        // cx-api's requirements-worker.txt
        DASHBOARD_FILES: "true",
        APP_URL: BASE_URL,
        ...SSO_MOCK_ENV,
        ...PUBLIC_LIMITS_ENV,
      },
    },
    {
      // stand-in Google / Microsoft sign-in for e2e/sso.spec.ts
      command: "node e2e/mock-oidc.mjs",
      url: `${MOCK_OIDC_URL}/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
    },
    {
      command: `npm run build && npm run start -- -p ${PORT}`,
      url: `${BASE_URL}/login`,
      // never reuse: a server left running would serve an old build
      reuseExistingServer: false,
      timeout: 300_000,
      stdout: "pipe",
      // localhost is the app; any other host (127.0.0.1 in
      // e2e/e210-org-extras.spec.ts) stands for an organisation's own domain
      env: { APP_HOSTS: process.env.APP_HOSTS ?? "localhost" },
    },
  ],
});
