import { OperationFailed, type SandboxId, SandboxStates, fullNameOf } from "@sbx/contract";
import { eq } from "drizzle-orm";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { Database } from "../database/Database.ts";
import type { RepositoryOnGitHub } from "../github/gitAccess.ts";
import { GitHubApp } from "../github/GitHubApp.ts";
import { DeploymentState } from "../github/fields.ts";
import { sandboxPreviewsOf } from "../preview/previewAddress.ts";
import { recipes, repositories } from "../repository/schema.ts";
import { ServerConfig } from "../ServerConfig.ts";
import { readRecord, type SandboxRecord } from "./SandboxRecord.ts";
import * as tables from "./schema.ts";

/** A pull request sandbox's repository and pull request, read before a delete takes its row. */
export const ReportedPullRequest = Schema.Struct({
  repository: Schema.Struct({
    owner: Schema.String,
    name: Schema.String,
    githubId: Schema.NullOr(Schema.Int),
    githubInstallationId: Schema.NullOr(Schema.Int),
  }),
  number: Schema.Int,
  head: Schema.String,
});
export type ReportedPullRequest = typeof ReportedPullRequest.Type;

/** What a report tells GitHub: the comment's text, and the head's deployment status if it moved. */
const ReportText = Schema.Struct({
  comment: Schema.String,
  deployment: Schema.NullOr(
    Schema.Struct({
      state: DeploymentState,
      description: Schema.String,
      environmentUrl: Schema.NullOr(Schema.String),
    }),
  ),
});
type ReportText = typeof ReportText.Type;

type Preview = ReturnType<typeof sandboxPreviewsOf>[number];

const shortCommit = (commit: string) => commit.slice(0, 7);

/** A failure's output as GitHub shows code, its last lines when it is long. */
const quoted = (detail: string) => {
  const lastLines = detail.split("\n").slice(-20).join("\n");
  return `\`\`\`\n${lastLines.replaceAll("```", "`​``")}\n\`\`\``;
};

const previewListOf = (previews: ReadonlyArray<Preview>) => {
  if (previews.length === 0) return "Its recipe names no previews.";
  return previews.map((preview) => `- **${preview.name}**: ${preview.url}`).join("\n");
};

const reportTextOf = (
  sandboxRecord: SandboxRecord,
  head: string,
  previews: ReadonlyArray<Preview>,
  idleTimeoutMinutes: number,
): ReportText => {
  const commit = `\`${shortCommit(head)}\``;
  const environmentUrl = previews[0]?.url ?? null;
  switch (sandboxRecord.state) {
    case SandboxStates.Creating:
    case SandboxStates.Restarting:
    case SandboxStates.Resuming:
    case SandboxStates.Updating:
      return {
        comment: [
          `**sbx** is starting this pull request's sandbox on ${commit}. Its previews answer once it runs:`,
          previewListOf(previews),
        ].join("\n\n"),
        deployment: { state: "in_progress", description: "Starting", environmentUrl: null },
      };
    case SandboxStates.Running: {
      if (sandboxRecord.applicationState === "unprepared") {
        return {
          comment: [
            `**sbx**: this pull request's sandbox runs, but sbx couldn't check out or prepare ${commit} in it:`,
            quoted(sandboxRecord.applicationDetail ?? "No output."),
          ].join("\n\n"),
          deployment: { state: "failure", description: "Not prepared", environmentUrl: null },
        };
      }
      if (sandboxRecord.applicationState === "failed") {
        return {
          comment: [
            `**sbx**: this pull request's sandbox runs ${commit}, but its app didn't start:`,
            quoted(sandboxRecord.applicationDetail ?? "No output."),
            previewListOf(previews),
          ].join("\n\n"),
          deployment: { state: "failure", description: "The app didn't start", environmentUrl },
        };
      }
      return {
        comment: [
          `**sbx**: this pull request's sandbox runs ${commit}.`,
          previewListOf(previews),
          `It pauses after ${idleTimeoutMinutes} minutes unused, and a preview wakes it. A member's push moves it to the new commit.`,
        ].join("\n\n"),
        deployment: { state: "success", description: "Running", environmentUrl },
      };
    }
    case SandboxStates.Pausing:
    case SandboxStates.Paused:
      return {
        comment: [
          `**sbx**: this pull request's sandbox on ${commit} is paused; a preview wakes it.`,
          previewListOf(previews),
        ].join("\n\n"),
        deployment: null,
      };
    case SandboxStates.Failed: {
      let failure = "Its VM is gone at the provider.";
      if (Schema.is(OperationFailed)(sandboxRecord.stateDetail)) {
        failure = sandboxRecord.stateDetail.message;
      }
      return {
        comment: [
          `**sbx** couldn't start this pull request's sandbox on ${commit}:`,
          quoted(failure),
          "A push tries again.",
        ].join("\n\n"),
        deployment: {
          state: "failure",
          description: "The sandbox didn't start",
          environmentUrl: null,
        },
      };
    }
    case SandboxStates.Deleting:
      return {
        comment: "**sbx** is deleting this pull request's sandbox.",
        deployment: { state: "inactive", description: "Deleting", environmentUrl: null },
      };
  }
};

/**
 * What a pull request's sandbox tells GitHub: sbx's one comment on the pull request, and the
 * status of the head's deployment, which GitHub shows as "View deployment". Best effort: GitHub
 * refusing or being down is logged, and never fails what reported it.
 */
