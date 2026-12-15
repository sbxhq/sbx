import * as Crypto from "node:crypto";

import { GitHubEventNotVerified, PREVIEW_LABEL } from "@sbx/contract";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Headers from "effect/http/Headers";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { sameSignature } from "../../connection/provider/signatures.ts";
import { ServerConfig } from "../../ServerConfig.ts";
import { Outbox } from "../../outbox/Outbox.ts";
import { GitHubApply, GitHubApplyJob, githubKeyOf, GitHubEvent } from "../messages.ts";
import { PullRequest } from "../fields.ts";

/** The events sbx acts on; GitHub sends the App others (ping), answered alike. */
const HandledEvent = Schema.Literals([
  "installation",
  "installation_repositories",
  "repository",
  "push",
  "pull_request",
  "github_app_authorization",
]);
type HandledEvent = typeof HandledEvent.Type;

const InstallationReference = Schema.Struct({ id: Schema.Int });

/** `installation` and `installation_repositories` alike: which installation changed. */
const InstallationEvent = Schema.Struct({
  action: Schema.String,
  installation: InstallationReference,
});

const RepositoryEvent = Schema.Struct({
  action: Schema.String,
  installation: Schema.optionalKey(InstallationReference),
  repository: Schema.Struct({
    id: Schema.Int,
    name: Schema.String,
    owner: Schema.Struct({ login: Schema.String }),
    default_branch: Schema.String,
    private: Schema.Boolean,
  }),
});

const PushEvent = Schema.Struct({
  ref: Schema.String,
  after: Schema.String,
  deleted: Schema.Boolean,
  repository: Schema.Struct({ id: Schema.Int, default_branch: Schema.String }),
});

const PullRequestEvent = Schema.Struct({
  action: Schema.String,
  pull_request: PullRequest,
  /** The label a `labeled` or `unlabeled` event is about. */
  label: Schema.optionalKey(Schema.Struct({ name: Schema.String })),
  sender: Schema.Struct({ id: Schema.Int }),
  repository: Schema.Struct({ id: Schema.Int }),
});

/** What can change whether a pull request has a sandbox, or which commit it runs. */
const PullRequestAction = Schema.Literals([
  "opened",
  "reopened",
  "synchronize",
  "labeled",
  "unlabeled",
  "closed",
]);

const AuthorizationEvent = Schema.Struct({
  action: Schema.String,
  sender: Schema.Struct({ id: Schema.Int }),
});

/** A delivery GitHub signed that sbx can't read is a defect: 500, which GitHub's log shows. */
const decodeEvent = <S extends Schema.Constraint>(schema: S, body: string) =>
  Schema.decodeEffect(Schema.fromJsonString(schema))(body).pipe(Effect.orDie);

/** GitHub's `X-Hub-Signature-256`: `sha256=` and a hex HMAC-SHA256 of the raw body. */
const githubSignatureOf = (webhookSecret: Redacted.Redacted, body: string) =>
  `sha256=${Crypto.createHmac("sha256", Redacted.value(webhookSecret)).update(body).digest("hex")}`;

