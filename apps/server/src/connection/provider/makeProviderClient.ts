import { type ProviderId, Providers, type WebhookSetup } from "@sbx/contract";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";

import { BOAT_WEBHOOK_SETUP, BoatClient } from "./boat/BoatClient.ts";
import { DAYTONA_WEBHOOK_SETUP, DaytonaClient } from "./daytona/DaytonaClient.ts";
import { E2B_WEBHOOK_SETUP, E2bClient } from "./e2b/E2bClient.ts";
import { MODAL_WEBHOOK_SETUP, ModalClient } from "./modal/ModalClient.ts";
import type { CallGuards } from "../../external/calls.ts";
import type { ProviderClient } from "./ProviderClient.ts";
import { commandSecretsOf, redactOutput } from "./shell.ts";

interface ProviderConnection {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
}

const providerClientOf = (
  providerId: ProviderId,
  providerConnection: ProviderConnection,
): ProviderClient => {
  switch (providerId) {
    case Providers.E2b:
      return E2bClient(providerConnection);
    case Providers.Boat:
      return BoatClient(providerConnection);
    case Providers.Daytona:
      return DaytonaClient(providerConnection);
    case Providers.Modal:
      return ModalClient(providerConnection);
  }
};

/**
 * The registry of provider clients: everything that differs between providers lives in their
 * folder (`provider/<id>/`), and adding one is a folder and a case here. A command's secrets are
 * redacted here, for every provider, before its output reaches a step's journal or a log.
 */
export const makeProviderClient = (
  providerId: ProviderId,
  providerConnection: ProviderConnection,
): ProviderClient => {
  const providerClient = providerClientOf(providerId, providerConnection);
  return {
    ...providerClient,
    exec: (input) =>
      providerClient.exec(input).pipe(
        Effect.map(({ exitCode, outputTail }) => ({
          exitCode,
          outputTail: redactOutput(outputTail, commandSecretsOf(input)),
        })),
      ),
  };
};

/** Known without a connection's key. */
export const webhookSetupOf = (providerId: ProviderId): WebhookSetup => {
  switch (providerId) {
    case Providers.E2b:
      return E2B_WEBHOOK_SETUP;
    case Providers.Boat:
      return BOAT_WEBHOOK_SETUP;
    case Providers.Daytona:
      return DAYTONA_WEBHOOK_SETUP;
    case Providers.Modal:
      return MODAL_WEBHOOK_SETUP;
  }
};
