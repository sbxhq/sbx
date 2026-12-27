/**
 * This oracle owns how a preview's host names its sandbox and preview: `previewUrlOf` builds the
 * address, and the `Host` of a request comes back through `previewLabelOf` and `previewTargetOf`
 * (`apps/server/src/preview/previewAddress.ts`), which `workerHttp.ts`, the access check and the
 * preview all read.
 *
 * ```ts
 * previewUrlOf(https://preview.test, { sandboxId, name: "web" })   // → https://web-<26 characters of the id>.preview.test
 * previewLabelOf(https://preview.test, "WEB-<id>.Preview.Test")      // → "web-<id>"
 * previewTargetOf("web-<id>")                                         // → { sandboxId, name: "web" }
 * previewLabelOf(https://preview.test, "a.web-<id>.preview.test")    // → none: one label only
 * ```
 *
 * A name may itself end in a dash or hold one (`a-`, `api-v2`), and the id is joined to it with
 * another, so `a--<id>` must still read as the preview `a-`: the label is split by the id's fixed
 * length, never at a dash. And a host is a host whatever its case (RFC 9110 §4.2.3, RFC 4343).
 *
 * The parts: the preview domain (`SBX_PREVIEW_URL`'s host, its port included), the label (one DNS
 * label under it), and the target (the recipe's preview name and the sandbox id without `sandbox_`,
 * which a label of at most 63 characters holds, since a name has at most 36).
 *
 * For every preview domain, sandbox id and preview name the recipe allows, the host of
 * `previewUrlOf` read back through `previewLabelOf` and `previewTargetOf`, in any letter case, is the
 * same sandbox and name, so no two previews share a host (docs/design.md, "Addresses"). For every
 * host, `previewLabelOf` is the one label before `.<preview domain>`, lowercased, and none for any
 * other host; and for every label, `previewTargetOf` is a target exactly when the label is a preview
 * name, a dash and the 26 characters of a sandbox id.
 *
 * The model is a pair of regular expressions written from the contract's rules for a preview name
 * (`[a-z][a-z0-9-]{0,35}`) and a TypeID's suffix (26 lowercase Crockford base32 characters, the
 * first at most 7), and plain string handling of hosts. Histories are generated ids and names,
 * preview URLs with and without a port, and hosts made from a real preview host by changing its
 * case, adding or removing labels, a trailing dot, a port, or characters.
 *
 * Limits: a host with the default port written out (`:443`) or a trailing dot is not a preview's
 * host here, though RFC 9110 §4.2.3 makes it the same origin; this oracle pins that reading. IDN
 * hosts are not generated.
 */
import { SandboxId } from "@sbx/contract";
import { differs, oracleProperty, pass, type Observation } from "@tanstack/oracles";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as fc from "fast-check";

import { loadedOrCrash } from "./loadedOrCrash.ts";

const NAME = /^[a-z][a-z0-9-]{0,35}$/u;
const ID_SUFFIX = /^[0-7][0-9a-hjkmnp-tv-z]{25}$/u;
const SUFFIX_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

const NAME_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789-";
// A name and an id are kept as their first character and the rest, so a constructed history is a
// value the arbitrary can take back and shrink.
const nameHead = fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz".split(""));
const nameTail = fc.string({ unit: fc.constantFrom(...NAME_ALPHABET.split("")), maxLength: 35 });
const idHead = fc.constantFrom(..."01234567".split(""));
const idTail = fc.string({
  unit: fc.constantFrom(...SUFFIX_ALPHABET.split("")),
  minLength: 25,
  maxLength: 25,
});
const previewUrl = fc.constantFrom(
  "https://preview.test",
  "http://localhost:8080",
  "https://previews.sbx.example.com",
);

/** How a host is changed from a preview's own, to reach the hosts around it. */
const HOST_CHANGES = [
  "as it is",
  "upper case",
  "mixed case",
  "trailing dot",
  "default port",
  "another port",
  "extra label in front",
  "the domain alone",
  "a dot in front",
  "domain glued on",
  "another domain",
  "underscore for the dash",
  "id one character short",
  "id one character long",
  "id in upper case",
  "id outside base32",
  "empty name",
  "name starting with a digit",
] as const;
type HostChange = (typeof HOST_CHANGES)[number];

