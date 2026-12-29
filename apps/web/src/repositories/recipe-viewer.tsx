import { type RecipeFileName, RecipeFileNames, type RepositoryId } from "@sbx/contract";
import { CodeEditor } from "@sbx/ui/components/code-editor";
import { Tray, TrayRow } from "@sbx/ui/components/tray";
import { useState } from "react";

import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { RecipeEditorSkeleton } from "./recipe-editor-skeleton.tsx";
import { RecipeFileTabs } from "./recipe-file-tabs.tsx";
import { useRecipe } from "./use-recipe.ts";

/** The saved recipe's two files, to read: a newer save shows in place, as `RecipeEditor` can't. */
export function RecipeViewer(props: { repositoryId: RepositoryId }) {
  const recipe = useRecipe(props.repositoryId);
  const [openFile, setOpenFile] = useState<RecipeFileName>(RecipeFileNames.SbxYaml);
  if (recipe.data === undefined) return <RecipeEditorSkeleton />;
  return (
    <Section>
      <SectionHeader title="Recipe" hideTitle />
      <Tray render={<div />}>
        <TrayRow render={<div />} variant="flush">
          <div className="px-2 py-1.5">
            <RecipeFileTabs openFile={openFile} onOpen={setOpenFile} />
          </div>
          {openFile === RecipeFileNames.SbxYaml && (
            <CodeEditor
              aria-label="sbx.yaml"
              language="yaml"
              value={recipe.data.sbxYaml}
              variant="flush"
            />
          )}
          {openFile === RecipeFileNames.Dockerfile && (
            <CodeEditor
              aria-label="Dockerfile"
              language="dockerfile"
              value={recipe.data.dockerfile}
              variant="flush"
            />
          )}
        </TrayRow>
      </Tray>
    </Section>
  );
}
