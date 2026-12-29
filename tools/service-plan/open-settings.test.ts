import {
  openSettingsOf,
  ServiceId,
  ServiceRecipes,
  settingsLeftOpen,
  settingsWithRecipe,
} from "@sbx/contract";
import * as Result from "effect/Result";
import { describe, expect, it } from "vite-plus/test";

/** Every setting a service lets an account leave open, against an account and a recipe that name it or not. */
const cases = ServiceId.literals.flatMap((serviceId) =>
  Object.entries(openSettingsOf(serviceId)).map(([setting, openSetting]) => {
    const others = Object.fromEntries(
      Object.keys(openSettingsOf(serviceId))
        .filter((other) => other !== setting)
        .map((other) => [other, "other"]),
    );
    const { option, overridesAccount } = openSetting;
    return { serviceId, setting, others, option, overridesAccount };
  }),
);

describe("a setting the account can leave to each recipe", () => {
  it("is named by one of the service's own options", () => {
    for (const { serviceId, option } of cases) {
      expect(Object.keys(ServiceRecipes[serviceId].options.fields)).toContain(option);
    }
    expect(cases.length).toBeGreaterThan(0);
  });

  it("is the recipe's where the account leaves it open, and refused when neither names it", () => {
    for (const { serviceId, setting, option, others } of cases) {
      for (const accountSettings of [others, { ...others, [setting]: "" }]) {
        expect(settingsLeftOpen(serviceId, accountSettings)).toEqual([{ setting, option }]);
        expect(
          settingsWithRecipe(serviceId, accountSettings, { [option]: "recipe's" }).pipe(
            Result.getOrThrow,
          ),
        ).toEqual({ ...others, [setting]: "recipe's" });
        const refused = settingsWithRecipe(serviceId, accountSettings, {});
        expect(Result.isFailure(refused) && refused.failure.setting).toBe(setting);
      }
    }
  });

  it("stays the account's where it picked one, and a recipe can't reach another", () => {
    for (const { serviceId, setting, option, others, overridesAccount } of cases) {
      const picked = { ...others, [setting]: "account's" };
      for (const options of [{}, { [option]: "account's" }]) {
        expect(settingsWithRecipe(serviceId, picked, options).pipe(Result.getOrThrow)).toEqual(
          picked,
        );
      }
      expect(Result.isFailure(settingsWithRecipe(serviceId, picked, { [option]: "another" }))).toBe(
        overridesAccount !== true,
      );
    }
  });
});
