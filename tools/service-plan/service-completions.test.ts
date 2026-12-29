import {
  checkRecipe,
  openSettingsOf,
  recipeServiceLocations,
  ServiceId,
  ServiceRecipes,
} from "@sbx/contract";
import { describe, expect, it } from "vite-plus/test";

import type { RecipeServiceContext } from "@sbx/web/repositories/service-account-notes";
import { serviceCompletions } from "@sbx/web/repositories/service-completions";

const CURSOR = "▮";

const accountOf = (serviceId: ServiceId): RecipeServiceContext["accounts"][number] => {
  const settings = Object.keys(openSettingsOf(serviceId));
  return {
    serviceId,
    keyStatus: "accepted",
    settings: {},
    accountSettings: settings.map((name) => ({ name, label: name })),
    choices: settings.map((setting, index) => ({
      setting,
      within: Object.fromEntries(settings.slice(0, index).map((other) => [other, `${other}-1`])),
      choices: [
        { value: `${setting}-1`, label: `My ${setting}` },
        { value: `${setting}-2`, label: `Other ${setting}` },
      ],
    })),
  };
};

const everyAccount: RecipeServiceContext = {
  offeredServices: ServiceId.literals.map((id) => ({ id, name: id })),
  accounts: ServiceId.literals.map(accountOf),
};

const itemsAt = (marked: string, context = everyAccount) => {
  const before = marked.slice(0, marked.indexOf(CURSOR)).split("\n");
  const cursor = { line: before.length - 1, character: before.at(-1)?.length ?? 0 };
  return serviceCompletions(marked.replace(CURSOR, ""), cursor, context);
};

const labelsAt = (marked: string, context = everyAccount) =>
  itemsAt(marked, context)?.map(({ label }) => label);

/** The text with a completion taken, as the editor writes it: later lines at the line's indent. */
const take = (marked: string, label: string) => {
  const textEdit = itemsAt(marked)?.find(
    (completionItem) => completionItem.label === label,
  )?.textEdit;
  if (textEdit === undefined || !("range" in textEdit)) throw new Error(`No ${label} at ${marked}`);
  const at = marked.indexOf(CURSOR);
  const typed = textEdit.range.end.character - textEdit.range.start.character;
  const line = marked.slice(marked.lastIndexOf("\n", at) + 1, at);
  const indent = " ".repeat(line.length - line.trimStart().length);
  const insertedText = textEdit.newText.replaceAll("\n", `\n${indent}`).replace("$1", CURSOR);
  return marked.slice(0, at - typed) + insertedText + marked.slice(at + CURSOR.length);
};

describe("completions under services:", () => {
  it("add any service whole, naming what its account leaves open, as a recipe sbx accepts", () => {
    for (const serviceId of ServiceId.literals) {
      for (const start of [
        `services:\n  ${CURSOR}\n`,
        `services:\n  d${CURSOR}\n`,
        `services:\n  app:\n    s${CURSOR}\n`,
        `services:\n  app:\n    service: ${CURSOR}\n`,
      ]) {
        let sbxYaml = take(start, serviceId);
        const [firstSetting] = Object.values(openSettingsOf(serviceId));
        if (firstSetting !== undefined) {
          const [setting] = Object.keys(openSettingsOf(serviceId));
          sbxYaml = take(sbxYaml, `My ${setting}`);
          expect(sbxYaml).toContain(`${firstSetting.option}: ${setting}-1`);
        }
        // The rest are the person's to fill in: a list's names, OpenRouter's limit, an environment.
        const filled = sbxYaml
          .replace(`[${CURSOR}]`, "[docs]")
          .replace(CURSOR, "1")
          .replaceAll(/\$\d/gu, "dev");
        expect(checkRecipe({ dockerfile: "FROM sbx\n", sbxYaml: filled })).toEqual([]);
      }
    }
  });

  it("list a dependent setting for the project the recipe names, by name or by id", () => {
    for (const serviceId of ServiceId.literals) {
      const [first, second] = Object.entries(openSettingsOf(serviceId));
      if (first === undefined || second === undefined) continue;
      const entry = (project: string) =>
        `services:\n  app:\n    with:\n      ${first[1].option}: ${project}\n      ${second[1].option}: my-${CURSOR}\n    service: ${serviceId}\n`;
      expect(labelsAt(entry(`${first[0]}-1`))).toEqual([`My ${second[0]}`, `Other ${second[0]}`]);
      expect(labelsAt(entry("unknown"))).toBeUndefined();
    }
  });

  it("read the project a recipe names while its environment is still empty", () => {
    const sbxYaml =
      "services:\n  secrets:\n    service: doppler\n    with:\n      project: web\n      environment: \n  ai:\n    service: openrouter\n    with:\n      limit: \n";
    expect(recipeServiceLocations(sbxYaml)).toMatchObject([
      { name: "secrets", serviceId: "doppler", options: { project: "web" } },
    ]);
  });

  it("leave out options already insertedText and ones the account picked", () => {
    for (const serviceId of ServiceId.literals) {
      const options = Object.keys(ServiceRecipes[serviceId].options.fields);
      const marked = `services:\n  app:\n    service: ${serviceId}\n    with:\n      ${CURSOR}\n`;
      expect(labelsAt(marked)).toEqual(options);
      const settings = Object.fromEntries(
        Object.keys(openSettingsOf(serviceId)).map((setting) => [setting, "picked"]),
      );
      const picked = { ...everyAccount, accounts: [{ ...accountOf(serviceId), settings }] };
      const refused = Object.values(openSettingsOf(serviceId))
        .filter(({ overridesAccount }) => overridesAccount !== true)
        .map(({ option }) => option);
      expect(labelsAt(marked, picked)).toEqual(options.filter((each) => !refused.includes(each)));
    }
  });

  it("give a second database a name of its own, and stay out of other keys", () => {
    expect(take(`services:\n  db:\n    service: turso\n  ${CURSOR}\n`, "turso")).toContain(
      "\n  db-2:\n    service: turso",
    );
    for (const elsewhere of [CURSOR, `processes:\n  ${CURSOR}`, `env:\n  A: ${CURSOR}`]) {
      expect(itemsAt(elsewhere)).toBeUndefined();
    }
  });
});
