import { DockerfileParser, Env, Run } from "dockerfile-ast";
import * as Effect from "effect/Effect";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import { isNode, LineCounter, parseDocument } from "yaml";

import { SBX_PORTS, SBX_PORTS_IN_WORDS } from "../sandbox/vm.ts";
import { RecipeService, ServiceId, serviceIdList, ServiceRecipes } from "../service/fields.ts";

/** A recipe's two files, as the person or agent wrote them. */
export const RecipeFiles = Schema.Struct({
  dockerfile: Schema.String,
  sbxYaml: Schema.String,
});
export type RecipeFiles = typeof RecipeFiles.Type;

export const RecipeFileNames = { Dockerfile: "Dockerfile", SbxYaml: "sbx.yaml" } as const;

export const RecipeFileName = Schema.Literals(Object.values(RecipeFileNames));
export type RecipeFileName = typeof RecipeFileName.Type;

/** One problem in a recipe, on a line of one of its files (1 for the whole file). */
export const RecipeIssue = Schema.Struct({
  file: RecipeFileName,
  line: Schema.Int,
  message: Schema.String,
});
export type RecipeIssue = typeof RecipeIssue.Type;

const NAME_RULE = "Use lowercase letters, digits and dashes";
const Name = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,62}$/u, { message: NAME_RULE }),
);
/**
 * A port's name, which is its preview's: with the sandbox's id it makes one host label, which has
 * at most 63 characters.
 */
const PREVIEW_NAME_RULE = "Use lowercase letters, digits and dashes, at most 36 characters";
export const PreviewName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9-]{0,35}$/u, { message: PREVIEW_NAME_RULE }),
);
/** The maps keyed by a `Name`: a key that breaks the rule reads as an excess key. */
const isNamedMap = Schema.is(Schema.Literals(["processes", "services"]));
export const Port = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65_535 }),
  Schema.makeFilter(
    (port: number) =>
      !SBX_PORTS.includes(port) ||
      `sbx keeps ports ${SBX_PORTS_IN_WORDS} in every sandbox for SSH and previews; use another`,
    { expected: "a port sbx doesn't keep for itself" },
  ),
);
/** A name a shell can export. */
export const EnvName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z_][A-Za-z0-9_]*$/u, {
    message: "Use letters, digits and underscores, not starting with a digit",
  }),
);
const Command = Schema.String.check(Schema.isMinLength(1, { message: "Write the command" }));
const HealthPath = Schema.String.check(
  Schema.isPattern(/^\/\S*$/u, { message: "Write a path on the port, like /health" }),
);

const PortSettings = Schema.Struct({
  port: Port,
  health: Schema.optionalKey(
    HealthPath.annotate({
      description:
        "A path on the port that answers with a success status once it is up; without one, the port only has to accept connections",
    }),
  ),
  preview: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "false keeps the port out of the previews; it is still checked",
    }),
  ),
});

const ProcessSettings = Schema.Struct({
  run: Command.annotate({
    description: "The shell command, run from the repository's root",
  }),
  ports: Schema.optionalKey(
    Schema.Record(PreviewName, Schema.Union([Port, PortSettings])).annotate({
      description:
        "The ports it listens on, by name: each must answer before the app counts as up, and opens as a preview at <name>-<sandbox> under the preview domain",
    }),
  ),
});

/**
 * How big a sandbox is, the same on every provider: vCPUs and memory at 2 GB a vCPU, as agent
 * sandboxes are commonly sized. A provider whose plan can't give a size refuses it.
 */
export const SANDBOX_SIZES = {
  small: { cpu: 2, memoryMegabytes: 4096 },
  medium: { cpu: 4, memoryMegabytes: 8192 },
  large: { cpu: 8, memoryMegabytes: 16_384 },
} as const;

export const SandboxSize = Schema.Literals(Record.keys(SANDBOX_SIZES)).annotate({
  message: "Use small, medium or large",
});
export type SandboxSize = typeof SandboxSize.Type;

/** The size of a sandbox whose recipe names none. */
export const DEFAULT_SANDBOX_SIZE: SandboxSize = "medium";

/** How long a sandbox's `setup` may run before sbx ends it and the start fails. */
export const SETUP_TIMEOUT_MINUTES = 30;

/**
 * `sbx.yaml`: what a sandbox of the repository needs, runs and shows. Unknown keys are refused. The
 * descriptions are what the recipe editor shows on hover.
 */
