import { type RecipeFileName, RecipeFileNames } from "@sbx/contract";
import { Tabs, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import * as Schema from "effect/Schema";

const isRecipeFileName = Schema.is(Schema.Literals(Object.values(RecipeFileNames)));

/** Switches between the recipe's two files. */
export function RecipeFileTabs(props: {
  openFile: RecipeFileName;
  onOpen: (file: RecipeFileName) => void;
}) {
  return (
    <Tabs
      value={props.openFile}
      onValueChange={(value) => {
        if (isRecipeFileName(value)) props.onOpen(value);
      }}
    >
      <TabsList>
        <TabsTrigger value={RecipeFileNames.SbxYaml} mono>
          sbx.yaml
        </TabsTrigger>
        <TabsTrigger value={RecipeFileNames.Dockerfile} mono>
          Dockerfile
        </TabsTrigger>
      </TabsList>
    </Tabs>
  );
}
