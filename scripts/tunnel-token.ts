/**
 * Mints a stage's tunnel token at Cloudflare and stores it in that stage's Infisical environment,
 * with the account and zone it works on: `bun scripts/tunnel-token.ts <staging|production>`.
 *
 * The token goes from Cloudflare's answer to a file only the CLI reads, never to the terminal or a
 * command's arguments. Running it again mints a new token; the deployed Worker keeps the one it
 * was deployed with, so the older ones are deleted only after the next deploy, with
 * `--revoke-previous`. It acts with `CLOUDFLARE_TOKENS_API_TOKEN` from
 * `apps/server/.env`, a token that may create tokens and read zones, and as whoever is logged in to
 * Infisical's CLI.
 */
import * as Schema from "effect/Schema";
import * as ChildProcess from "node:child_process";
import * as FileSystem from "node:fs";
import * as OperatingSystem from "node:os";
import * as Path from "node:path";

import { readEnvironmentFile, root, SERVER_ENVIRONMENT } from "./environment-file.ts";

const API = "https://api.cloudflare.com/client/v4";
const MINTING_TOKEN = "CLOUDFLARE_TOKENS_API_TOKEN";

const Stage = Schema.Literals(["staging", "production"]);

const ProjectFile = Schema.fromJsonString(
  Schema.Struct({ workspaceId: Schema.String, productionDeployProjectId: Schema.String }),
);

const Envelope = <A, I>(resultSchema: Schema.Codec<A, I>) =>
  Schema.Struct({
    success: Schema.Boolean,
    errors: Schema.Array(Schema.Struct({ message: Schema.String })),
    result: Schema.NullOr(resultSchema),
  });

const Zone = Schema.Struct({ id: Schema.String, account: Schema.Struct({ id: Schema.String }) });
const Named = Schema.Struct({ id: Schema.String, name: Schema.String });
const IssuedToken = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  issued_on: Schema.String,
});
const CreatedToken = Schema.Struct({ id: Schema.String, value: Schema.String });
const Deleted = Schema.Struct({ id: Schema.String });

const callCloudflare = async <A, I>(
  resultSchema: Schema.Codec<A, I>,
  method: string,
  path: string,
  body?: object,
) => {
  const init: RequestInit = {
    method,
    headers: { authorization: `Bearer ${mintingToken}`, "content-type": "application/json" },
  };
  if (body !== undefined) init.body = JSON.stringify(body);
  const response = await fetch(`${API}${path}`, init);
  const answer = Schema.decodeUnknownSync(Envelope(resultSchema))(await response.json());
  if (!answer.success || answer.result === null) {
    throw new Error(
      `Cloudflare refused ${method} ${path}: ${answer.errors.map(({ message }) => message).join("; ")}`,
    );
  }
  return answer.result;
};

const TOKENS_PER_PAGE = 50;

/** Every token of the minting token's user, a page at a time. */
const tokensFrom = async (page: number): Promise<ReadonlyArray<typeof IssuedToken.Type>> => {
  const tokens = await callCloudflare(
    Schema.Array(IssuedToken),
    "GET",
    `/user/tokens?per_page=${TOKENS_PER_PAGE}&page=${page}`,
  );
  if (tokens.length < TOKENS_PER_PAGE) return tokens;
  return [...tokens, ...(await tokensFrom(page + 1))];
};

const stage = Schema.decodeUnknownSync(Stage)(process.argv[2]);
const revokesPrevious = process.argv[3] === "--revoke-previous";
const mintingToken = readEnvironmentFile(SERVER_ENVIRONMENT).get(MINTING_TOKEN);
if (mintingToken === undefined || mintingToken === "") {
  throw new Error(`${SERVER_ENVIRONMENT} has no ${MINTING_TOKEN}.`);
}
const projects = Schema.decodeSync(ProjectFile)(
  FileSystem.readFileSync(root(".infisical.json"), "utf8"),
);
const infisicalTarget = {
  staging: { projectId: projects.workspaceId, environment: "staging" },
  production: { projectId: projects.productionDeployProjectId, environment: "prod" },
}[stage];

