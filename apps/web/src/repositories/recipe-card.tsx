import {
  checkRecipe,
  type RecipeFileName,
  RecipeFileNames,
  type RecipeFiles,
  type RecipeIssue,
  type RepositoryId,
  type RepositoryRecipe,
} from "@sbx/contract";
import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import { Badge } from "@sbx/ui/components/badge";
import { Button } from "@sbx/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import { CodeEditor, type CodeEditorLanguageServer } from "@sbx/ui/components/code-editor";
import { Spinner } from "@sbx/ui/components/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { useServiceAccounts } from "../services/use-service-accounts.ts";
import { useServices } from "../services/use-services.ts";
import { SettingsSections } from "../settings/settings-search.ts";
import { AgentPromptDialog } from "./agent-prompt-dialog.tsx";
import { useRecipe } from "./use-recipe.ts";
import {
  type RecipeServiceContext,
  serviceAccountNotes,
  ServiceAccountNoteSeverities,
} from "./service-account-notes.ts";
import { useRepository } from "./use-repository.ts";

const savedLabel = (repositoryRecipe: RepositoryRecipe) => {
  if (repositoryRecipe.updatedAt === null) return "Starter recipe, not saved";
  const savedAt = repositoryRecipe.updatedAt.toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });
  return `Saved ${savedAt}`;
};

function IssueCount(props: { count: number }) {
  if (props.count === 0) return null;
  return <Badge variant="destructive">{props.count}</Badge>;
}

const SBX_YAML_LANGUAGE_SERVER: CodeEditorLanguageServer = {
  start: () =>
    new Worker(new URL("./sbx-yaml-language-server.worker.ts", import.meta.url), {
      type: "module",
    }),
  fileUri: "file:///repository/.sbx/sbx.yaml",
};

const DOCKERFILE_LANGUAGE_SERVER: CodeEditorLanguageServer = {
  start: () =>
    new Worker(new URL("./dockerfile-language-server.worker.ts", import.meta.url), {
      type: "module",
    }),
  fileUri: "file:///repository/.sbx/Dockerfile",
};

const filesOf = (recipeFiles: RecipeFiles): RecipeFiles => ({
  dockerfile: recipeFiles.dockerfile,
  sbxYaml: recipeFiles.sbxYaml,
});

const sameFiles = (leftRecipeFiles: RecipeFiles, rightRecipeFiles: RecipeFiles) =>
  leftRecipeFiles.dockerfile === rightRecipeFiles.dockerfile &&
  leftRecipeFiles.sbxYaml === rightRecipeFiles.sbxYaml;

/**
 * Edits one repository's recipe; the issues update as you type, with the same rules the server
 * uses. It stays mounted across saves, so what you type while one is in flight is kept.
 */
