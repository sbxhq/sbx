import {
  type ServiceId,
  ServiceRecipes,
  openSettingsOf,
  recipeOptionsOf,
  settingsLeftOpen,
} from "@sbx/contract";
import { type CompletionItem, CompletionItemKind, InsertTextFormat } from "vscode-languageserver";

import type { RecipeServiceContext } from "./service-account-notes.ts";

// Completions under `services:`, for every service alike: from what its recipe definition says and
// what the organization's account at it leaves open. The YAML is read by indentation, since it is
// unfinished while someone types.

type Cursor = { readonly line: number; readonly character: number };

/** `key: value` on a line, each as far as it is typed. */
const KEY_LINE = /^\s*([A-Za-z0-9_-]+):\s*(?:#.*)?$/u;
const VALUE_LINE = /^\s*([A-Za-z0-9_-]+):\s+([^\s#]*)/u;
const VALUE_TYPED = /^\s*([A-Za-z0-9_-]+):\s+([^\s#]*)$/u;
const KEY_TYPED = /^\s*([A-Za-z0-9_-]*)$/u;

const indentOf = (line: string) => line.length - line.trimStart().length;
const isContent = (line: string) => line.trim() !== "" && !line.trimStart().startsWith("#");

/** The keys the cursor's line sits under, the outermost first, each with its line. */
const parentsOf = (lines: ReadonlyArray<string>, cursor: Cursor) => {
  const parents: Array<{ readonly key: string; readonly line: number }> = [];
  const typed = (lines[cursor.line] ?? "").slice(0, cursor.character);
  let indent = indentOf(typed);
  for (let line = cursor.line - 1; line >= 0 && indent > 0; line -= 1) {
    const text = lines[line] ?? "";
    if (!isContent(text) || indentOf(text) >= indent) continue;
    const key = KEY_LINE.exec(text)?.[1];
    if (key === undefined) return [];
    indent = indentOf(text);
    parents.unshift({ key, line });
  }
  return parents;
};

/** The keys writtenOptions right under a line, with their values, leaving out the line being typed. */
const childrenOf = (lines: ReadonlyArray<string>, parentLine: number, cursor: Cursor) => {
  const parentIndent = indentOf(lines[parentLine] ?? "");
  const children = new Map<string, string>();
  let childIndent: number | undefined;
  for (const [line, text] of lines.entries()) {
    if (line <= parentLine || !isContent(text)) continue;
    if (indentOf(text) <= parentIndent) break;
    childIndent ??= indentOf(text);
    if (line === cursor.line || indentOf(text) !== childIndent) continue;
    const key = KEY_LINE.exec(text)?.[1];
    if (key !== undefined) children.set(key, "");
    const [, valueKey, value] = VALUE_LINE.exec(text) ?? [];
    if (valueKey !== undefined) children.set(valueKey, value ?? "");
  }
  return children;
};

type RecipeAccount = RecipeServiceContext["accounts"][number];

/** The options a service can't start without: its own required ones and what the account leaves open. */
const neededOptionsOf = (serviceId: ServiceId, account: RecipeAccount | undefined) => {
  const needed = recipeOptionsOf(serviceId)
    .filter(({ required }) => required)
    .map(({ option }) => option);
  if (account === undefined) return needed;
  return [...settingsLeftOpen(serviceId, account.settings).map(({ option }) => option), ...needed];
};

/** `with:` and the needed options, the cursor on the first one's value; none when none is needed. */
const withLinesOf = (serviceId: ServiceId, account: RecipeAccount | undefined) => {
  const options = recipeOptionsOf(serviceId);
  const optionLines = neededOptionsOf(serviceId, account).map((option, index) => {
    let value = `$${index + 1}`;
    if (options.find((each) => each.option === option)?.isList === true) value = `[${value}]`;
    return `  ${option}: ${value}`;
  });
  if (optionLines.length === 0) return [];
  return ["with:", ...optionLines];
};

const NAMES_BY_KIND = {
  database: "db",
  cache: "cache",
  storage: "storage",
  search: "search",
  ai: "ai",
  analytics: "analytics",
  secrets: "secrets",
} as const;

const unusedNameOf = (serviceId: ServiceId, names: ReadonlySet<string>) => {
  const name = NAMES_BY_KIND[ServiceRecipes[serviceId].kind];
  let unused: string = name;
  for (let count = 2; names.has(unused); count += 1) unused = `${name}-${count}`;
  return unused;
};

const stateOf = (account: RecipeAccount | undefined) => {
  if (account === undefined) return "not connected";
  return "connected";
};

const optionDetail = (needed: boolean) => {
  if (needed) return "needed";
  return "optional";
};

/** An item in place of what is typed so far, which may hold dashes a word doesn't. */
const itemOf = (
  shown: Pick<CompletionItem, "label" | "detail" | "documentation" | "filterText" | "sortText">,
  newText: string,
  cursor: Cursor,
  typed: string,
): CompletionItem => ({
  ...shown,
  kind: CompletionItemKind.Value,
  insertTextFormat: InsertTextFormat.Snippet,
  textEdit: {
    range: { start: { ...cursor, character: cursor.character - typed.length }, end: cursor },
    newText,
  },
});

/** Every offered service, connected ones first, writtenOptions as `linesOf` says. */
const serviceItems = (
  recipeServiceContext: RecipeServiceContext,
  linesOf: (serviceId: ServiceId, account: RecipeAccount | undefined) => ReadonlyArray<string>,
  cursor: Cursor,
  typed: string,
) =>
  recipeServiceContext.offeredServices.map(({ id, name }) => {
    const account = recipeServiceContext.accounts.find(({ serviceId }) => serviceId === id);
    const { kind, summary } = ServiceRecipes[id];
    const state = stateOf(account);
    return itemOf(
      {
        label: id,
        detail: state,
        documentation: summary,
        filterText: `${id} ${name} ${NAMES_BY_KIND[kind]} ${kind} service`,
        sortText: `${state} ${id}`,
      },
      linesOf(id, account).join("\n"),
      cursor,
      typed,
    );
  });

/** What the account's key reaches for the setting this option names. */
const choiceItems = (
  recipeAccount: RecipeAccount,
  option: string,
  writtenOptions: ReadonlyMap<string, string>,
  cursor: Cursor,
  typed: string,
) => {
  const openSettings = Object.entries(openSettingsOf(recipeAccount.serviceId));
  const setting = openSettings.find(([, openSetting]) => openSetting.option === option)?.[0];
  const listed = recipeAccount.choices.find(
    (settingChoices) =>
      settingChoices.setting === setting &&
      Object.entries(settingChoices.within).every(
        ([other, value]) =>
          writtenOptions.get(openSettingsOf(recipeAccount.serviceId)[other]?.option ?? "") ===
          value,
      ),
  );
  return listed?.choices.map(({ value, label }) => {
    let detail: string | undefined;
    if (label !== value) detail = value;
    // A snippet reads `$` and `}` as its own, so the value is escaped.
    return itemOf(
      { label, ...(detail !== undefined && { detail }), filterText: `${label} ${value}` },
      value.replace(/[$}\\]/gu, String.raw`\$&`),
      cursor,
      typed,
    );
  });
};

const optionItems = (
  serviceId: ServiceId,
  account: RecipeAccount | undefined,
  writtenOptions: ReadonlyMap<string, string>,
  cursor: Cursor,
  typed: string,
) => {
  const needed = neededOptionsOf(serviceId, account);
  // An account that picked a project refuses a recipe that names one, so it isn't offered.
  const pickedOptions = Object.entries(openSettingsOf(serviceId))
    .filter(
      ([, { option, overridesAccount }]) =>
        account !== undefined && overridesAccount !== true && !needed.includes(option),
    )
    .map(([, { option }]) => option);
  return recipeOptionsOf(serviceId)
    .filter(({ option }) => !writtenOptions.has(option) && !pickedOptions.includes(option))
    .map(({ option, description }) => {
      const isNeeded = needed.includes(option);
      const detail = optionDetail(isNeeded);
      return itemOf(
        {
          label: option,
          detail,
          sortText: `${detail} ${option}`,
          ...(description !== undefined && { documentation: description }),
        },
        `${option}: `,
        cursor,
        typed,
      );
    });
};

/** Completions for the cursor's place under `services:`; undefined where the schema's own do. */
export const serviceCompletions = (
  sbxYaml: string,
  cursor: Cursor,
  recipeServiceContext: RecipeServiceContext,
): ReadonlyArray<CompletionItem> | undefined => {
  const lines = sbxYaml.split("\n");
  const linePrefix = (lines[cursor.line] ?? "").slice(0, cursor.character);
  const [services, service, options, ...deeper] = parentsOf(lines, cursor);
  if (services?.key !== "services" || deeper.length > 0) return undefined;
  const keyTyped = KEY_TYPED.exec(linePrefix)?.[1];
  const [, valueKey, valueTyped = ""] = VALUE_TYPED.exec(linePrefix) ?? [];

  if (service === undefined) {
    if (keyTyped === undefined) return undefined;
    const names = new Set(childrenOf(lines, services.line, cursor).keys());
    return serviceItems(
      recipeServiceContext,
      (serviceId, account) => [
        `${unusedNameOf(serviceId, names)}:`,
        ...[`service: ${serviceId}`, ...withLinesOf(serviceId, account)].map((line) => `  ${line}`),
      ],
      cursor,
      keyTyped,
    );
  }

  const fields = childrenOf(lines, service.line, cursor);
  const withLinesUnlessWritten = (serviceId: ServiceId, account: RecipeAccount | undefined) => {
    if (fields.has("with")) return [];
    return withLinesOf(serviceId, account);
  };
  if (options === undefined) {
    if (valueKey === "service") {
      return serviceItems(
        recipeServiceContext,
        (serviceId, account) => [serviceId, ...withLinesUnlessWritten(serviceId, account)],
        cursor,
        valueTyped,
      );
    }
    if (keyTyped === undefined || fields.has("service")) return undefined;
    return serviceItems(
      recipeServiceContext,
      (serviceId, account) => [
        `service: ${serviceId}`,
        ...withLinesUnlessWritten(serviceId, account),
      ],
      cursor,
      keyTyped,
    );
  }

  const serviceId = recipeServiceContext.offeredServices.find(
    ({ id }) => id === fields.get("service"),
  )?.id;
  if (options.key !== "with" || serviceId === undefined) return undefined;
  const account = recipeServiceContext.accounts.find((each) => each.serviceId === serviceId);
  const writtenOptions = childrenOf(lines, options.line, cursor);
  if (keyTyped !== undefined)
    return optionItems(serviceId, account, writtenOptions, cursor, keyTyped);
  if (valueKey === undefined || account === undefined) return undefined;
  return choiceItems(account, valueKey, writtenOptions, cursor, valueTyped);
};