const addressHistories = fc.record({
  previewUrl,
  name: fc.tuple(nameHead, nameTail),
  idSuffix: fc.tuple(idHead, idTail),
  otherName: fc.tuple(nameHead, nameTail),
  otherIdSuffix: fc.tuple(idHead, idTail),
  change: fc.constantFrom(...HOST_CHANGES),
});
type AddressHistory = typeof addressHistories extends fc.Arbitrary<infer History> ? History : never;

// ---------------------------------------------------------------------------------------------
// The model.

const sandboxIdOf = (suffix: string) => `sandbox_${suffix}`;

const joined = ([head, tail]: readonly [string, string]) => `${head}${tail}`;

/** Every other character in capitals. */
const flipCase = (text: string) =>
  text
    .split("")
    .map((character, index) => {
      if (index % 2 === 0) return character.toUpperCase();
      return character;
    })
    .join("");

/** The host a history asks about, made from the preview's own. */
const hostOf = (addressHistory: AddressHistory): string => {
  const domain = new URL(addressHistory.previewUrl).host;
  const label = `${joined(addressHistory.name)}-${joined(addressHistory.idSuffix)}`;
  const byChange: Record<HostChange, string> = {
    "as it is": `${label}.${domain}`,
    "upper case": `${label}.${domain}`.toUpperCase(),
    "mixed case": flipCase(`${label}.${domain}`),
    "trailing dot": `${label}.${domain}.`,
    "default port": `${label}.${domain}:443`,
    "another port": `${label}.${domain}:9`,
    "extra label in front": `a.${label}.${domain}`,
    "the domain alone": domain,
    "a dot in front": `.${domain}`,
    "domain glued on": `${label}${domain}`,
    "another domain": `${label}.elsewhere.test`,
    "underscore for the dash": `${joined(addressHistory.name)}_${joined(addressHistory.idSuffix)}.${domain}`,
    "id one character short": `${joined(addressHistory.name)}-${joined(addressHistory.idSuffix).slice(1)}.${domain}`,
    "id one character long": `${label}0.${domain}`,
    "id in upper case": `${joined(addressHistory.name)}-${joined(addressHistory.idSuffix).toUpperCase()}.${domain}`,
    "id outside base32": `${joined(addressHistory.name)}-${joined(addressHistory.idSuffix).slice(0, -1)}u.${domain}`,
    "empty name": `-${joined(addressHistory.idSuffix)}.${domain}`,
    "name starting with a digit": `9${label}.${domain}`,
  };
  return byChange[addressHistory.change];
};

/** One label before `.<domain>`, lowercased (DNS names have no case, RFC 4343). */
const expectedLabelOf = (domain: string, host: string): string | null => {
  const lowercaseHost = host.toLowerCase();
  const suffix = `.${domain.toLowerCase()}`;
  if (!lowercaseHost.endsWith(suffix)) return null;
  const label = lowercaseHost.slice(0, lowercaseHost.length - suffix.length);
  if (label === "" || label.includes(".")) return null;
  return label;
};

/** The id is the label's last 26 characters, so the name may hold any dash. */
const expectedTargetOf = (label: string) => {
  const name = label.slice(0, -27);
  const suffix = label.slice(-26);
  if (label.at(-27) !== "-" || !NAME.test(name) || !ID_SUFFIX.test(suffix)) return null;
  return { sandboxId: sandboxIdOf(suffix), name };
};

type Expected = {
  readonly roundTrip: { readonly label: string; readonly target: object };
  readonly host: { readonly label: string | null; readonly target: object | null };
  readonly distinct: boolean;
  readonly states: ReadonlyArray<string>;
};