// Each stage's preview zone, as deploy/cloudflare/stages.ts names it.
const zoneName = { staging: "sbxstaging.uk", production: "onsbx.dev" }[stage];
const [zone] = await callCloudflare(Schema.Array(Zone), "GET", `/zones?name=${zoneName}`);
if (zone === undefined) throw new Error(`No zone ${zoneName} is visible to ${MINTING_TOKEN}.`);

const permissionGroups = await callCloudflare(
  Schema.Array(Named),
  "GET",
  "/user/tokens/permission_groups",
);
const permissionGroupId = (name: string) => {
  const permissionGroup = permissionGroups.find((candidate) => candidate.name === name);
  if (permissionGroup === undefined) throw new Error(`Cloudflare has no permission "${name}".`);
  return permissionGroup.id;
};

const tokenName = `sbx-${stage}-tunnels`;

// The deployed Worker keeps the token it was deployed with, so an older one is deleted only once
// the stage was deployed with the newest: `--revoke-previous` keeps the newest and deletes the rest.
if (revokesPrevious) {
  const [newest, ...previousTokens] = (await tokensFrom(1))
    .filter(({ name }) => name === tokenName)
    .toSorted((left, right) => right.issued_on.localeCompare(left.issued_on));
  if (newest === undefined) throw new Error(`There is no ${tokenName} token.`);
  await Promise.all(
    previousTokens.map(({ id }) => callCloudflare(Deleted, "DELETE", `/user/tokens/${id}`)),
  );
  console.log(`Kept the newest ${tokenName} and deleted ${previousTokens.length} older one(s).`);
  process.exit(0);
}

// Tunnels are an account's, not a zone's, so the tunnel permission can't be narrowed to the zone.
const createdToken = await callCloudflare(CreatedToken, "POST", "/user/tokens", {
  name: tokenName,
  policies: [
    {
      effect: "allow",
      resources: { [`com.cloudflare.api.account.zone.${zone.id}`]: "*" },
      permission_groups: [{ id: permissionGroupId("DNS Write") }],
    },
    {
      effect: "allow",
      resources: { [`com.cloudflare.api.account.${zone.account.id}`]: "*" },
      permission_groups: [{ id: permissionGroupId("Cloudflare Tunnel Write") }],
    },
  ],
});

const folder = FileSystem.mkdtempSync(Path.join(OperatingSystem.tmpdir(), "sbx-tunnel-token-"));
const tokenFile = Path.join(folder, "token");
try {
  FileSystem.writeFileSync(tokenFile, createdToken.value, { mode: 0o600 });
  const infisicalSet = ChildProcess.spawnSync(
    "infisical",
    [
      "secrets",
      "set",
      `--projectId=${infisicalTarget.projectId}`,
      `--env=${infisicalTarget.environment}`,
      "--silent",
      `SBX_TUNNEL_API_TOKEN=@${tokenFile}`,
      `SBX_TUNNEL_ACCOUNT_ID=${zone.account.id}`,
      `SBX_TUNNEL_ZONE_ID=${zone.id}`,
    ],
    { cwd: root("."), encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] },
  );
  if (infisicalSet.error !== undefined) {
    await callCloudflare(Deleted, "DELETE", `/user/tokens/${createdToken.id}`);
    throw new Error(
      `Infisical's CLI didn't run (is it installed?), so the token was deleted again: ${infisicalSet.error.message}`,
    );
  }
  if (infisicalSet.status !== 0) {
    await callCloudflare(Deleted, "DELETE", `/user/tokens/${createdToken.id}`);
    throw new Error(
      `Infisical didn't store the token, so it was deleted again: ${infisicalSet.stderr.trim()}`,
    );
  }
} finally {
  FileSystem.rmSync(folder, { recursive: true, force: true });
}

console.log(
  `Stored ${tokenName} in Infisical (${infisicalTarget.environment}) as SBX_TUNNEL_API_TOKEN, with ` +
    `SBX_TUNNEL_ACCOUNT_ID and SBX_TUNNEL_ZONE_ID. Deploy ${stage}, then delete the older token with ` +
    `\`bun scripts/tunnel-token.ts ${stage} --revoke-previous\`.`,
);
