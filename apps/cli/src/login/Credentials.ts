import { homedir } from "node:os";

import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { LoginUnreadable } from "../errors.ts";

export const SavedLogin = Schema.Struct({
  url: Schema.String,
  apiKeyId: Schema.String,
  apiKey: Schema.RedactedFromValue(Schema.String),
});
export type SavedLogin = typeof SavedLogin.Type;

const SavedLoginJson = Schema.fromJsonString(SavedLogin);

/** Who the CLI acts as; `apiKeyId` is none for a key from the environment. */
export interface SignedIn {
  readonly url: URL;
  readonly apiKey: Redacted.Redacted;
  readonly apiKeyId: Option.Option<string>;
}

/**
 * `SBX_URL` and `SBX_API_KEY` when both are set, else what `sbx login` saved in
 * `~/.config/sbx/config.json`, readable only by its owner.
 */
export class Credentials extends Context.Service<Credentials>()("@sbx/cli/login/Credentials", {
  make: Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = path.join(homedir(), ".config", "sbx");
    const file = path.join(directory, "config.json");

    const saved = Effect.gen(function* () {
      if (!(yield* fileSystem.exists(file))) return Option.none<SavedLogin>();
      const text = yield* fileSystem.readFileString(file);
      return Option.some(yield* Schema.decodeEffect(SavedLoginJson)(text));
    }).pipe(Effect.mapError(() => new LoginUnreadable({ path: file })));

    const fromEnvironment = Config.all({
      url: Config.URL("SBX_URL"),
      apiKey: Config.Redacted("SBX_API_KEY"),
    }).pipe(Config.option);

    const current: Effect.Effect<Option.Option<SignedIn>, LoginUnreadable> = Effect.gen(
      function* () {
        const environment = yield* fromEnvironment.pipe(Effect.orDie);
        if (Option.isSome(environment)) {
          return Option.some({ ...environment.value, apiKeyId: Option.none<string>() });
        }
        return Option.map(yield* saved, (savedLogin) => ({
          url: new URL(savedLogin.url),
          apiKey: savedLogin.apiKey,
          apiKeyId: Option.some(savedLogin.apiKeyId),
        }));
      },
    );

    const save = Effect.fn("Credentials.save")(function* (savedLogin: SavedLogin) {
      const text = yield* Schema.encodeEffect(SavedLoginJson)(savedLogin).pipe(Effect.orDie);
      yield* fileSystem.makeDirectory(directory, { recursive: true, mode: 0o700 });
      yield* fileSystem.writeFileString(file, `${text}\n`, { mode: 0o600 });
      // The mode above applies only to a file it creates.
      yield* fileSystem.chmod(file, 0o600);
      return file;
    });

    const forget = fileSystem.remove(file, { force: true });

    return { current, save, forget };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