const model = (addressHistory: AddressHistory): Expected => {
  const states = new Set<string>();
  const domain = new URL(addressHistory.previewUrl).host;
  const label = expectedLabelOf(domain, hostOf(addressHistory));
  let target = null;
  if (label !== null) target = expectedTargetOf(label);
  if (target !== null) states.add("a host that names a preview");
  else states.add("a host that names none");
  if (joined(addressHistory.name).endsWith("-")) states.add("a name ending in a dash");
  if (joined(addressHistory.name).length === 36) states.add("a name of 36 characters");
  if (new URL(addressHistory.previewUrl).port !== "") states.add("a preview domain with a port");
  if (addressHistory.change !== "as it is" && target !== null)
    states.add("a changed host that still names it");
  return {
    roundTrip: {
      label: `${joined(addressHistory.name)}-${joined(addressHistory.idSuffix)}`,
      target: {
        sandboxId: sandboxIdOf(joined(addressHistory.idSuffix)),
        name: joined(addressHistory.name),
      },
    },
    host: { label, target },
    distinct:
      joined(addressHistory.name) !== joined(addressHistory.otherName) ||
      joined(addressHistory.idSuffix) !== joined(addressHistory.otherIdSuffix),
    states: [...states],
  };
};

// ---------------------------------------------------------------------------------------------
// The driver: the real functions, on a real sandbox id's shape.

const decodeSandboxId = Schema.decodeUnknownSync(SandboxId);

/** What a call gave, or the error it threw: a mutant that crashes is an observation the check rejects. */
const outcomeOf = <A>(compute: () => A) => {
  try {
    return compute();
  } catch (error) {
    return { crashed: String(error) };
  }
};

const driver = async (
  addressHistory: AddressHistory,
  observe: (checkpoint: string, value: unknown) => void,
) => {
  const loaded = await loadedOrCrash(() => import("@sbx/server/preview/previewAddress"));
  if ("crashed" in loaded) {
    for (const checkpoint of ["round trip", "distinct", "host"]) observe(checkpoint, loaded);
    return;
  }
  const { previewLabelOf, previewTargetOf, previewUrlOf } = loaded.modules;
  const urlOf = (url: string, suffix: string, name: string) =>
    previewUrlOf(new URL(url), { sandboxId: decodeSandboxId(sandboxIdOf(suffix)), name });
  const url = new URL(addressHistory.previewUrl);
  const ownUrl = outcomeOf(() =>
    urlOf(addressHistory.previewUrl, joined(addressHistory.idSuffix), joined(addressHistory.name)),
  );
  observe(
    "round trip",
    outcomeOf(() => {
      if (typeof ownUrl !== "string") return ownUrl;
      const ownLabel = previewLabelOf(url, flipCase(new URL(ownUrl).host));
      return {
        label: Option.getOrNull(ownLabel),
        target: Option.getOrNull(Option.flatMap(ownLabel, previewTargetOf)),
      };
    }),
  );
  const otherUrl = outcomeOf(() =>
    urlOf(
      addressHistory.previewUrl,
      joined(addressHistory.otherIdSuffix),
      joined(addressHistory.otherName),
    ),
  );
  observe("distinct", typeof ownUrl === "string" && ownUrl !== otherUrl);
  observe(
    "host",
    outcomeOf(() => {
      const label = previewLabelOf(url, hostOf(addressHistory));
      return {
        label: Option.getOrNull(label),
        target: Option.getOrNull(Option.flatMap(label, previewTargetOf)),
      };
    }),
  );
};

const observed = (observations: ReadonlyArray<Observation>, checkpoint: string) =>
  observations.find((observation) => observation.checkpoint === checkpoint)?.value;

const withChange =
  (hostChange: HostChange) =>
  (generatedAddressHistory: AddressHistory): AddressHistory => ({
    ...generatedAddressHistory,
    change: hostChange,
  });

const constructed = [
  ...HOST_CHANGES.map((hostChange) => ({
    name: `a host: ${hostChange}`,
    enters: [],
    build: withChange(hostChange),
  })),
  {
    name: "a name ending in a dash",
    enters: ["a name ending in a dash", "a host that names a preview"],
    build: (generatedAddressHistory: AddressHistory): AddressHistory => ({
      ...generatedAddressHistory,
      name: ["a", "-"],
      change: "as it is",
    }),
  },
  {
    name: "a name of 36 characters",
    enters: ["a name of 36 characters", "a changed host that still names it"],
    build: (generatedAddressHistory: AddressHistory): AddressHistory => ({
      ...generatedAddressHistory,
      name: ["x", `${"-9".repeat(17)}z`],
      change: "upper case",
    }),
  },
  {
    name: "a preview domain with a port",
    enters: ["a preview domain with a port", "a host that names none"],
    build: (generatedAddressHistory: AddressHistory): AddressHistory => ({
      ...generatedAddressHistory,
      previewUrl: "http://localhost:8080",
      change: "another port",
    }),
  },
  {
    name: "two previews that differ only in the name's last dash",
    enters: ["a host that names a preview"],
    build: (generatedAddressHistory: AddressHistory): AddressHistory => ({
      ...generatedAddressHistory,
      name: ["a", "-"],
      otherName: ["a", ""],
      otherIdSuffix: generatedAddressHistory.idSuffix,
      change: "as it is",
    }),
  },
];