export const RecipeSettings = Schema.Struct({
  size: Schema.optionalKey(
    SandboxSize.annotate({
      description:
        "small: 2 vCPU, 4 GB · medium: 4 vCPU, 8 GB (the default) · large: 8 vCPU, 16 GB",
    }),
  ),
  prepare: Schema.optionalKey(
    Command.annotate({
      description:
        "Runs from the repository's root when the template is built, without services (installs, builds); make it safe to repeat",
    }),
  ),
  setup: Schema.optionalKey(
    Command.annotate({
      description:
        "Runs from the repository's root before the processes start; make it safe to repeat",
    }),
  ),
  processes: Schema.optionalKey(
    Schema.Record(Name, Schema.Union([Command, ProcessSettings])).annotate({
      description:
        "Long-running processes by name: a shell command run from the repository's root, or run: with the ports it listens on",
    }),
  ),
  health_timeout: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3600 })).annotate({
      description:
        "Seconds the processes' ports have to answer; 120 when left out. Without ports the app is left unverified",
    }),
  ),
  services: Schema.optionalKey(
    Schema.Record(Name, RecipeService).annotate({
      description:
        "Outside services the app uses, by name; each sandbox gets its own resource, made before setup",
    }),
  ),
  env: Schema.optionalKey(
    Schema.Record(EnvName, Schema.String).annotate({
      description:
        "Environment variables for setup and the processes; ${services.<name>.<output>} is a service's output",
    }),
  ),
});
export type RecipeSettings = typeof RecipeSettings.Type;

/** A port a recipe's process listens on, its short form written out. */
export const RecipePort = Schema.Struct({
  name: PreviewName,
  port: Port,
  health: Schema.NullOr(HealthPath),
  preview: Schema.Boolean,
});
export type RecipePort = typeof RecipePort.Type;

/** A recipe's process, its short form written out. */
export const RecipeProcess = Schema.Struct({
  name: Name,
  command: Command,
  /** Defaults so a sandbox operation journaled before processes had ports replays (as none). */
  ports: Schema.Array(RecipePort).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
});
export type RecipeProcess = typeof RecipeProcess.Type;

/** The recipe's processes, in its order, each with the ports it listens on. */
export const recipeProcessesOf = (recipeSettings: RecipeSettings): ReadonlyArray<RecipeProcess> =>
  Object.entries(recipeSettings.processes ?? {}).map(([name, written]) => {
    if (typeof written === "string") return { name, command: written, ports: [] };
    const ports = Object.entries(written.ports ?? {}).map(([portName, writtenPort]): RecipePort => {
      if (typeof writtenPort === "number") {
        return { name: portName, port: writtenPort, health: null, preview: true };
      }
      return {
        name: portName,
        port: writtenPort.port,
        health: writtenPort.health ?? null,
        preview: writtenPort.preview ?? true,
      };
    });
    return { name, command: written.run, ports };
  });

/** `${services.<name>.<output>}` in an env value: what that service resource hands the app. */
const SERVICE_OUTPUT_REFERENCE = /\$\{services\.([^.}]*)\.([^}]*)\}/gu;

export const serviceOutputReferencesOf = (value: string) =>
  Array.from(value.matchAll(SERVICE_OUTPUT_REFERENCE), ([reference, name, output]) => ({
    reference,
    name: name ?? "",
    output: output ?? "",
  }));

/** An env value with each `${services.<name>.<output>}` replaced by `outputOf(name, output)`. */
export const expandServiceOutputs = (
  value: string,
  outputOf: (name: string, output: string) => string,
) =>
  value.replaceAll(SERVICE_OUTPUT_REFERENCE, (_reference, name: string, output: string) =>
    outputOf(name, output),
  );

const issueIn = (recipeFileName: RecipeFileName, line: number, message: string): RecipeIssue => ({
  file: recipeFileName,
  line,
  message,
});

/** Keys an earlier recipe had: what they held is now on each process's ports. */
const isMovedKey = Schema.is(Schema.Literals(["health", "previews"]));

/** Schema's wording, made to name the key it is about where it doesn't already. */
const readableMessage = (path: ReadonlyArray<unknown>, message: string) => {
  const last = path.at(-1);
  let key = "";
  if (typeof last === "string" || typeof last === "number") key = String(last);
  if (message === "Expected no excess property") {
    if (path.length === 1 && isMovedKey(key)) {
      return `${key} moved to the processes: give a process run: and the ports it listens on, each with its own health:`;
    }
    if (path.length === 4 && path[0] === "processes" && path[2] === "ports") {
      return `${key}: ${PREVIEW_NAME_RULE}`;
    }
    if (path.length === 2 && isNamedMap(path[0])) return `${key}: ${NAME_RULE}`;
    return `Unknown key ${key}`;
  }
  if (message === "Missing key") return `Missing ${key}`;
  return message;
};

