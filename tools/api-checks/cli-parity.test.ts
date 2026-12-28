import * as Url from "node:url";

import { Api } from "@sbx/contract";
import { describe, expect, it } from "vite-plus/test";

import { endpointNames, endpointsCalledIn } from "./cli-parity.ts";

/**
 * Every action the web app offers also works through the sbx CLI (AGENTS.md), but one-off
 * admin steps. The CLI kept catching up after the fact: 8ae28c7f (#228), 388cdc0e (#231),
 * c9d0ce31 and 09b41c92 (#236) each added commands for screens that already existed.
 */
const path = (relative: string) => Url.fileURLToPath(new URL(`../../${relative}`, import.meta.url));

const CONNECTING_A_PROVIDER = "connecting a provider stays in the web app (AGENTS.md)";
const DELETING_AN_ACCOUNT =
  "deleting an account is a one-off step confirmed from the link sbx emails, which opens the web app";
const LEAVING_A_TEAM =
  "leaving or deleting a team is a one-off step, in Settings → General, as deleting an account is";

/** Endpoints only the web app calls, each with why the CLI never will. */
const WEB_ONLY = new Map([
  ["account.deletionCheck", DELETING_AN_ACCOUNT],
  ["account.deleteAccount", DELETING_AN_ACCOUNT],
  ["connection.providers", CONNECTING_A_PROVIDER],
  ["connection.add", CONNECTING_A_PROVIDER],
  ["connection.remove", CONNECTING_A_PROVIDER],
  ["connection.replaceKey", CONNECTING_A_PROVIDER],
  ["connection.testKey", CONNECTING_A_PROVIDER],
  ["connection.detectSettings", CONNECTING_A_PROVIDER],
  ["connection.settingChoices", CONNECTING_A_PROVIDER],
  [
    "invitation.preview",
    "inviting people stays in the web app (AGENTS.md); the invitation email's link opens it",
  ],
  [
    "organization.changeSlug",
    "changing an organization's slug is a one-off step, in Settings → General",
  ],
  [
    "organization.removeMember",
    "inviting people and changing their roles stays in the web app, and so does removing them (AGENTS.md)",
  ],
  ["organization.leaveTeam", LEAVING_A_TEAM],
  ["organization.deleteTeam", LEAVING_A_TEAM],
  [
    "organization.transferOwnership",
    "handing a team over is a one-off step, in Settings → General, as changing roles is",
  ],
  ["process.list", "sbx logs lists a sandbox's processes over SSH, from process-compose"],
  ["repository.get", "the CLI finds a repository by name in repository.list"],
  ["repository.listBranches", "sbx sandbox create takes --branch as typed, new branches too"],
]);

/** Endpoints the web app calls that the CLI hasn't caught up with yet. Don't add to this list. */
const NOT_YET_IN_CLI = new Set([
  "agent.agentLink",
  "billing.getBilling",
  "billing.openBillingPortal",
  "billing.startCheckout",
  "billing.startTeamCheckout",
  "connection.baseImageLog",
  "connection.setDefaultConnection",
  "github.getGitHubApp",
  "service.addAccount",
  "service.detectSettings",
  "service.removeAccount",
  "service.replaceAccountKey",
  "service.settingChoices",
  "service.testKey",
  "webhook.addWebhook",
  "webhook.getWebhookEndpoint",
  "webhook.listWebhooks",
  "webhook.removeWebhook",
  "webhook.replaceSigningSecret",
]);

const web = endpointsCalledIn(path("apps/web/src"));
const cli = endpointsCalledIn(path("apps/cli/src"));
const webOnly = [...web].filter((endpoint) => !cli.has(endpoint));

describe("the CLI does what the web app does", () => {
  it("every endpoint the web app calls is called by the CLI, but the listed ones", () => {
    expect(
      webOnly.filter((endpoint) => !WEB_ONLY.has(endpoint) && !NOT_YET_IN_CLI.has(endpoint)),
    ).toEqual([]);
  });

  it("every listed endpoint is still called by the web app and not by the CLI", () => {
    expect(
      [...WEB_ONLY.keys(), ...NOT_YET_IN_CLI].filter((endpoint) => !webOnly.includes(endpoint)),
    ).toEqual([]);
  });

  it("reads every call of the API", () => {
    const names = endpointNames(Api);
    expect([...web, ...cli].filter((endpoint) => !names.has(endpoint))).toEqual([]);
    expect(web.size).toBeGreaterThan(50);
    expect(cli.size).toBeGreaterThan(30);
  });
});
