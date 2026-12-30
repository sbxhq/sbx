import { Argument, Command } from "effect/cli";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { KeyFromEnvironment, SignInFailed } from "../errors.ts";
import { SbxClient } from "../SbxClient.ts";
import { Credentials } from "./Credentials.ts";
import { Login } from "./Login.ts";

const whoami = Effect.fn("whoami")(function* (sbx: SbxClient["Service"]) {
  const me = yield* sbx.call(sbx.client.account.me());
  return `${me.user.name} (${me.user.email}) in ${me.currentOrganization.name}, on ${sbx.url.origin}`;
});

export const loginCommand = Command.make(
  "login",
  {
    server: Argument.String("server").pipe(
      Argument.withDescription("sbx's address, as you open it in a browser"),
      Argument.withSchema(Schema.URLFromString),
      Argument.optional,
    ),
  },
  Effect.fn("login")(function* ({ server }) {
    const credentials = yield* Credentials;
    const previous = yield* credentials.current;
    const url = Option.orElse(server, () => Option.map(previous, (signedIn) => signedIn.url));
    if (Option.isNone(url)) {
      return yield* new SignInFailed({ reason: "Name the server: sbx login <server URL>" });
    }
    // An agent runs this on every setup, and a new sign-in needs the person each time.
    if (Option.isSome(previous) && previous.value.url.origin === url.value.origin) {
      const signedInAs = yield* whoami(yield* SbxClient.make).pipe(
        Effect.asSome,
        Effect.catchTag("ApiKeyRefused", () => Effect.succeedNone),
      );
      if (Option.isSome(signedInAs)) {
        yield* Console.log(
          `Already signed in as ${signedInAs.value}. To sign in as someone else, run sbx logout first.`,
        );
        return;
      }
    }
    const login = yield* Login;
    const { savedLogin, user, apiKeyName } = yield* login.signIn(url.value);
    const file = yield* credentials.save(savedLogin);
    // A key this machine had before would otherwise stay valid, unused.
    if (Option.isSome(previous) && Option.isSome(previous.value.apiKeyId)) {
      yield* login
        .deleteApiKey(previous.value.url, previous.value.apiKey, previous.value.apiKeyId.value)
        .pipe(Effect.ignore);
    }
    yield* Console.log(
      `Signed in to ${savedLogin.url} as ${user.name} (${user.email}).\n` +
        `The API key "${apiKeyName}" is in ${file}. Settings → Profile lists it, with Revoke.`,
    );
  }),
).pipe(Command.withDescription("Sign the CLI in, approving it in the browser"));

export const logoutCommand = Command.make(
  "logout",
  {},
  Effect.fn("logout")(function* () {
    const credentials = yield* Credentials;
    const signedIn = yield* credentials.current;
    if (Option.isNone(signedIn)) {
      yield* Console.log("Not signed in.");
      return;
    }
    const { url, apiKey, apiKeyId } = signedIn.value;
    if (Option.isNone(apiKeyId)) return yield* new KeyFromEnvironment();
    const deleted = yield* (yield* Login).deleteApiKey(url, apiKey, apiKeyId.value).pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Console.error(`${error.message}\nRevoke the key in Settings → Profile.`).pipe(
          Effect.as(false),
        ),
      ),
    );
    yield* credentials.forget;
    if (deleted) yield* Console.log(`Signed out of ${url.origin}. Its API key is deleted.`);
  }),
).pipe(Command.withDescription("Sign the CLI out and delete its API key"));

export const whoamiCommand = Command.make(
  "whoami",
  {},
  Effect.fn("whoami")(function* () {
    yield* Console.log(yield* whoami(yield* SbxClient));
  }),
).pipe(
  Command.withDescription("Show who the CLI is signed in as"),
  Command.provide(SbxClient.layer),
);