/** The Dockerfile instructions every provider can build, including one that replays steps without images. */
const isAllowedInstruction = Schema.is(Schema.Literals(["RUN", "ENV", "WORKDIR"]));
const BASE_IMAGE = "sbx";

/**
 * Each instruction with the line it starts on, its argument as the shell gets it, and an `ENV`'s
 * variables. Comment lines inside a continued instruction are dropped, as Docker does (the parser
 * keeps them in the argument). The escape directive and heredocs are refused: every provider must
 * replay the steps as plain RUN lines.
 */
export const dockerfileInstructions = (dockerfile: string) => {
  const parsedDockerfile = DockerfileParser.parse(dockerfile);
  const lines = dockerfile.split("\n");
  const issues: Array<RecipeIssue> = parsedDockerfile
    .getDirectives()
    .filter((directive) => directive.getName().toLowerCase() === "escape")
    .map((directive) =>
      issueIn(
        RecipeFileNames.Dockerfile,
        directive.getRange().start.line + 1,
        "Remove the escape directive; recipes continue lines with \\",
      ),
    );
  const instructions = parsedDockerfile.getInstructions().map((instruction) => {
    const { start, end } = instruction.getRange();
    const argument = lines
      .slice(start.line, end.line + 1)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
      .map((line) => line.replace(/(?<!\\)\\$/u, "").trim())
      .join(" ")
      .replace(/^\S+\s*/u, "");
    if (instruction instanceof Run && instruction.getHeredocs().length > 0) {
      issues.push(
        issueIn(
          RecipeFileNames.Dockerfile,
          start.line + 1,
          "Heredocs aren't supported; write the commands on RUN lines",
        ),
      );
    }
    let env: ReadonlyArray<{ readonly name: string; readonly value: string }> = [];
    if (instruction instanceof Env) {
      const properties = instruction.getProperties();
      for (const property of properties) {
        if (property.getValue() === null) {
          issues.push(
            issueIn(
              RecipeFileNames.Dockerfile,
              start.line + 1,
              `Give ${property.getName()} a value, like ${property.getName()}=value`,
            ),
          );
        }
      }
      env = properties.map((property) => ({
        name: property.getName(),
        value: property.getValue() ?? "",
      }));
    }
    return { line: start.line + 1, keyword: instruction.getKeyword(), argument, env };
  });
  return { instructions, issues };
};

const checkDockerfile = (dockerfile: string): Array<RecipeIssue> => {
  const { instructions, issues } = dockerfileInstructions(dockerfile);
  const [first, ...rest] = instructions;
  if (first === undefined) {
    return [...issues, issueIn(RecipeFileNames.Dockerfile, 1, `Start with FROM ${BASE_IMAGE}`)];
  }
  if (first.keyword !== "FROM" || first.argument !== BASE_IMAGE) {
    issues.push(issueIn(RecipeFileNames.Dockerfile, first.line, `Start with FROM ${BASE_IMAGE}`));
  }
  for (const instruction of rest) {
    if (isAllowedInstruction(instruction.keyword)) {
      if (instruction.argument === "") {
        issues.push(
          issueIn(
            RecipeFileNames.Dockerfile,
            instruction.line,
            `${instruction.keyword} needs an argument`,
          ),
        );
      }
      continue;
    }
    issues.push(
      issueIn(
        RecipeFileNames.Dockerfile,
        instruction.line,
        `${instruction.keyword} isn't allowed; use RUN, ENV or WORKDIR`,
      ),
    );
  }
  return issues;
};

const isServiceId = Schema.is(ServiceId);

const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/** Anything written like a reference to a service's output, right or not. */
const LOOKS_LIKE_A_SERVICE_REFERENCE = /\$\{[^}]*\bservices?\b[^}]*\}?|\$services?\.[\w.-]*/giu;

/**
 * The issues in the env's service references: a name the recipe doesn't give a service, an output
 * the service doesn't have, and what looks like a reference but isn't one (`${service.db.url}`).
 */
