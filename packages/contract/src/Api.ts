import { HttpApi, OpenApi } from "effect/http-api";

import { AccountApi } from "./account/AccountApi.ts";
import { AgentApi } from "./agent/AgentApi.ts";
import { AgentRunnerApi } from "./agent/AgentRunnerApi.ts";
import { BillingApi } from "./billing/BillingApi.ts";
import { DeadLetterApi } from "./dead-letter/DeadLetterApi.ts";
import { FeedbackApi } from "./feedback/FeedbackApi.ts";
import { GitHubApi } from "./github/GitHubApi.ts";
import { HealthApi } from "./health/HealthApi.ts";
import { InvitationApi } from "./invitation/InvitationApi.ts";
import { OrganizationApi } from "./organization/OrganizationApi.ts";
import { ConnectionApi } from "./connection/ConnectionApi.ts";
import { ProcessApi } from "./process/ProcessApi.ts";
import { RepositoryApi } from "./repository/RepositoryApi.ts";
import { RepositoryVariableApi } from "./repository/RepositoryVariableApi.ts";
import { SandboxApi } from "./sandbox/SandboxApi.ts";
import { ServiceApi } from "./service/ServiceApi.ts";
import { ServiceResourceApi } from "./service/ServiceResourceApi.ts";
import { WebhookApi } from "./webhook/WebhookApi.ts";

export class Api extends HttpApi.make("sbx")
  .add(HealthApi)
  .add(AccountApi)
  .add(OrganizationApi)
  .add(GitHubApi)
  .add(InvitationApi)
  .add(ConnectionApi)
  .add(WebhookApi)
  .add(SandboxApi)
  .add(ProcessApi)
  .add(DeadLetterApi)
  .add(RepositoryApi)
  .add(RepositoryVariableApi)
  .add(ServiceApi)
  .add(ServiceResourceApi)
  .add(AgentApi)
  .add(AgentRunnerApi)
  .add(BillingApi)
  .add(FeedbackApi)
  .annotateMerge(OpenApi.annotations({ title: "sbx" })) {}
