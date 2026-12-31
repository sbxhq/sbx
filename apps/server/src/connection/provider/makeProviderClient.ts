import { type AccountSettings, type ProviderId, Providers, type WebhookSetup } from "@sbx/contract";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import type * as Redacted from "effect/Redacted";

import { BEAM_WEBHOOK_SETUP, BeamClient } from "./beam/BeamClient.ts";
import { BOAT_WEBHOOK_SETUP, BoatClient } from "./boat/BoatClient.ts";
import { BOXD_WEBHOOK_SETUP, BoxdClient } from "./boxd/BoxdClient.ts";
import { DAYTONA_WEBHOOK_SETUP, DaytonaClient } from "./daytona/DaytonaClient.ts";
import { E2B_WEBHOOK_SETUP, E2bClient } from "./e2b/E2bClient.ts";
import { INSTABOX_WEBHOOK_SETUP, InstaboxClient } from "./instabox/InstaboxClient.ts";
import { MODAL_WEBHOOK_SETUP, ModalClient } from "./modal/ModalClient.ts";
import { SAILBOXES_WEBHOOK_SETUP, SailboxesClient } from "./sailboxes/SailboxesClient.ts";
import { SPRITES_WEBHOOK_SETUP, SpritesClient } from "./sprites/SpritesClient.ts";
import { SUPERSERVE_WEBHOOK_SETUP, SuperserveClient } from "./superserve/SuperserveClient.ts";
import { VERCEL_WEBHOOK_SETUP, VercelClient } from "./vercel/VercelClient.ts";
import type { CallGuards } from "../../external/calls.ts";
import type { ProviderClient } from "./ProviderClient.ts";
import { commandSecretsOf, redactOutput } from "./shell.ts";

type ProviderConnection = {
  readonly apiKey: Redacted.Redacted;
  readonly apiUrl: string | null;
  /** The connection's settings, by the provider's `connection_settings`; most providers have none. */
  readonly settings: AccountSettings;
  readonly httpClient: HttpClient.HttpClient;
  readonly callGuards: CallGuards;
};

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
    case Providers.Sprites:
      return SpritesClient(providerConnection);
    case Providers.Superserve:
      return SuperserveClient(providerConnection);
    case Providers.Instabox:
      return InstaboxClient(providerConnection);
    case Providers.Vercel:
      return VercelClient(providerConnection);
    case Providers.Boxd:
      return BoxdClient(providerConnection);
    case Providers.Sailboxes:
      return SailboxesClient(providerConnection);
    case Providers.Beam:
      return BeamClient(providerConnection);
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
    case Providers.Sprites:
      return SPRITES_WEBHOOK_SETUP;
    case Providers.Superserve:
      return SUPERSERVE_WEBHOOK_SETUP;
    case Providers.Instabox:
      return INSTABOX_WEBHOOK_SETUP;
    case Providers.Vercel:
      return VERCEL_WEBHOOK_SETUP;
    case Providers.Boxd:
      return BOXD_WEBHOOK_SETUP;
    case Providers.Sailboxes:
      return SAILBOXES_WEBHOOK_SETUP;
    case Providers.Beam:
      return BEAM_WEBHOOK_SETUP;
  }
};
