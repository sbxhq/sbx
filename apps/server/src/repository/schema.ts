import {
  type ConnectionId,
  PreviewAccess,
  PreviewAccesses,
  PullRequestSandboxSetting,
  PullRequestSandboxSettings,
  RecipeId,
  RepositoryId,
  RepositoryVariableId,
  RepositoryVariableType,
  type UserId,
} from "@sbx/contract";
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
} from "drizzle-orm/pg-core";

import { users } from "../auth/schema.ts";
import { connections } from "../connection/schema.ts";
import { isOneOf, organizationId, prefixedId, timestamps } from "../database/columns.ts";

/** A GitHub repository the organization builds sandboxes for. */
export const repositories = pgTable(
  "repositories",
  {
    id: prefixedId(RepositoryId, "repository"),
    organizationId: organizationId(),
    owner: text("owner").notNull(),
    name: text("name").notNull(),
    defaultBranch: text("default_branch").notNull(),
    /** GitHub's id for it, which survives renames and transfers. */
    githubId: bigint("github_id", { mode: "number" }),
    /**
     * The GitHub App's installation that reaches it; none when sbx clones it anonymously, and always
     * none unless it was added with push access.
     */
    githubInstallationId: bigint("github_installation_id", { mode: "number" }),
    /**
     * Whether the person who added it could push to it. GitHub's events name a repository, not an
     * organization, so only then does the organization get the App's installation: anyone can add a
     * public repository, and it may turn private later.
     */
    addedWithPushAccess: boolean("added_with_push_access").notNull().default(false),
    /**
     * When sbx last found that no member of the organization can push to it on GitHub; none while
     * one can. While set, the organization gets no installation for it, as if no one who could push
     * had added it, until a member who can push is found again.
     */
    pushAccessLostAt: timestamp("push_access_lost_at", { withTimezone: true }),
    /** As GitHub last said; none until sbx has read it. */
    private: boolean("private"),
    /**
     * The default branch's newest commit as sbx last heard it: pushed to it, or read when a template
     * build began. None until then, and again when the default branch changes.
     */
    defaultBranchHead: text("default_branch_head"),
    /** The connection it runs on; none until it is connected, or once that connection is removed. */
    connectionId: text("connection_id")
      .$type<ConnectionId>()
      .references(() => connections.id, { onDelete: "set null" }),
    /** None once the person who added it deleted their account. */
    addedByUserId: text("added_by_user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    /** Who may open its sandboxes' previews: anyone with the link, or its organization's members. */
    previewAccess: text("preview_access")
      .$type<PreviewAccess>()
      .notNull()
      .default(PreviewAccesses.Public),
    pullRequestSandboxes: text("pull_request_sandboxes")
      .$type<PullRequestSandboxSetting>()
      .notNull()
      .default(PullRequestSandboxSettings.Off),
    ...timestamps(),
  },
  (table) => [
    check("repositories_preview_access", isOneOf(table.previewAccess, PreviewAccess.literals)),
    check(
      "repositories_pull_request_sandboxes",
      isOneOf(table.pullRequestSandboxes, PullRequestSandboxSetting.literals),
    ),
    // GitHub's names ignore case, so `Acme/Web` and `acme/web` are one repository.
    uniqueIndex("repositories_one_per_organization").on(
      table.organizationId,
      sql`lower(${table.owner})`,
      sql`lower(${table.name})`,
    ),
    uniqueIndex("repositories_one_per_organization_by_github_id").on(
      table.organizationId,
      table.githubId,
    ),
    // GitHub's events name a repository and an installation, across organizations.
    index("repositories_github_id_index").on(table.githubId),
    index("repositories_github_installation_id_index").on(table.githubInstallationId),
  ],
);

/** A repository's recipe as last saved: `.sbx/Dockerfile` and `.sbx/sbx.yaml`. */
export const recipes = pgTable("recipes", {
  id: prefixedId(RecipeId, "recipe"),
  organizationId: organizationId(),
  repositoryId: text("repository_id")
    .$type<RepositoryId>()
    .notNull()
    .unique()
    .references(() => repositories.id, { onDelete: "cascade" }),
  dockerfile: text("dockerfile").notNull(),
  sbxYaml: text("sbx_yaml").notNull(),
  /** None once the person who saved it deleted their account. */
  updatedByUserId: text("updated_by_user_id")
    .$type<UserId>()
    .references(() => users.id, { onDelete: "set null" }),
  ...timestamps(),
});

/**
 * Env every sandbox of a repository gets. A secret one's value is in the secret store, named after
 * its id, and `value` is null; a config one's is here.
 */
export const repositoryVariables = pgTable(
  "repository_variables",
  {
    id: prefixedId(RepositoryVariableId, "repository_variable"),
    organizationId: organizationId(),
    repositoryId: text("repository_id")
      .$type<RepositoryId>()
      .notNull()
      .references(() => repositories.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    type: text("type").$type<RepositoryVariableType>().notNull(),
    updatedByUserId: text("updated_by_user_id")
      .$type<UserId>()
      .references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (table) => [
    unique("repository_variables_one_per_name").on(table.repositoryId, table.name),
    check("repository_variables_type", isOneOf(table.type, RepositoryVariableType.literals)),
  ],
);