/** Queue deliveries in order for each installation, repository or person. */
export class GitHubEvents extends Context.Service<GitHubEvents>()(
  "@sbx/server/github/api/GitHubEvents",
  {
    make: Effect.gen(function* () {
      const config = yield* ServerConfig;
      const outbox = yield* Outbox;

      const onInstallation = Effect.fnUntraced(function* (body: string) {
        const { action, installation } = yield* decodeEvent(InstallationEvent, body);
        const installationId = installation.id;
        if (action === "deleted")
          return GitHubEvent.cases.InstallationDeleted.make({ installationId });
        // Suspended, its tokens are refused with GitHub's reason, which a build's log then shows.
        if (action === "suspend") return null;
        return GitHubEvent.cases.InstallationChanged.make({ installationId });
      });

      const onRepository = Effect.fnUntraced(function* (body: string) {
        const { action, installation, repository } = yield* decodeEvent(RepositoryEvent, body);
        if (installation === undefined) return null;
        const installationId = installation.id;
        if (action === "deleted") {
          return GitHubEvent.cases.RepositoryDeleted.make({
            installationId,
            githubRepositoryId: repository.id,
          });
        }
        // Renamed, transferred, edited (its default branch), made private or public, archived.
        return GitHubEvent.cases.RepositoryChanged.make({
          installationId,
          facts: {
            githubId: repository.id,
            owner: repository.owner.login,
            name: repository.name,
            defaultBranch: repository.default_branch,
            private: repository.private,
          },
        });
      });

      /** A push to the default branch: its templates are behind until they are built on it. */
      const onPush = Effect.fnUntraced(function* (body: string) {
        const { ref, after, deleted, repository } = yield* decodeEvent(PushEvent, body);
        if (deleted || ref !== `refs/heads/${repository.default_branch}`) return null;
        return GitHubEvent.cases.DefaultBranchPushed.make({
          githubRepositoryId: repository.id,
          defaultBranch: repository.default_branch,
          head: after,
        });
      });

      /** For every organization's copy of the repository whose pull requests get sandboxes. */
      const onPullRequest = Effect.fnUntraced(function* (body: string) {
        const pullRequestEvent = yield* decodeEvent(PullRequestEvent, body);
        if (!Schema.is(PullRequestAction)(pullRequestEvent.action)) return null;
        let labeledBy: number | null = null;
        if (
          pullRequestEvent.action === "labeled" &&
          pullRequestEvent.label?.name === PREVIEW_LABEL
        ) {
          labeledBy = pullRequestEvent.sender.id;
        }
        let pushedBy: number | null = null;
        if (pullRequestEvent.action === "synchronize") pushedBy = pullRequestEvent.sender.id;
        return GitHubEvent.cases.PullRequestChanged.make({
          githubRepositoryId: pullRequestEvent.repository.id,
          pullRequest: pullRequestEvent.pull_request,
          labeledBy,
          pushedBy,
        });
      });

      const onAuthorization = Effect.fnUntraced(function* (body: string) {
        const { action, sender } = yield* decodeEvent(AuthorizationEvent, body);
        if (action !== "revoked") return null;
        return GitHubEvent.cases.AuthorizationRevoked.make({ githubUserId: sender.id });
      });

      const githubEventOf: Record<
        HandledEvent,
        (body: string) => Effect.Effect<GitHubEvent | null>
      > = {
        installation: onInstallation,
        installation_repositories: onInstallation,
        repository: onRepository,
        push: onPush,
        pull_request: onPullRequest,
        github_app_authorization: onAuthorization,
      };

      const receiveEvent = Effect.fn("GitHubEvents.receiveEvent")(function* (delivery: {
        readonly headers: Headers.Headers;
        readonly body: string;
      }) {
        const header = (name: string) =>
          Option.getOrElse(Headers.get(delivery.headers, name), () => "");
        const githubEventName = header("x-github-event");
        const githubDelivery = header("x-github-delivery");
        const refuse = (message: string) =>
          Effect.logWarning("Refused a GitHub delivery", {
            githubEventName,
            githubDelivery,
            message,
          }).pipe(Effect.andThen(Effect.fail(new GitHubEventNotVerified({ message }))));
        const webhookSecret = Option.flatMap(config.githubApp, (app) => app.webhookSecret);
        if (Option.isNone(webhookSecret)) {
          return yield* refuse("sbx has no webhook secret for its GitHub App.");
        }
        if (
          !sameSignature(
            header("x-hub-signature-256"),
            githubSignatureOf(webhookSecret.value, delivery.body),
          )
        ) {
          return yield* refuse("The delivery isn't signed with the App's webhook secret.");
        }
        if (githubDelivery === "") return yield* refuse("The delivery has no X-GitHub-Delivery.");
        if (!Schema.is(HandledEvent)(githubEventName)) return;
        const gitHubEvent = yield* githubEventOf[githubEventName](delivery.body);
        if (gitHubEvent === null) return;
        // Stored before GitHub is answered: a 500 shows in its log, and the reconcile catches up.
        yield* outbox.enqueue(GitHubApplyJob, {
          queue: githubKeyOf(gitHubEvent),
          deduplicationKey: githubDelivery,
          organizationId: null,
          payload: GitHubApply.make({ gitHubEvent }),
        });
        yield* Effect.logInfo("Stored a GitHub event", { githubEventName, githubDelivery });
      });

      return { receiveEvent };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(ServerConfig.layer),
    Layer.provide(Outbox.layer),
  );
}
