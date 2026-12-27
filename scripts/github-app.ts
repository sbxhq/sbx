/**
 * `bun run github:app [--organization <login>] [--name <name>] [--public] [--replace]
 * [--url <origin> --environment-file <path>]`: registers sbx's GitHub App with GitHub's manifest flow
 * and writes it into apps/server/.env, or for a deployment, an App for its origin into its own file
 * (`--url https://staging.getsbx.com --environment-file deploy/cloudflare/.env`). A local page
 * posts the manifest to GitHub, the person confirms there, and GitHub sends a code back here that
 * sbx trades for the App's id, client id and secret, webhook secret and private key.
 */
import * as Schema from "effect/Schema";
import * as ChildProcess from "node:child_process";
import * as Crypto from "node:crypto";
import * as Http from "node:http";
import * as Util from "node:util";

import {
  readEnvironmentFile,
  SERVER_ENVIRONMENT,
  setEnvironmentValues,
} from "./environment-file.ts";

const { values: flags } = Util.parseArgs({
  options: {
    organization: { type: "string" },
    name: { type: "string" },
    public: { type: "boolean", default: false },
    replace: { type: "boolean", default: false },
    url: { type: "string" },
    "environment-file": { type: "string", default: SERVER_ENVIRONMENT },
  },
});

const environmentFile = flags["environment-file"];
const environment = readEnvironmentFile(environmentFile);
const existingSlug = environment.get("SBX_GITHUB_APP_SLUG");
if (existingSlug !== undefined && !flags.replace) {
  console.log(
    `kept the GitHub App ${existingSlug} in ${environmentFile}; pass --replace to register another`,
  );
  process.exit(0);
}

const withoutTrailingSlash = (url: string) => url.replace(/\/+$/u, "");
const authUrl = withoutTrailingSlash(
  flags.url ?? environment.get("BETTER_AUTH_URL") ?? "http://127.0.0.1:5173",
);
const apiUrl = withoutTrailingSlash(environment.get("SBX_API_URL") ?? authUrl);
/** GitHub delivers webhooks only to a public address, which a laptop's sbx has through a tunnel. */
const webhooksReachable = apiUrl.startsWith("https://");

const RegisteredApp = Schema.Struct({
  id: Schema.Int,
  slug: Schema.String,
  html_url: Schema.String,
  client_id: Schema.String,
  client_secret: Schema.String,
  webhook_secret: Schema.NullOr(Schema.String),
  pem: Schema.String,
});

const escapeHtml = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const registrationUrl = (state: string) => {
  if (flags.organization === undefined)
    return `https://github.com/settings/apps/new?state=${state}`;
  return `https://github.com/organizations/${encodeURIComponent(flags.organization)}/settings/apps/new?state=${state}`;
};

/** GitHub refuses a manifest whose webhook URL it can't reach, even an inactive one. */
const webhookOf = () => {
  if (!webhooksReachable) return { default_events: [] };
  return {
    hook_attributes: { url: `${apiUrl}/api/github/events`, active: true },
    default_events: ["push", "pull_request", "repository"],
  };
};

/** What docs/design.md, "GitHub", asks of the App. */
const manifestFor = (redirectUrl: string) => ({
  name: flags.name ?? `sbx-${Crypto.randomBytes(3).toString("hex")}`,
  url: authUrl,
  public: flags.public,
  redirect_url: redirectUrl,
  callback_urls: [`${authUrl}/api/auth/callback/github`],
  setup_url: `${authUrl}/repositories`,
  setup_on_update: true,
  ...webhookOf(),
  default_permissions: {
    contents: "write",
    deployments: "write",
    issues: "write",
    pull_requests: "write",
    metadata: "read",
    actions: "read",
    checks: "read",
    statuses: "read",
    // Only a sandbox's token, its creator's narrowed to its repository, uses it.
    workflows: "write",
    members: "read",
    // As GitHub's App settings name it; a manifest with `email_addresses` (the token API's name) is refused.
    emails: "read",
  },
});