export class PullRequestReport extends Context.Service<PullRequestReport>()(
  "@sbx/server/sandbox/PullRequestReport",
  {
    make: Effect.gen(function* () {
      const database = yield* Database;
      const githubApp = yield* GitHubApp;
      const { previewUrl } = yield* ServerConfig;

      const tell = Effect.fnUntraced(
        function* (
          repositoryOnGitHub: RepositoryOnGitHub,
          pullRequest: { readonly number: number; readonly head: string },
          reportText: ReportText,
        ) {
          yield* githubApp.writePullRequestComment(
            repositoryOnGitHub,
            pullRequest.number,
            reportText.comment,
          );
          if (reportText.deployment === null) return;
          yield* githubApp.reportDeployment(repositoryOnGitHub, {
            pullRequestNumber: pullRequest.number,
            head: pullRequest.head,
            ...reportText.deployment,
          });
        },
        (told, repositoryOnGitHub, pullRequest) =>
          told.pipe(
            Effect.catchTag("GitHubError", (error) =>
              Effect.logWarning("Telling GitHub about a pull request's sandbox failed", {
                repository: fullNameOf(repositoryOnGitHub),
                pullRequestNumber: pullRequest.number,
                message: error.message,
              }),
            ),
          ),
      );

      const readSandbox = (sandboxId: SandboxId) =>
        database
          .select({
            sandbox: tables.sandboxes,
            repository: {
              owner: repositories.owner,
              name: repositories.name,
              githubId: repositories.githubId,
              githubInstallationId: repositories.githubInstallationId,
            },
            sbxYaml: recipes.sbxYaml,
          })
          .from(tables.sandboxes)
          .innerJoin(repositories, eq(repositories.id, tables.sandboxes.repositoryId))
          .leftJoin(recipes, eq(recipes.repositoryId, tables.sandboxes.repositoryId))
          .where(eq(tables.sandboxes.id, sandboxId))
          .pipe(Effect.orDie);

      /** None for a person's sandbox, or once it is gone. */
      const readPullRequest = Effect.fn("PullRequestReport.readPullRequest")(function* (
        sandboxId: SandboxId,
      ) {
        const [reportedSandbox] = yield* readSandbox(sandboxId);
        if (reportedSandbox === undefined) return null;
        const { pullRequestNumber, pullRequestHead } = reportedSandbox.sandbox;
        if (pullRequestNumber === null || pullRequestHead === null) return null;
        return {
          repository: reportedSandbox.repository,
          number: pullRequestNumber,
          head: pullRequestHead,
        };
      });

      /** The sandbox as it is now; nothing once it is gone or for a person's sandbox. */
      const reportSandbox = Effect.fn("PullRequestReport.reportSandbox")(function* (
        sandboxId: SandboxId,
      ) {
        const [reportedSandbox] = yield* readSandbox(sandboxId);
        if (reportedSandbox === undefined) return;
        const { sandbox, repository, sbxYaml } = reportedSandbox;
        if (sandbox.pullRequestNumber === null || sandbox.pullRequestHead === null) return;
        const sandboxRecord = yield* readRecord(sandbox);
        yield* tell(
          repository,
          { number: sandbox.pullRequestNumber, head: sandbox.pullRequestHead },
          reportTextOf(
            sandboxRecord,
            sandbox.pullRequestHead,
            sandboxPreviewsOf(previewUrl, sandbox.id, sbxYaml),
            sandbox.idleTimeoutMinutes,
          ),
        );
      });

      /** Its sandbox is gone, and so is the head's deployment. */
      const reportDeleted = Effect.fn("PullRequestReport.reportDeleted")(function* (
        reportedPullRequest: ReportedPullRequest,
      ) {
        yield* tell(reportedPullRequest.repository, reportedPullRequest, {
          comment:
            "**sbx** deleted this pull request's sandbox. It gets a new one if it opens again or, while it still qualifies, on its next push.",
          deployment: { state: "inactive", description: "Deleted", environmentUrl: null },
        });
      });

      /** Why the pull request has no sandbox, such as waiting for a member to vouch for it. */
      const reportNotStarted = Effect.fn("PullRequestReport.reportNotStarted")(function* (
        repositoryOnGitHub: RepositoryOnGitHub,
        pullRequest: { readonly number: number; readonly head: string },
        reason: string,
      ) {
        yield* tell(repositoryOnGitHub, pullRequest, {
          comment: `**sbx** hasn't started a sandbox for this pull request: ${reason}`,
          deployment: null,
        });
      });

      /** Its sandbox stays on the head a member vouched for; the comment says why, with its previews. */
      const reportHeadNotFollowed = Effect.fn("PullRequestReport.reportHeadNotFollowed")(function* (
        sandboxId: SandboxId,
        head: string,
        reason: string,
      ) {
        const [reportedSandbox] = yield* readSandbox(sandboxId);
        if (reportedSandbox === undefined) return;
        const { sandbox, repository, sbxYaml } = reportedSandbox;
        if (sandbox.pullRequestNumber === null || sandbox.pullRequestHead === null) return;
        yield* tell(
          repository,
          { number: sandbox.pullRequestNumber, head },
          {
            comment: [
              `**sbx** keeps this pull request's sandbox on \`${shortCommit(sandbox.pullRequestHead)}\` rather than \`${shortCommit(head)}\`: ${reason}`,
              previewListOf(sandboxPreviewsOf(previewUrl, sandbox.id, sbxYaml)),
            ].join("\n\n"),
            deployment: null,
          },
        );
      });

      return {
        readPullRequest,
        reportSandbox,
        reportDeleted,
        reportNotStarted,
        reportHeadNotFollowed,
      };
    }),
  },
) {
  static readonly layerNoDeps = Layer.effect(this, this.make);

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Database.layer),
    Layer.provide(GitHubApp.layer),
    Layer.provide(ServerConfig.layer),
  );
}