const histories = {
  arbitrary: addressHistories,
  states: [
    "a host that names a preview",
    "a host that names none",
    "a name ending in a dash",
    "a name of 36 characters",
    "a preview domain with a port",
    "a changed host that still names it",
  ],
  runs: 200,
  fixedSeeds: [1],
  constructed,
};

oracleProperty({
  id: "preview/address-round-trip",
  owns: [
    "apps/server/src/preview/previewAddress.ts#previewUrlOf",
    "apps/server/src/preview/previewAddress.ts#previewLabelOf",
    "apps/server/src/preview/previewAddress.ts#previewTargetOf",
  ],
  law: {
    statement:
      "For every preview domain, sandbox id and preview name, the host of previewUrlOf, in any letter case, read back through previewLabelOf and previewTargetOf is the same sandbox and name, and two different previews never share an address.",
    authority:
      "docs/design.md, \"Addresses\" (a preview's host is one label under the preview domain, <name>-<id>; the address stays the same through pause, resume, restart and a replaced VM, and ends with the sandbox); previewAddress.ts (a preview host's label: <name>-<id>); RFC 4343 (DNS names are compared without case).",
    limits: "IDN preview domains are not generated.",
  },
  histories,
  model: (addressHistory) => model(addressHistory),
  reached: (_addressHistory, _trace, expected) => expected.states,
  driver,
  check: (_addressHistory, observations, expected) =>
    differs("round trip", "round trip", observed(observations, "round trip"), expected.roundTrip) ??
    differs("distinct", "round trip", observed(observations, "distinct"), expected.distinct) ??
    pass,
  calibrations: [
    {
      name: "a name cut at its last dash",
      law: "round trip",
      history: { constructed: "a name ending in a dash" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "round trip") return observation;
          return { ...observation, value: { label: "a--x", target: { name: "a" } } };
        }),
    },
  ],
});

oracleProperty({
  id: "preview/host-names-preview",
  owns: [
    "apps/server/src/preview/previewAddress.ts#previewLabelOf",
    "apps/server/src/preview/previewAddress.ts#previewTargetOf",
  ],
  law: {
    statement:
      "For every host, previewLabelOf is the one DNS label before .<preview domain> (its port included), lowercased, and none for any other host; for every label, previewTargetOf is a target exactly when the label is a preview name ([a-z][a-z0-9-]{0,35}), a dash and the 26 characters of a sandbox id, split at the id's length.",
    authority:
      'docs/design.md, "Addresses" (one label under the preview domain; <id> is the sandbox id without sandbox_: 26 lowercase base32 characters; a preview\'s name is limited to 36) and "What a request does" (workerHttp.ts sends a preview host\'s requests to its own router, by Host); packages/contract/src/repository/recipe.ts (PreviewName); the TypeID spec (a suffix of 26 Crockford base32 characters whose first is at most 7); RFC 4343.',
    limits:
      "A host with the default port written out or a trailing dot names no preview here, though RFC 9110 §4.2.3 makes it the same origin.",
  },
  histories,
  model: (addressHistory) => model(addressHistory),
  reached: (_addressHistory, _trace, expected) => expected.states,
  driver,
  check: (_addressHistory, observations, expected) =>
    differs("host", "host names a preview", observed(observations, "host"), expected.host) ?? pass,
  calibrations: [
    {
      name: "a host of two labels read as a preview",
      law: "host names a preview",
      history: { constructed: "a host: extra label in front" },
      corrupt: (trace) =>
        trace.map((observation) => {
          if (observation.checkpoint !== "host") return observation;
          return { ...observation, value: { label: "a", target: null } };
        }),
    },
  ],
});