const serviceReferenceIssues = (
  recipeSettings: RecipeSettings,
  lineOf: (path: ReadonlyArray<unknown>) => number,
) => {
  const issues: Array<RecipeIssue> = [];
  const recipeServices = recipeSettings.services ?? {};
  for (const [envName, value] of Object.entries(recipeSettings.env ?? {})) {
    const line = lineOf(["env", envName]);
    const references = serviceOutputReferencesOf(value);
    for (const written of value.match(LOOKS_LIKE_A_SERVICE_REFERENCE) ?? []) {
      if (references.some(({ reference }) => reference === written)) continue;
      issues.push(
        issueIn(
          RecipeFileNames.SbxYaml,
          line,
          `${written} isn't a service output; write \${services.<name>.<output>}`,
        ),
      );
    }
    for (const { reference, name, output } of references) {
      const recipeService = recipeServices[name];
      if (recipeService === undefined) {
        const names = Object.keys(recipeServices);
        let hint = "; name one under services:";
        if (names.length > 0) hint = `; use ${names.join(", ")}`;
        issues.push(
          issueIn(
            RecipeFileNames.SbxYaml,
            line,
            `${reference}: the recipe has no service named ${name}${hint}`,
          ),
        );
        continue;
      }
      const outputs = Object.keys(ServiceRecipes[recipeService.service].outputs);
      if (outputs.includes(output)) continue;
      issues.push(
        issueIn(
          RecipeFileNames.SbxYaml,
          line,
          `${reference}: ${recipeService.service} has no output ${output}; use ${outputs.join(", ")}`,
        ),
      );
    }
  }
  return issues;
};

/** A port name used twice, which would be two previews at one address, or a port number used twice. */
const portIssues = (
  recipeSettings: RecipeSettings,
  lineOf: (path: ReadonlyArray<unknown>) => number,
) => {
  const issues: Array<RecipeIssue> = [];
  const processOfPortName: Record<string, string> = {};
  const portNameOfNumber: Record<number, string> = {};
  for (const recipeProcess of recipeProcessesOf(recipeSettings)) {
    for (const recipePort of recipeProcess.ports) {
      const line = lineOf(["processes", recipeProcess.name, "ports", recipePort.name]);
      const namedBy = processOfPortName[recipePort.name];
      if (namedBy !== undefined) {
        issues.push(
          issueIn(
            RecipeFileNames.SbxYaml,
            line,
            `${recipePort.name}: ${namedBy} has a port by that name; each port needs its own name`,
          ),
        );
      }
      const listenedBy = portNameOfNumber[recipePort.port];
      if (listenedBy !== undefined) {
        issues.push(
          issueIn(
            RecipeFileNames.SbxYaml,
            line,
            `${recipePort.name}: ${listenedBy} uses port ${recipePort.port} already`,
          ),
        );
      }
      processOfPortName[recipePort.name] ??= recipeProcess.name;
      portNameOfNumber[recipePort.port] ??= recipePort.name;
    }
  }
  return issues;
};

const checkSbxYaml = (sbxYaml: string): Array<RecipeIssue> => {
  const lineCounter = new LineCounter();
  const document = parseDocument(sbxYaml, { lineCounter, prettyErrors: true });
  if (document.errors.length > 0) {
    return document.errors.map((yamlError) =>
      issueIn(
        RecipeFileNames.SbxYaml,
        yamlError.linePos?.[0].line ?? 1,
        (yamlError.message.split("\n")[0] ?? "").replace(/ at line \d+, column \d+:?$/u, ""),
      ),
    );
  }
  /** The line of the deepest node on the path that exists. */
  const lineOf = (path: ReadonlyArray<unknown>) => {
    for (let length = path.length; length > 0; length -= 1) {
      const node = document.getIn(path.slice(0, length), true);
      if (isNode(node) && node.range) return lineCounter.linePos(node.range[0]).line;
    }
    return 1;
  };
  // An alias to an anchor that doesn't exist only fails here, not while parsing.
  const settings = Result.try({
    try: () => document.toJS() ?? {},
    catch: (conversionError) => String(conversionError),
  });
  if (Result.isFailure(settings)) {
    return [issueIn(RecipeFileNames.SbxYaml, 1, settings.failure.replace(/^\w*Error: /u, ""))];
  }
  const decoded = Schema.decodeUnknownResult(RecipeSettings, {
    onExcessProperty: "error",
    errors: "all",
  })(settings.success);
  if (Result.isSuccess(decoded)) {
    return [
      ...serviceReferenceIssues(decoded.success, lineOf),
      ...portIssues(decoded.success, lineOf),
    ];
  }
  return formatIssues(decoded.failure.issue).issues.map(({ path, message }) => {
    let readable = readableMessage(path ?? [], message);
    if (path?.[0] === "services" && path[2] === "with") {
      readable = readable.replace(/^Unknown key /u, "Unknown option ");
    }
    const writtenService = document.getIn([...(path ?? []), "service"]);
    if (
      path?.[0] === "services" &&
      path.length === 2 &&
      message !== "Expected no excess property" &&
      typeof writtenService === "string" &&
      writtenService !== "" &&
      !isServiceId(writtenService)
    ) {
      readable = `${writtenService} isn't a service; use ${serviceIdList}`;
    }
    return issueIn(RecipeFileNames.SbxYaml, lineOf(path ?? []), readable);
  });
};

