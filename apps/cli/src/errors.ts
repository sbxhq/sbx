import { ServiceId } from "@sbx/contract";
import { CliError } from "effect/cli";
import { HttpClientError } from "effect/http";
import * as Schema from "effect/Schema";

export class NotSignedIn extends Schema.TaggedError<NotSignedIn>()("NotSignedIn", {}) {
  override get [CliError.userMessage]() {
    return "Sign in first: sbx login <server URL>, or set SBX_URL and SBX_API_KEY.";
  }
}

export class LoginUnreadable extends Schema.TaggedError<LoginUnreadable>()("LoginUnreadable", {
  path: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.path} can't be read. Sign in again: sbx login <server URL>.`;
  }
}

export class ApiKeyRefused extends Schema.TaggedError<ApiKeyRefused>()("ApiKeyRefused", {
  url: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.url} doesn't accept this API key any more. Sign in again: sbx login ${this.url}`;
  }
}

/**
 * @public Exported Effects fail with it, so their declarations have to name it.
 */
export class ServerUnreachable extends Schema.TaggedError<ServerUnreachable>()(
  "ServerUnreachable",
  { url: Schema.String, reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `Couldn't reach ${this.url}: ${this.reason}`;
  }
}

/** The server answered, but not as sbx's server does: another version, or not sbx. */
export class UnexpectedAnswer extends Schema.TaggedError<UnexpectedAnswer>()("UnexpectedAnswer", {
  url: Schema.String,
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.url} answered in a way this CLI doesn't understand (${this.reason}). Is it an sbx server, and is the CLI up to date?`;
  }
}

export class RequestRefused extends Schema.TaggedError<RequestRefused>()("RequestRefused", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

export class KeyFromEnvironment extends Schema.TaggedError<KeyFromEnvironment>()(
  "KeyFromEnvironment",
  {},
) {
  override get [CliError.userMessage]() {
    return "The CLI signs in with SBX_URL and SBX_API_KEY. Unset them to sign out.";
  }
}

export const httpFailure = (url: URL, httpClientError: HttpClientError.HttpClientError) => {
  const { reason } = httpClientError;
  if (reason instanceof HttpClientError.TransportError) {
    if (reason.cause instanceof Error) {
      return new ServerUnreachable({ url: url.origin, reason: reason.cause.message });
    }
    return new ServerUnreachable({ url: url.origin, reason: reason.description ?? "no answer" });
  }
  return new UnexpectedAnswer({ url: url.origin, reason: httpClientError.message });
};

export class SignInFailed extends Schema.TaggedError<SignInFailed>()("SignInFailed", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

export class NoSuchSandbox extends Schema.TaggedError<NoSuchSandbox>()("NoSuchSandbox", {
  sandboxName: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `No sandbox is named ${this.sandboxName}. sbx sandbox list shows them.`;
  }
}

export class SandboxNameAmbiguous extends Schema.TaggedError<SandboxNameAmbiguous>()(
  "SandboxNameAmbiguous",
  { sandboxName: Schema.String, sshHosts: Schema.Array(Schema.String) },
) {
  override get [CliError.userMessage]() {
    return `${this.sandboxName} names several sandboxes. Say which:\n  ${this.sshHosts.join("\n  ")}`;
  }
}

export class CreatorOnlySandbox extends Schema.TaggedError<CreatorOnlySandbox>()(
  "CreatorOnlySandbox",
  { sshHost: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `Only its creator gets into ${this.sshHost}. Start a sandbox of your own on its branch.`;
  }
}

/** OpenSSH's client isn't installed, or one of its programs failed. */
export class SshUnavailable extends Schema.TaggedError<SshUnavailable>()("SshUnavailable", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.reason}. sbx uses OpenSSH's client (ssh and ssh-keygen). Install it and try again.`;
  }
}

export class SshConfigUnwritable extends Schema.TaggedError<SshConfigUnwritable>()(
  "SshConfigUnwritable",
  { path: Schema.String, reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `Couldn't write ${this.path}: ${this.reason}`;
  }
}