const page = (body: string) =>
  `<!doctype html><meta charset="utf-8"><title>sbx's GitHub App</title>` +
  `<body style="font-family: system-ui; max-width: 36rem; margin: 4rem auto; line-height: 1.5">${body}</body>`;

const state = Crypto.randomBytes(16).toString("hex");

const openerCommand = () => {
  if (process.platform === "darwin") return "open";
  return "xdg-open";
};

const register = async (code: string) => {
  const response = await fetch(
    `https://api.github.com/app-manifests/${encodeURIComponent(code)}/conversions`,
    {
      method: "POST",
      headers: { accept: "application/vnd.github+json", "user-agent": "sbx" },
    },
  );
  if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${await response.text()}`);
  const registeredApp = Schema.decodeUnknownSync(RegisteredApp)(await response.json());
  setEnvironmentValues(environmentFile, {
    SBX_GITHUB_APP_ID: String(registeredApp.id),
    SBX_GITHUB_APP_SLUG: registeredApp.slug,
    SBX_GITHUB_CLIENT_ID: registeredApp.client_id,
    SBX_GITHUB_CLIENT_SECRET: registeredApp.client_secret,
    // Base64, so the PEM's lines fit on one line of the file.
    SBX_GITHUB_PRIVATE_KEY: Buffer.from(registeredApp.pem).toString("base64"),
    SBX_GITHUB_WEBHOOK_SECRET: registeredApp.webhook_secret ?? "",
  });
  return registeredApp;
};

const server = Http.createServer((request, response) => {
  const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
  const address = server.address();
  if (address === null || typeof address === "string") return;
  const redirectUrl = `http://127.0.0.1:${address.port}/created`;

  if (requestUrl.pathname === "/") {
    const manifest = escapeHtml(JSON.stringify(manifestFor(redirectUrl)));
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      page(
        `<h1>Register sbx's GitHub App</h1>` +
          `<p>GitHub shows the App before creating it, on ${escapeHtml(flags.organization ?? "your account")}. ` +
          `Its webhook URL, callback URL and setup URL point at ${escapeHtml(authUrl)}.</p>` +
          `<form method="post" action="${escapeHtml(registrationUrl(state))}">` +
          `<input type="hidden" name="manifest" value="${manifest}">` +
          `<button type="submit">Continue on GitHub</button></form>`,
      ),
    );
    return;
  }

  if (requestUrl.pathname !== "/created") {
    response.writeHead(404).end();
    return;
  }
  const code = requestUrl.searchParams.get("code");
  if (requestUrl.searchParams.get("state") !== state || code === null) {
    response.writeHead(400, { "content-type": "text/html; charset=utf-8" });
    response.end(page("<p>This answer isn't from the registration this script started.</p>"));
    return;
  }
  register(code).then(
    (registeredApp) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(
        page(
          `<h1>sbx's GitHub App is ready</h1><p>${escapeHtml(registeredApp.slug)} is in ` +
            `${environmentFile}. Restart <code>bun run dev</code> (or deploy) and close this tab.</p>`,
        ),
      );
      console.log(`wrote the GitHub App ${registeredApp.slug} to ${environmentFile}`);
      console.log(`its settings on GitHub: ${registeredApp.html_url}`);
      if (!webhooksReachable) {
        console.log(
          "its webhook is off: GitHub needs a public https SBX_API_URL (a tunnel) to deliver events",
        );
      }
      server.close();
    },
    (error: Error) => {
      response.writeHead(502, { "content-type": "text/html; charset=utf-8" });
      response.end(page(`<p>Registering failed: ${escapeHtml(error.message)}</p>`));
      console.error(`Registering the GitHub App failed: ${error.message}`);
      process.exitCode = 1;
      server.close();
    },
  );
});

server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (address === null || typeof address === "string") return;
  const startUrl = `http://127.0.0.1:${address.port}/`;
  console.log(`Open ${startUrl} to register sbx's GitHub App on GitHub.`);
  ChildProcess.spawn(openerCommand(), [startUrl], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
});