function RecipeEditor(props: { repositoryId: RepositoryId; savedRecipe: RepositoryRecipe }) {
  const queryClient = useQueryClient();
  const [recipeFiles, setRecipeFiles] = useState<RecipeFiles>(filesOf(props.savedRecipe));
  // A newer saved recipe (a refetch, someone else's save) replaces the draft only while it has no
  // edits of its own; otherwise Save would write the older text over it. An edit counts even when
  // it types the saved text back, so one made while a save is in flight survives its answer.
  const [baseline, setBaseline] = useState<RecipeFiles>(filesOf(props.savedRecipe));
  const [edits, setEdits] = useState(0);
  const [editsSaved, setEditsSaved] = useState(0);
  if (!sameFiles(baseline, props.savedRecipe)) {
    if (edits === editsSaved) setRecipeFiles(filesOf(props.savedRecipe));
    setBaseline(filesOf(props.savedRecipe));
  }
  const editRecipeFiles = (edit: (previous: RecipeFiles) => RecipeFiles) => {
    setRecipeFiles(edit);
    setEdits((previous) => previous + 1);
  };
  const issues = checkRecipe(recipeFiles);
  const serviceAccounts = useServiceAccounts();
  const offeredServices = useServices();
  let recipeServiceContext: RecipeServiceContext | undefined;
  if (serviceAccounts.isSuccess && offeredServices.isSuccess) {
    recipeServiceContext = {
      offeredServices: offeredServices.data.map(({ id, name }) => ({ id, name })),
      accounts: serviceAccounts.data.map(({ serviceId, keyStatus, settings, accountSettings }) => ({
        serviceId,
        keyStatus,
        settings,
        accountSettings: accountSettings.map(({ name, label }) => ({ name, label })),
      })),
    };
  }
  // The editor marks each `service:` line; these notes don't stop saving, since an account can be
  // added or fixed before a sandbox starts.
  let accountNotes: ReturnType<typeof serviceAccountNotes> = [];
  if (recipeServiceContext !== undefined) {
    accountNotes = serviceAccountNotes(recipeFiles.sbxYaml, recipeServiceContext).filter(
      ({ severity }) => severity !== ServiceAccountNoteSeverities.Connected,
    );
  }
  const [openFile, setOpenFile] = useState<RecipeFileName>(RecipeFileNames.SbxYaml);
  const [revealedIssue, setRevealedIssue] = useState<RecipeIssue | undefined>();
  const revealIssue = (recipeIssue: RecipeIssue) => {
    setOpenFile(recipeIssue.file);
    setRevealedIssue({ ...recipeIssue });
  };
  const revealedIn = (recipeFileName: RecipeFileName) => {
    if (revealedIssue?.file !== recipeFileName) return undefined;
    return revealedIssue;
  };
  const issuesIn = (recipeFileName: RecipeFileName) =>
    issues.filter((recipeIssue) => recipeIssue.file === recipeFileName);
  const changed =
    recipeFiles.dockerfile !== props.savedRecipe.dockerfile ||
    recipeFiles.sbxYaml !== props.savedRecipe.sbxYaml ||
    props.savedRecipe.updatedAt === null;
  const saveRecipe = useMutation({
    mutationFn: (editsSent: number) =>
      runApi((client) =>
        client.repository.saveRecipe({
          params: { repositoryId: props.repositoryId },
          payload: recipeFiles,
        }),
      ).then((savedRecipe) => ({ savedRecipe, editsSent })),
    onSuccess: async ({ savedRecipe, editsSent }) => {
      setEditsSaved(editsSent);
      const recipeKey = ["repositories", props.repositoryId, "recipe"];
      // A load still in flight holds the recipe from before the save; it would land after it.
      await queryClient.cancelQueries({ queryKey: recipeKey, exact: true });
      queryClient.setQueryData(recipeKey, savedRecipe);
      void queryClient.invalidateQueries({
        queryKey: ["repositories", props.repositoryId, "template"],
      });
      return queryClient.invalidateQueries({ queryKey: ["repositories"], exact: true });
    },
  });

  return (
    <>
      <CardContent>
        <Tabs
          value={openFile}
          onValueChange={(value) => {
            if (value === RecipeFileNames.SbxYaml || value === RecipeFileNames.Dockerfile) {
              setOpenFile(value);
            }
          }}
        >
          <TabsList>
            <TabsTrigger value={RecipeFileNames.SbxYaml}>
              .sbx/sbx.yaml
              <IssueCount count={issuesIn(RecipeFileNames.SbxYaml).length} />
            </TabsTrigger>
            <TabsTrigger value={RecipeFileNames.Dockerfile}>
              .sbx/Dockerfile
              <IssueCount count={issuesIn(RecipeFileNames.Dockerfile).length} />
            </TabsTrigger>
          </TabsList>
          {/* Both stay mounted, so each editor keeps its undo history across tabs. */}
          <TabsContent value={RecipeFileNames.SbxYaml} keepMounted>
            <CodeEditor
              aria-label="sbx.yaml"
              language="yaml"
              languageServer={SBX_YAML_LANGUAGE_SERVER}
              languageServerSettings={recipeServiceContext}
              revealedLine={revealedIn(RecipeFileNames.SbxYaml)}
              value={recipeFiles.sbxYaml}
              onChange={(sbxYaml) => editRecipeFiles((previous) => ({ ...previous, sbxYaml }))}
              issues={issuesIn(RecipeFileNames.SbxYaml)}
            />
          </TabsContent>
          <TabsContent value={RecipeFileNames.Dockerfile} keepMounted>
            <CodeEditor
              aria-label="Dockerfile"
              language="dockerfile"
              languageServer={DOCKERFILE_LANGUAGE_SERVER}
              revealedLine={revealedIn(RecipeFileNames.Dockerfile)}
              value={recipeFiles.dockerfile}
              onChange={(dockerfile) =>
                editRecipeFiles((previous) => ({ ...previous, dockerfile }))
              }
              issues={issuesIn(RecipeFileNames.Dockerfile)}
            />
          </TabsContent>
        </Tabs>
        {issues.length > 0 && (
          <ul className="mt-4 flex flex-col items-start gap-1">
            {issues.map((recipeIssue) => (
              <li key={`${recipeIssue.file}:${recipeIssue.line}:${recipeIssue.message}`}>
                <Button variant="ghost" size="sm" onClick={() => revealIssue(recipeIssue)}>
                  <span className="text-muted-foreground">
                    {recipeIssue.file}:{recipeIssue.line}
                  </span>
                  {recipeIssue.message}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {accountNotes.length > 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            {accountNotes.map(({ name, summary }) => `services.${name}: ${summary}`).join("; ")}.{" "}
            <Link
              to="."
              search={(previous) => ({ ...previous, settings: SettingsSections.Services })}
              className="text-foreground underline underline-offset-4"
            >
              Open Services
            </Link>
          </p>
        )}
        {saveRecipe.isError && (
          <Alert variant="destructive" className="mt-4">
            <AlertTitle>Could not save the recipe</AlertTitle>
            <AlertDescription>{errorMessage(saveRecipe.error)}</AlertDescription>
          </Alert>
        )}
      </CardContent>
      <CardFooter className="justify-between">
        <span className="text-sm text-muted-foreground">{savedLabel(props.savedRecipe)}</span>
        <div className="flex gap-2">
          <AgentPromptDialog repositoryId={props.repositoryId} savedRecipe={props.savedRecipe} />
          <Button
            disabled={issues.length > 0 || !changed || saveRecipe.isPending}
            onClick={() => saveRecipe.mutate(edits)}
          >
            Save recipe
          </Button>
        </div>
      </CardFooter>
    </>
  );
}

export function RecipeCard(props: { repositoryId: RepositoryId }) {
  const repository = useRepository(props.repositoryId);
  const recipe = useRecipe(props.repositoryId);
  const loadError = repository.error ?? recipe.error;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Recipe</CardTitle>
        <CardDescription>How sbx builds and runs this repository.</CardDescription>
      </CardHeader>
      {(repository.isPending || recipe.isPending) && (
        <CardContent>
          <Spinner />
        </CardContent>
      )}
      {loadError !== null && (
        <CardContent>
          <Alert variant="destructive">
            <AlertTitle>Could not load the recipe</AlertTitle>
            <AlertDescription>{errorMessage(loadError)}</AlertDescription>
          </Alert>
        </CardContent>
      )}
      {recipe.data !== undefined && (
        <RecipeEditor
          key={props.repositoryId}
          repositoryId={props.repositoryId}
          savedRecipe={recipe.data}
        />
      )}
    </Card>
  );
}