/** The sandbox didn't get to where SSH answers in time. */
export class SandboxUnreachable extends Schema.TaggedError<SandboxUnreachable>()(
  "SandboxUnreachable",
  { reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

/** sbx closed an open connection, and why. */
export class ConnectionClosed extends Schema.TaggedError<ConnectionClosed>()("ConnectionClosed", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

/** The system has no app for the link, or it didn't take it. */
export class AppDidNotOpen extends Schema.TaggedError<AppDidNotOpen>()("AppDidNotOpen", {
  appName: Schema.String,
  appLink: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.appName} didn't open. Is it installed? Its link: ${this.appLink}`;
  }
}

export class NoSuchRepository extends Schema.TaggedError<NoSuchRepository>()("NoSuchRepository", {
  repositoryName: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `No repository of the organization is named ${this.repositoryName}. Name it owner/name, as on GitHub.`;
  }
}

export class NoRepositories extends Schema.TaggedError<NoRepositories>()("NoRepositories", {}) {
  override get [CliError.userMessage]() {
    return "No repositories. Add one with: sbx repository add owner/name";
  }
}

export class GitHubRepositoryUnreachable extends Schema.TaggedError<GitHubRepositoryUnreachable>()(
  "GitHubRepositoryUnreachable",
  { repositoryName: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `sbx can't find ${this.repositoryName} on GitHub. Check the name, or install sbx's GitHub App on it.`;
  }
}

export class GitHubRepositoryNotAddable extends Schema.TaggedError<GitHubRepositoryNotAddable>()(
  "GitHubRepositoryNotAddable",
  { reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

export class RepositoryNameAmbiguous extends Schema.TaggedError<RepositoryNameAmbiguous>()(
  "RepositoryNameAmbiguous",
  { repositoryName: Schema.String, fullNames: Schema.Array(Schema.String) },
) {
  override get [CliError.userMessage]() {
    return `${this.repositoryName} names several repositories. Say which:\n  ${this.fullNames.join("\n  ")}`;
  }
}

export class RecipeFileUnreadable extends Schema.TaggedError<RecipeFileUnreadable>()(
  "RecipeFileUnreadable",
  { path: Schema.String, reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `Couldn't read ${this.path}: ${this.reason}. Run this in the repository's root, with the recipe in .sbx/Dockerfile and .sbx/sbx.yaml.`;
  }
}

export class RecipeHasIssues extends Schema.TaggedError<RecipeHasIssues>()("RecipeHasIssues", {
  issueLines: Schema.Array(Schema.String),
}) {
  override get [CliError.userMessage]() {
    return this.issueLines.join("\n  ");
  }
}

export class NoSuchAgentVendor extends Schema.TaggedError<NoSuchAgentVendor>()(
  "NoSuchAgentVendor",
  { vendorName: Schema.String, vendorIds: Schema.Array(Schema.String) },
) {
  override get [CliError.userMessage]() {
    return `sbx doesn't run ${this.vendorName}. It runs: ${this.vendorIds.join(", ")}.`;
  }
}

export class NoSuchAgentAccount extends Schema.TaggedError<NoSuchAgentAccount>()(
  "NoSuchAgentAccount",
  { accountName: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `You have no agent account named ${this.accountName}. sbx agents list shows them.`;
  }
}

export class NoSuchLinkedEmail extends Schema.TaggedError<NoSuchLinkedEmail>()(
  "NoSuchLinkedEmail",
  { email: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `You haven't linked ${this.email}. sbx agents list shows the emails you linked.`;
  }
}

export class NoSuchConnection extends Schema.TaggedError<NoSuchConnection>()("NoSuchConnection", {
  connectionName: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `The organization has no connection named ${this.connectionName}. sbx connection list shows them.`;
  }
}

export class AgentKeyMissing extends Schema.TaggedError<AgentKeyMissing>()("AgentKeyMissing", {
  keyLabel: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `No ${this.keyLabel} came in. Pipe it in, or run the command in a terminal to paste it.`;
  }
}

export class DotenvUnreadable extends Schema.TaggedError<DotenvUnreadable>()("DotenvUnreadable", {
  path: Schema.String,
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `Couldn't read ${this.path}: ${this.reason}.`;
  }
}

export class DotenvHasIssue extends Schema.TaggedError<DotenvHasIssue>()("DotenvHasIssue", {
  path: Schema.String,
  line: Schema.Int,
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.path}:${this.line}: ${this.reason}. Nothing was imported.`;
  }
}

export class VariableValueMissing extends Schema.TaggedError<VariableValueMissing>()(
  "VariableValueMissing",
  { variableName: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `No value for ${this.variableName} came in. Pipe it in, or run the command in a terminal to type it.`;
  }
}

export class NotAReleaseBuild extends Schema.TaggedError<NotAReleaseBuild>()("NotAReleaseBuild", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

export class ReleaseUnavailable extends Schema.TaggedError<ReleaseUnavailable>()(
  "ReleaseUnavailable",
  { reason: Schema.String },
) {
  override get [CliError.userMessage]() {
    return this.reason;
  }
}

export class UpdateFailed extends Schema.TaggedError<UpdateFailed>()("UpdateFailed", {
  reason: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `${this.reason}. sbx is unchanged.`;
  }
}

export class NoSuchServiceResource extends Schema.TaggedError<NoSuchServiceResource>()(
  "NoSuchServiceResource",
  { serviceName: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `The sandbox has no service named ${this.serviceName}. sbx sandbox services <sandbox> shows them.`;
  }
}

export class NoSuchCleanup extends Schema.TaggedError<NoSuchCleanup>()("NoSuchCleanup", {
  cleanupName: Schema.String,
}) {
  override get [CliError.userMessage]() {
    return `No failed cleanup matches ${this.cleanupName}. Run sbx cleanup list to see their ids.`;
  }
}

/** The recipe leaves out a project or database that an account leaves to each recipe. */
export class RecipeServicesUnnamed extends Schema.TaggedError<RecipeServicesUnnamed>()(
  "RecipeServicesUnnamed",
  { gapLines: Schema.Array(Schema.String) },
) {
  override get [CliError.userMessage]() {
    return ["Fix the recipe and save it, then try again:", ...this.gapLines].join("\n");
  }
}

/** A sandbox `--wait` watched settled without its app up, or didn't settle in time. */
export class SandboxNotReady extends Schema.TaggedError<SandboxNotReady>()("SandboxNotReady", {
  outcome: Schema.String,
  problem: Schema.NullOr(Schema.String),
  nextSteps: Schema.Array(Schema.String),
}) {
  override get [CliError.userMessage]() {
    const lines = [this.outcome];
    if (this.problem !== null) lines.push("", this.problem.trimEnd());
    lines.push("", "What to do:", ...this.nextSteps.map((nextStep) => `- ${nextStep}`));
    return lines.join("\n  ");
  }
}

/** A template's build that `--wait` watched failed, or built from a recipe that changed since. */
export class TemplateNotBuilt extends Schema.TaggedError<TemplateNotBuilt>()("TemplateNotBuilt", {
  outcome: Schema.String,
  logEnd: Schema.String,
  nextStep: Schema.String,
}) {
  override get [CliError.userMessage]() {
    const lines = [this.outcome];
    if (this.logEnd !== "") lines.push("", ...this.logEnd.split("\n"));
    lines.push("", this.nextStep);
    return lines.join("\n  ");
  }
}

export class FeedbackNoteMissing extends Schema.TaggedError<FeedbackNoteMissing>()(
  "FeedbackNoteMissing",
  {},
) {
  override get [CliError.userMessage]() {
    return 'No feedback came in. Write it as an argument, sbx feedback "<note>", or pipe it in with sbx feedback -.';
  }
}

export class ServiceAccountMissing extends Schema.TaggedError<ServiceAccountMissing>()(
  "ServiceAccountMissing",
  { serviceId: ServiceId, settingsUrl: Schema.String },
) {
  override get [CliError.userMessage]() {
    return `The organization has no ${this.serviceId} account. Add one under Settings → Services: ${this.settingsUrl}`;
  }
}
