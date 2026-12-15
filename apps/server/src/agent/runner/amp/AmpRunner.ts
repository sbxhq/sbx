import { SANDBOX_HOME, SANDBOX_USER } from "@sbx/contract";
import * as Redacted from "effect/Redacted";

import { shellQuote } from "../../../connection/provider/shell.ts";
import type { AgentRunner } from "../AgentRunner.ts";

/** Amp's CLI release in sbx's base image; the controllers container pins the same one. */
const AMP_VERSION = "0.0.1796745649-g55d1ec";

/** Its npm package for each platform holds one binary; npm lists the package's SHA-512. */
const AMP_SHA512 = {
  x64: "db7e7e4d054fd7018770d370c911886abea852de1c46a315079bc87b01ac52711e7b82686b7b0f5c30017e8278796892d43c3667592cf74a87e27212f15e1417",
  arm64:
    "1e1bafc0559d816e29c8a7a51a1af00896826a3fc257b94f3dbe5e67f4f75bbd95d7d01810858cd1aff5cfefdabc8772025ca97e470458d70b14267b0e1bdcdb",
};

/** Where an orb's checkout is when the provider's Repository Setup is off. */
const ORB_CHECKOUT = `${SANDBOX_HOME}/workspace/repo`;

/** Amp's orb providers: a provider's token runs one `amp orb provider`, whose jobs are its orbs. */
export const AmpRunner: AgentRunner = {
  name: "Amp",
  keyLabel: "Orb provider token",
  keyHelp:
    "In Amp, open Settings → Orbs, add a provider, and copy its token. Amp shows it only once.",
  keyUrl: "https://ampcode.com/settings/orbs",
  keyRefusal: (key) => {
    // Amp's provider tokens start `aop_`; its access tokens and API keys don't run a provider.
    if (Redacted.value(key).startsWith("aop_")) return undefined;
    return "That isn't an orb provider token: Amp's start with aop_.";
  },
  sessionTypeLabel: "Orb types",
  sessionTypeHelp:
    "In Amp, edit the provider under Settings → Orbs: turn Repository Setup off, and add these as its orb types. A thread on one gets a sandbox of that repository.",
  sessionTypeOf: ({ owner, name }) => `${owner}-${name}`,
  // Amp requires its CLI at /usr/local/bin/amp, and replaces it with its newest when an orb starts.
  installCommand: [
    `case "$(uname -m)" in aarch64) platform=linux-arm64 expected=${AMP_SHA512.arm64} ;; *) platform=linux-x64 expected=${AMP_SHA512.x64} ;; esac`,
    `curl -fsSL -o /tmp/amp.tgz "https://registry.npmjs.org/@ampcode/cli-$platform/-/cli-$platform-${AMP_VERSION}.tgz"`,
    'echo "$expected  /tmp/amp.tgz" | sha512sum -c -',
    "tar -xzf /tmp/amp.tgz -C /tmp package/amp",
    "install -m 755 /tmp/package/amp /usr/local/bin/amp",
    "rm -rf /tmp/amp.tgz /tmp/package",
  ].join(" && "),
  launchOf: ({ token, vendorUrl, checkoutPath, defaultBranch }) => {
    const env: Record<string, string | Redacted.Redacted> = {
      ORB_TOKEN: token,
      // As root, Amp still works in the sandbox user's home, as Amp's own examples set it.
      USER: SANDBOX_USER,
    };
    if (vendorUrl !== null) env.AMP_URL = vendorUrl;
    return {
      prepare: [
        `mkdir -p ${shellQuote(`${SANDBOX_HOME}/workspace`)}`,
        `if [ -e ${shellQuote(ORB_CHECKOUT)} ] && [ ! -L ${shellQuote(ORB_CHECKOUT)} ]; then echo "Amp cloned the repository into ${ORB_CHECKOUT} itself: turn Repository Setup off for this orb provider in Amp, so the agent works in the sandbox's checkout." >&2; exit 1; fi`,
        `ln -sfn ${shellQuote(checkoutPath)} ${shellQuote(ORB_CHECKOUT)}`,
        // Amp asks for `origin/HEAD`, which a clone of one branch may not set.
        `git -C ${shellQuote(checkoutPath)} symbolic-ref -q refs/remotes/origin/HEAD > /dev/null || git -C ${shellQuote(checkoutPath)} remote set-head origin ${shellQuote(defaultBranch)}`,
      ].join("\n"),
      command: "exec amp orb bootstrap",
      env,
    };
  },
};
