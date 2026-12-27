import * as Fs from "node:fs";
import * as Path from "node:path";
import * as Url from "node:url";

import { describe, expect, it } from "vite-plus/test";

import {
  avoidedTerms,
  type AvoidedTerm,
  says,
  sourceFiles,
  sourceTexts,
  spells,
} from "./ontology.ts";

/**
 * docs/ontology.md gives each thing one word and lists the words that mean the same under
 * _Avoid_; review kept finding them in code anyway (`providerSandboxId`, `RuntimeProvider`,
 * `findCopy`). This reads every list and fails when an identifier or a comment in the apps and
 * packages uses one of its terms.
 *
 * A term of several words names one thing ("provider sandbox id"), so each is checked. Most
 * single words also mean something else in sbx ("account", "build", "image", "copy" to the
 * clipboard), so only those in CHECKED_WORDS are. A term the list limits with a parenthesis
 * ("connection (that word is for providers)", "orb type (except for Amp's own)") is right in its
 * other context, which a search can't tell, so it is left out; "(in code)" doesn't limit it.
 */
const CHECKED_WORDS = ["adapter", "devbox", "BYOC", "vault", "KMS", "repo"];

/** Identifiers a library chose, which sbx's code has to say to call it. */
const LIBRARY_NAMES: Record<string, string> = {
  apiBaseUrl: "distilled's Credentials field",
  apiBaseUrlFor: "distilled's E2B SDK",
  DEFAULT_API_BASE_URL: "distilled's SDKs export it",
  DEFAULT_SPRITES_API_BASE_URL: "distilled's fly-io SDK exports it",
  vmId: "boxd's SDK names a request's VM vmId",
  InputGroupAddon: "a shadcn component",
  inputGroupAddonVariants: "a shadcn component's variants",
  drizzleAdapter: "Better Auth's Drizzle adapter",
  internalAdapter: "Better Auth's context",
  encryptOAuthTokens: "Better Auth's option",
  repo: "GitHub's REST API and webhook payloads",
  repos: "GitHub's REST API",
  Repos: "distilled's GitHub SDK module",
  getRepoInstallation: "distilled's GitHub SDK",
  listReposAccessibleToInstallation: "distilled's GitHub SDK",
  listInstallationReposForAuthenticatedUser: "distilled's GitHub SDK",
};

/** Comments that name a library's own part by its own word. */
const QUOTED_IN_COMMENTS: ReadonlyArray<{ file: string; term: string }> = [
  // Better Auth's Drizzle adapter, which `drizzleAdapter` builds.
  { file: "apps/server/src/auth/Auth.ts", term: "adapter" },
];

const ROOT = Url.fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => Fs.readFileSync(Path.join(ROOT, file), "utf8");
const terms = avoidedTerms(read("docs/ontology.md"));

const isChecked = (avoidedTerm: AvoidedTerm) => {
  if (avoidedTerm.qualifier !== undefined && avoidedTerm.qualifier !== "in code") return false;
  if (/\s/u.test(avoidedTerm.term)) return !avoidedTerm.term.endsWith(" on its own");
  return CHECKED_WORDS.includes(avoidedTerm.term);
};

// Backticks in a comment quote code, which LIBRARY_NAMES covers.
const unquoted = (comment: string) => comment.replaceAll(/`[^`]*`/gu, "");

const directories = ["apps", "packages"].flatMap((parent) =>
  Fs.readdirSync(Path.join(ROOT, parent))
    .map((child) => `${parent}/${child}/src`)
    .filter((directory) => Fs.existsSync(Path.join(ROOT, directory))),
);
const files = directories.flatMap((directory) => sourceFiles(ROOT, directory));

describe("code uses the ontology's words", () => {
  it("finds the _Avoid_ lists", () => {
    expect(terms.map(({ term }) => term)).toContain("provider sandbox id");
    expect(terms.find(({ term }) => term === "repo")?.qualifier).toBe("in code");
  });

  it("checks only words that are on an _Avoid_ list", () => {
    const avoided = new Set(terms.map(({ term }) => term));
    expect(CHECKED_WORDS.filter((word) => !avoided.has(word))).toEqual([]);
  });

  it("names nothing with an avoided term", () => {
    const checkedTerms = terms.filter(isChecked).map(({ term }) => term);
    // An identifier spells the same terms wherever it is.
    const spelledTerms = new Map<string, ReadonlyArray<string>>();
    const termsSpelledBy = (identifier: string) => {
      let spelled = spelledTerms.get(identifier);
      if (spelled === undefined) {
        spelled = checkedTerms.filter((term) => spells(identifier, term));
        spelledTerms.set(identifier, spelled);
      }
      return spelled;
    };
    const uses = files.flatMap((file) =>
      sourceTexts(read(file)).flatMap((sourceText) =>
        checkedTerms.flatMap((term) => {
          if (sourceText.kind === "string") return [];
          if (sourceText.kind === "identifier") {
            if (Object.hasOwn(LIBRARY_NAMES, sourceText.text)) return [];
            if (!termsSpelledBy(sourceText.text).includes(term)) return [];
          }
          if (sourceText.kind === "comment") {
            if (QUOTED_IN_COMMENTS.some((quote) => quote.file === file && quote.term === term)) {
              return [];
            }
            if (!says(unquoted(sourceText.text), term)) return [];
          }
          return [`${file}:${sourceText.line}: ${sourceText.text.trim().slice(0, 60)} ("${term}")`];
        }),
      ),
    );
    expect(uses).toEqual([]);
  });

  it("spells a term in camelCase, PascalCase, snake_case and plural", () => {
    expect(spells("providerSandboxId", "provider sandbox id")).toBe(true);
    expect(spells("PROVIDER_SANDBOX_IDS", "provider sandbox id")).toBe(true);
    expect(spells("RuntimeProvider", "runtime provider")).toBe(true);
    expect(spells("OAuthTokens", "OAuth token")).toBe(true);
    expect(spells("subKeys", "sub-keys")).toBe(true);
    expect(spells("repoId", "repo")).toBe(true);
    expect(spells("repository", "repo")).toBe(false);
    expect(spells("externalId", "VM id")).toBe(false);
  });

  it("finds a term said in prose, and not inside another word", () => {
    expect(says("One adapter per provider", "adapter")).toBe(true);
    expect(says("the provider-sandbox ids", "provider sandbox id")).toBe(true);
    expect(says("a repository", "repo")).toBe(false);
  });

  it("tells identifiers, comments and strings apart", () => {
    const texts = sourceTexts(
      "const vmId = `a ${b} \"c\"`; // a comment\n/* block */ const d = /'/u;\nconst e = 'f';\n",
    );
    expect(texts.map(({ kind, text, line }) => `${line} ${kind} ${text}`)).toEqual([
      "1 identifier const",
      "1 identifier vmId",
      "1 string a ",
      "1 identifier b",
      '1 string  "c"',
      "1 comment // a comment",
      "2 comment /* block */",
      "2 identifier const",
      "2 identifier d",
      "3 identifier const",
      "3 identifier e",
      "3 string 'f'",
    ]);
  });
});
