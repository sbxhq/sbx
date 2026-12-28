import { Api } from "@sbx/contract";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpEffect, HttpRouter } from "effect/http";
import { HttpApiBuilder } from "effect/http-api";

import { AccountHandlers } from "../account/api/AccountHandlers.ts";
import { AgentHandlers } from "../agent/AgentHandlers.ts";
import { AgentRunnerHandlers } from "../agent/AgentRunnerHandlers.ts";
import { ControllersAuthenticationLayer } from "../agent/ControllersAuthenticationLayer.ts";
import { BillingHandlers } from "../billing/api/BillingHandlers.ts";
import { DeadLetterHandlers } from "../dead-letter/DeadLetterHandlers.ts";
import { FeedbackHandlers } from "../feedback/FeedbackHandlers.ts";
import { Auth } from "../auth/Auth.ts";
import { AuthenticationLayer } from "../auth/AuthenticationLayer.ts";
import { GitHubHandlers } from "../github/api/GitHubHandlers.ts";
import { HealthHandlers } from "../health/HealthHandlers.ts";
import { InvitationHandlers } from "../invitation/InvitationHandlers.ts";
import { OrganizationHandlers } from "../organization/OrganizationHandlers.ts";
import { ConnectionHandlers } from "../connection/ConnectionHandlers.ts";
import { ServiceHandlers } from "../service/ServiceHandlers.ts";
import { ServiceResourceHandlers } from "../service/api/ServiceResourceHandlers.ts";
import { RepositoryHandlers } from "../repository/RepositoryHandlers.ts";
import { RepositoryVariableHandlers } from "../repository/RepositoryVariableHandlers.ts";
import { ProcessHandlers } from "../process/ProcessHandlers.ts";
import { ProcessRoutes } from "../process/ProcessRoutes.ts";
import { PreviewHandlers } from "../preview/PreviewHandlers.ts";
import { SandboxHandlers } from "../sandbox/api/SandboxHandlers.ts";
import { SshRoutes } from "../ssh/SshRoutes.ts";
import { WebhookHandlers } from "../webhook/api/WebhookHandlers.ts";

const ApiRoutes = HttpApiBuilder.layer(Api, { openapiPath: "/api/openapi.json" }).pipe(
  Layer.provide([
    HealthHandlers,
    AccountHandlers,
    OrganizationHandlers,
    GitHubHandlers,
    InvitationHandlers,
    ConnectionHandlers,
    ServiceHandlers,
    ServiceResourceHandlers,
    WebhookHandlers,
    SandboxHandlers,
    ProcessHandlers,
    DeadLetterHandlers,
    RepositoryHandlers,
    RepositoryVariableHandlers,
    AgentHandlers,
    AgentRunnerHandlers,
    BillingHandlers,
    FeedbackHandlers,
  ]),
  Layer.provide([AuthenticationLayer, ControllersAuthenticationLayer]),
);

const AuthRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* Auth;
    return HttpRouter.add(
      "*",
      "/api/auth/*",
      Effect.flatMap(auth.handler, HttpEffect.fromWebHandler),
    );
  }),
).pipe(Layer.provide(Auth.layer));

export const Routes = Layer.mergeAll(
  ApiRoutes,
  AuthRoutes,
  PreviewHandlers,
  SshRoutes,
  ProcessRoutes,
);
