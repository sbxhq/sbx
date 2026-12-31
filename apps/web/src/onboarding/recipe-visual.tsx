// oxlint-disable sbx/no-look-on-elements -- an illustration beside a setup, drawn at its own scale, not a screen of the app
import { type RepositoryDetails, Services } from "@sbx/contract";
import { Tray, TrayRow } from "@sbx/ui/components/tray";
import { FolderGit2Icon } from "lucide-react";
import { Suspense } from "react";

import { RecipeEditorSkeleton } from "../repositories/recipe-editor-skeleton.tsx";
import { useRepository } from "../repositories/use-repository.ts";
import { RecipeViewer } from "./later-steps.ts";
import { VisualCaption } from "./visual-caption.tsx";

/**
 * The recipe beside a setup, on Get started and on a repository's Set up: a picture of what one
 * holds until the agent saved it, then the recipe itself, following its later saves.
 */
export function RecipeVisual(props: { repository: RepositoryDetails }) {
  // Read on its own: the setup's status keeps this query fresh, not the list the prop is from.
  const repository = useRepository(props.repository.id);
  const recipeSavedAt = repository.data?.recipeSavedAt ?? props.repository.recipeSavedAt;
  if (recipeSavedAt !== null) {
    return (
      <div className="grid h-full content-start gap-8 overflow-y-auto px-6 py-8 @lg:px-12 @lg:py-16">
        <VisualCaption title="The recipe" />
        <Suspense fallback={<RecipeEditorSkeleton />}>
          <RecipeViewer repositoryId={props.repository.id} />
        </Suspense>
      </div>
    );
  }
  return (
    <div inert className="grid h-full content-start gap-12 px-6 pt-8 @lg:px-12 @lg:pt-16">
      <VisualCaption title="The recipe" detail="How sbx runs your app." />
      <ExampleRecipe name={props.repository.name} />
    </div>
  );
}

/** The service the example recipe names: the registry's first. */
const [EXAMPLE_SERVICE] = Object.values(Services);

const EXAMPLE_LINES: ReadonlyArray<{ code: string; meaning: string }> = [
  { code: "size: medium", meaning: "Machine" },
  { code: "prepare: pnpm install", meaning: "Install" },
  { code: `services:\n  db: ${EXAMPLE_SERVICE}`, meaning: "Database" },
  { code: "processes:\n  web: pnpm dev\n  port: 5173", meaning: "App" },
];

/** What a recipe holds, line by line: what each line is for, beside the line. */
function ExampleRecipe(props: { name: string }) {
  return (
    <Tray className="max-w-md">
      <TrayRow>
        <span className="flex items-center gap-2 font-mono text-xs text-muted-foreground">
          <FolderGit2Icon aria-hidden="true" className="size-3.5" />
          {props.name}/.sbx/sbx.yaml
        </span>
      </TrayRow>
      {EXAMPLE_LINES.map((line) => (
        <TrayRow key={line.meaning} variant="fact">
          <span className="text-muted-foreground">{line.meaning}</span>
          <code className="font-mono text-xs whitespace-pre text-foreground">{line.code}</code>
        </TrayRow>
      ))}
    </Tray>
  );
}
