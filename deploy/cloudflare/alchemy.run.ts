import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Path from "node:path";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { serverSecrets, serverVariables } from "./ingress/bindings.ts";
import { stages } from "./stages.ts";

const StageName = Schema.Literals(Record.keys(stages));

/** Set from the stage, or through Hyperdrive, rather than from the deployment's environment. */
const DerivedBinding = Schema.Literals(["BETTER_AUTH_URL", "SBX_PREVIEW_URL", "SBX_DATABASE_URL"]);

export default Alchemy.Stack(
  "sbx",
  { providers: Cloudflare.providers(), state: Cloudflare.state() },
  Effect.gen(function* () {
    const stageName = yield* Schema.decodeUnknownEffect(StageName)(yield* Alchemy.Stage).pipe(
      Effect.mapError((schemaError) => new Config.ConfigError(schemaError)),
    );
    const stage = stages[stageName];

    // A variable left unset or empty is the server's default, as in local development.
    const variables: { [name: string]: string } = {};
    for (const name of serverVariables) {
      if (Schema.is(DerivedBinding)(name)) continue;
      const value = yield* Config.String(name).pipe(Config.option);
      if (Option.isSome(value) && value.value !== "") variables[name] = value.value;
    }
    const secrets: { [name: string]: Redacted.Redacted } = {};
    for (const name of serverSecrets) {
      if (Schema.is(DerivedBinding)(name)) continue;
      const value = yield* Config.String(name).pipe(Config.option);
      if (Option.isSome(value) && value.value !== "") secrets[name] = Redacted.make(value.value);
    }

    // The stage's database is a Hyperdrive configuration made where the database is (PlanetScale's
    // Cloudflare integration), so its credentials never pass through the deployment. It must have
    // caching off: sessions, job claims and state transitions read what they just wrote.
    const hyperdrive = Cloudflare.Hyperdrive.Connection.lookup({
      name: stage.database.hyperdrive,
    });

    const previewZone = Cloudflare.Zone.Zone.lookup({ name: stage.previews.zone });
    yield* Cloudflare.DNS.Record("PreviewWildcard", {
      zoneId: previewZone.zoneId,
      name: `*.${stage.previews.domain}`,
      // No origin answers it: the Worker route takes every request first.
      type: "AAAA",
      content: "100::",
      proxied: true,
    });
    if (stage.previews.domain !== stage.previews.zone) {
      yield* Cloudflare.Ssl.CertificatePack("PreviewCertificate", {
        zoneId: previewZone.zoneId,
        certificateAuthority: "google",
        hosts: [stage.previews.zone, `*.${stage.previews.domain}`],
        validationMethod: "txt",
        validityDays: 90,
      });
    }

    // The preview domain's apex is no preview: it says whose apps the previews are and where to
    // report abuse, and serves security.txt (`build.ts` writes both into `dist/preview-domain`).
    yield* Cloudflare.Worker("PreviewDomain", {
      name: `sbx-${stageName}-preview-domain`,
      workersDev: false,
      domain: { name: stage.previews.domain, zoneName: stage.previews.zone },
      assets: { directory: "./dist/preview-domain", htmlHandling: "auto-trailing-slash" },
    });

    // Each agent account's controller runs in a container of its own (`ingress/AgentController.ts`),
    // so one member's vendor key never shares a machine with another's.
    const controllers = Cloudflare.Container("controllers", {
      schedulingPolicy: "durable_object",
      context: Path.join(import.meta.dirname, "../.."),
      // Absolute: beta.87 resolves a relative path from the working directory, not from `context`.
      dockerfile: Path.join(import.meta.dirname, "../../apps/controllers/Dockerfile"),
      observability: { logs: { enabled: true } },
    });

    const worker = yield* Cloudflare.Worker("Ingress", {
      name: `sbx-${stageName}`,
      main: "./dist/worker.mjs",
      bundle: false,
      compatibility: { date: "2026-12-10", flags: ["nodejs_compat"] },
      crons: ["* * * * *"],
      workersDev: false,
      domain: { name: stage.app.hostname, zoneName: stage.app.zone },
      routes: [{ pattern: `*.${stage.previews.domain}/*`, zoneName: stage.previews.zone }],
      // Every request reaches the Worker first: a preview host's paths are the previewed app's.
      // The assets are for the app's host while the first deployment adds the WebApp Worker's route.
      assets: {
        directory: "../../apps/web/dist",
        runWorkerFirst: true,
        notFoundHandling: "single-page-application",
      },
      env: {
        ...variables,
        ...secrets,
        BETTER_AUTH_URL: `https://${stage.app.hostname}`,
        SBX_PREVIEW_URL: `https://${stage.previews.domain}`,
        HYPERDRIVE: hyperdrive,
        OPERATIONS: Cloudflare.Workflow("Operations", { className: "Operations" }),
        MAINTENANCE: Cloudflare.Workflow("Maintenance", { className: "Maintenance" }),
        AGENT_CONTROLLERS: Cloudflare.DurableObject("AgentController", {
          containers: [controllers],
        }),
      },
    });

    // In front of the server on the app's host: a route takes a request before the custom domain
    // does. Pages come straight from the assets and run no Worker.
    yield* Cloudflare.Worker("WebApp", {
      name: `sbx-${stageName}-web-app`,
      main: "./ingress/webApp.ts",
      compatibility: { date: "2026-12-10" },
      workersDev: false,
      routes: [{ pattern: `${stage.app.hostname}/*`, zoneName: stage.app.zone }],
      assets: {
        directory: "../../apps/web/dist",
        runWorkerFirst: ["/api", "/api/*", "/health", "/assets/*"],
        notFoundHandling: "single-page-application",
      },
      env: { SERVER: worker },
    });

    return { app: `https://${stage.app.hostname}`, worker: worker.workerName };
  }),
);
