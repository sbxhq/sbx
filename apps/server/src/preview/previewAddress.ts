import {
  PreviewName,
  recipeProcessesOf,
  recipeSettingsOf,
  SandboxId,
  STARTER_RECIPE,
} from "@sbx/contract";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** A preview host's label: `<name>-<id>`, a preview the recipe names and the sandbox's id. */
export const PreviewTarget = Schema.Struct({ sandboxId: SandboxId, name: PreviewName });
export type PreviewTarget = typeof PreviewTarget.Type;

/** A sandbox id is `sandbox_` and these many characters, which name it in a label. */
const ID_LENGTH = 26;

const decodePreviewTarget = Schema.decodeUnknownOption(PreviewTarget);

/** What a label names, or none when it names no sandbox's preview. */
export const previewTargetOf = (label: string): Option.Option<PreviewTarget> => {
  if (label.at(-ID_LENGTH - 1) !== "-") return Option.none();
  return decodePreviewTarget({
    sandboxId: `sandbox_${label.slice(-ID_LENGTH)}`,
    name: label.slice(0, -ID_LENGTH - 1),
  });
};

export const previewUrlOf = (previewUrl: URL, previewTarget: PreviewTarget) =>
  `${previewUrl.protocol}//${previewTarget.name}-${previewTarget.sandboxId.slice(-ID_LENGTH)}.${previewUrl.host}`;

export const previewLabelOf = (previewUrl: URL, host: string): Option.Option<string> => {
  const suffix = `.${previewUrl.host}`;
  const lowercaseHost = host.toLowerCase();
  if (!lowercaseHost.endsWith(suffix)) return Option.none();
  const label = lowercaseHost.slice(0, -suffix.length);
  if (label === "" || label.includes(".")) return Option.none();
  return Option.some(label);
};

/** The ports a recipe opens as previews, in its order, each with the process that listens on it. */
export const recipePreviewsOf = (sbxYaml: string | null) =>
  recipeProcessesOf(recipeSettingsOf(sbxYaml ?? STARTER_RECIPE.sbxYaml)).flatMap((recipeProcess) =>
    recipeProcess.ports
      .filter((recipePort) => recipePort.preview)
      .map(({ name, port, health }) => ({ name, port, health, process: recipeProcess.name })),
  );

export const sandboxPreviewsOf = (previewUrl: URL, sandboxId: SandboxId, sbxYaml: string | null) =>
  recipePreviewsOf(sbxYaml).map(({ name, port }) => ({
    name,
    port,
    url: previewUrlOf(previewUrl, { sandboxId, name }),
  }));

/** The env name of a preview's address: `SBX_PREVIEW_URL_<NAME>`. */
export const previewEnvNameOf = (name: string) =>
  `SBX_PREVIEW_URL_${name.toUpperCase().replaceAll("-", "_")}`;

/**
 * The app's own addresses, for its env: `SBX_PREVIEW_URL_<NAME>` for each preview the recipe
 * names, for allowed origins and callbacks.
 */
export const previewEnvOf = (previewUrl: URL, sandboxId: SandboxId, sbxYaml: string | null) => {
  const previewEnv: Record<string, string> = {};
  for (const sandboxPreview of sandboxPreviewsOf(previewUrl, sandboxId, sbxYaml)) {
    previewEnv[previewEnvNameOf(sandboxPreview.name)] = sandboxPreview.url;
  }
  return previewEnv;
};
