import {
  type GuideAccount,
  KeyStatuses,
  newId,
  openSettingsOf,
  recipePromptOf,
  recipeSchemaText,
  RepositoryDetails,
  RepositoryId,
  Services,
  servicesGuideOf,
} from "@sbx/contract";
import { describe, expect, it } from "vite-plus/test";

/**
 * Codex cut 3,065 of the recipe prompt's 13,065 tokens out of its middle, and wrote a recipe
 * without them. Claude Code's limit is the smaller one: 30,000 characters.
 */
const LONGEST_OUTPUT = 30_000;
/** A saved recipe is printed inside the prompt, so the prompt leaves room for a long one. */
const SAVED_RECIPE = 6_000;

const organizationUrl = "https://app.getsbx.com/acme";

const choices = Array.from({ length: 40 }, (_, index) => ({
  value: `project-abcdef-${index}`,
  label: `The project numbered ${index}`,
}));

/** Every service connected, each leaving its settings to the recipe: the longest the guide gets. */
const accounts = Object.values(Services).map((serviceId): GuideAccount => ({
  serviceId,
  settings: {},
  keyStatus: KeyStatuses.Accepted,
  accountSettings: [],
  choices: Object.keys(openSettingsOf(serviceId)).map((setting) => ({ setting, choices })),
}));

const repositoryDetails = RepositoryDetails.make({
  id: RepositoryId.make(newId("repository")),
  owner: "acme",
  name: "web",
  defaultBranch: "main",
  githubId: null,
  githubInstallationId: null,
  addedWithPushAccess: true,
  pushAccessLostAt: null,
  private: null,
  connectionId: null,
  previewAccess: "organization",
  pullRequestSandboxes: "off",
  createdAt: new Date(0),
  recipeSavedAt: null,
});

describe("what the CLI prints for a coding agent fits its tool's output limit", () => {
  it("sbx recipe prompt", () => {
    const savedRecipe = {
      dockerfile: "",
      sbxYaml: "x".repeat(SAVED_RECIPE),
      updatedAt: new Date(0),
      updatedByUserId: null,
    };
    expect(
      recipePromptOf(repositoryDetails, savedRecipe, accounts, organizationUrl).length,
    ).toBeLessThan(LONGEST_OUTPUT);
  });

  it("sbx service list", () => {
    expect(servicesGuideOf(Object.values(Services), accounts, organizationUrl).length).toBeLessThan(
      LONGEST_OUTPUT,
    );
  });

  it("sbx recipe schema", () => {
    expect(recipeSchemaText().length).toBeLessThan(LONGEST_OUTPUT);
  });
});