/** Our decode refuses unknown keys; Effect writes objects as open, so they are closed here. */
const closed = (jsonSchema: Schema.Json): Schema.Json => {
  if (Array.isArray(jsonSchema)) return jsonSchema.map(closed);
  if (jsonSchema === null || typeof jsonSchema !== "object") return jsonSchema;
  const closedSchema = Object.fromEntries(
    Object.entries(jsonSchema).map(([key, value]) => [key, closed(value)]),
  );
  if (closedSchema["additionalProperties"] === true) {
    return { ...closedSchema, additionalProperties: false };
  }
  return closedSchema;
};

/** The JSON Schema of `sbx.yaml`, with its descriptions, as `checkRecipe` reads it. */
export const recipeSettingsJsonSchema = () =>
  closed(Schema.decodeUnknownSync(Schema.Json)(Schema.toJsonSchemaDocument(RecipeSettings).schema));

/** A recipe's `sbx.yaml` as settings; one with issues (never a saved one) reads as none. */
export const recipeSettingsOf = (sbxYaml: string): RecipeSettings => {
  const decoded = Schema.decodeUnknownResult(RecipeSettings)(parseDocument(sbxYaml).toJS() ?? {});
  if (Result.isFailure(decoded)) return {};
  return decoded.success;
};

/** Every problem in a recipe; none means sbx can build and run it. */
export const checkRecipe = (recipeFiles: RecipeFiles): ReadonlyArray<RecipeIssue> => [
  ...checkDockerfile(recipeFiles.dockerfile),
  ...checkSbxYaml(recipeFiles.sbxYaml),
];

/**
 * The services a recipe names, by name, read even from a recipe with other problems, for the
 * editor's completions and the account check.
 */
export const recipeServicesOf = (sbxYaml: string): Readonly<Record<string, ServiceId>> => {
  const settings = Result.try({
    try: () => parseDocument(sbxYaml).toJS(),
    catch: () => null,
  });
  if (Result.isFailure(settings)) return {};
  const services = Schema.decodeUnknownResult(
    Schema.Struct({ services: Schema.Record(Schema.String, RecipeService) }),
  )(settings.success);
  if (Result.isFailure(services)) return {};
  return Record.map(services.success.services, (recipeService) => recipeService.service);
};

/** Each recipe service's `service:` value and where it is in sbx.yaml, as offsets. */
export const recipeServiceLocations = (sbxYaml: string) => {
  const recipeServices = recipeServicesOf(sbxYaml);
  const document = parseDocument(sbxYaml);
  return Object.entries(recipeServices).flatMap(([name, serviceId]) => {
    const serviceNode = document.getIn(["services", name, "service"], true);
    if (!isNode(serviceNode) || !serviceNode.range) return [];
    return [{ name, serviceId, from: serviceNode.range[0], to: serviceNode.range[1] }];
  });
};

/** What a repository starts with until its recipe is written. */
export const STARTER_RECIPE: RecipeFiles = {
  dockerfile: `FROM ${BASE_IMAGE}\n# Tools come from the repository's mise.toml; add system packages here, for example:\n# RUN sudo apt-get install -y libvips\n`,
  sbxYaml: [
    "size: medium",
    "# Uncomment what the repository has, for example:",
    "# prepare: npm ci && npm run build",
    "# setup: npm run db:migrate",
    "# processes:",
    "#   web:",
    "#     run: npm run dev",
    "#     ports:",
    "#       app: { port: 3000, health: / }",
    "",
  ].join("\n"),
};
