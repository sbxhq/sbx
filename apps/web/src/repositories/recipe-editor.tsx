import { captureAnalyticsEvent } from "@sbx/ui/lib/analytics";
import {
  checkRecipe,
  type RecipeFileName,
  RecipeFileNames,
  type RecipeFiles,
  type RecipeIssue,
  type RepositoryId,
  type RepositoryRecipe,
} from "@sbx/contract";
import { BusyLabel } from "@sbx/ui/components/busy-button";
import { Button } from "@sbx/ui/components/button";
import { CodeEditor, type CodeEditorLanguageServer } from "@sbx/ui/components/code-editor";
import { FieldError } from "@sbx/ui/components/field";
import { Tabs, TabsList, TabsTrigger } from "@sbx/ui/components/tabs";
import { Tray, TrayRow, TrayRowLink } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { pending } from "@sbx/ui/runtime/interaction-states";
import { useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { CircleAlertIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";

import { errorMessage } from "../account/auth-client.ts";
import { useServiceAccounts } from "../services/use-service-accounts.ts";
import { useServices } from "../services/use-services.ts";
import { runApi } from "../shared/run-api.ts";
import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { TrayFooter } from "../shared/tray-footer.tsx";
import { TrayFooterText } from "../shared/tray-footer-text.tsx";
import type { RecipeServiceContext } from "./service-account-notes.ts";
import { RecipeEditorSkeleton } from "./recipe-editor-skeleton.tsx";
import { recipeQuery, useRecipe } from "./use-recipe.ts";
import { repositoriesQuery } from "./use-repositories.ts";
import { repositoryQuery } from "./use-repository.ts";
import { templateQuery } from "./use-template.ts";

const SBX_YAML_SERVER: CodeEditorLanguageServer = {
  start: () =>
    new Worker(new URL("./sbx-yaml-language-server.worker.ts", import.meta.url), {
      type: "module",
    }),
  fileUri: "file:///repository/.sbx/sbx.yaml",
};

const DOCKERFILE_SERVER: CodeEditorLanguageServer = {
  start: () =>
    new Worker(new URL("./dockerfile-language-server.worker.ts", import.meta.url), {
      type: "module",
    }),
  fileUri: "file:///repository/.sbx/Dockerfile",
};

const isRecipeFileName = Schema.is(Schema.Literals(Object.values(RecipeFileNames)));

const statusOf = (changed: boolean, problems: number) => {
  let saved = "Saved";
  if (changed) saved = "Not saved";
  if (problems === 0) return saved;
  if (problems === 1) return `${saved} · 1 problem`;
  return `${saved} · ${problems} problems`;
};

/** The recipe's two files; what the person typed stays until they save. */
export function RecipeEditor(props: { repositoryId: RepositoryId }) {
  const recipe = useRecipe(props.repositoryId);
  if (recipe.data === undefined) return <RecipeEditorSkeleton />;
  return <Editor repositoryId={props.repositoryId} savedRecipe={recipe.data} />;
}

function Editor(props: { repositoryId: RepositoryId; savedRecipe: RepositoryRecipe }) {
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<RecipeFiles>({
    dockerfile: props.savedRecipe.dockerfile,
    sbxYaml: props.savedRecipe.sbxYaml,
  });
  const [openFile, setOpenFile] = useState<RecipeFileName>(RecipeFileNames.SbxYaml);
  const [revealed, setRevealed] = useState<RecipeIssue | undefined>();
  const [failure, setFailure] = useState<string | null>(null);
  const serviceAccounts = useServiceAccounts();
  const services = useServices();
  const issues = checkRecipe(files);
  const changed =
    files.dockerfile !== props.savedRecipe.dockerfile ||
    files.sbxYaml !== props.savedRecipe.sbxYaml ||
    props.savedRecipe.updatedAt === null;
  let serviceContext: RecipeServiceContext | undefined;
  if (serviceAccounts.data !== undefined && services.data !== undefined) {
    serviceContext = {
      offeredServices: services.data.map(({ id, name }) => ({ id, name })),
      accounts: serviceAccounts.data.map(({ serviceId, keyStatus, settings, accountSettings }) => ({
        serviceId,
        keyStatus,
        settings,
        accountSettings: accountSettings.map(({ name, label }) => ({ name, label })),
      })),
    };
  }
  const save = async () => {
    const savedRecipe = await runApi((client) =>
      client.repository.saveRecipe({
        params: { repositoryId: props.repositoryId },
        payload: files,
      }),
    );
    captureAnalyticsEvent("recipe saved");
    const recipeKey = recipeQuery(props.repositoryId).queryKey;
    // A read still in flight holds the recipe from before the save and would land after it.
    await queryClient.cancelQueries({ queryKey: recipeKey, exact: true });
    queryClient.setQueryData(recipeKey, savedRecipe);
    await queryClient.invalidateQueries({ queryKey: templateQuery(props.repositoryId).queryKey });
    await queryClient.invalidateQueries({ queryKey: repositoriesQuery.queryKey, exact: true });
    await queryClient.invalidateQueries({
      queryKey: repositoryQuery(props.repositoryId).queryKey,
      exact: true,
    });
  };
  const submit = (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!changed) return;
    if (issues.length > 0) {
      setFailure("Fix the problems first.");
      return;
    }
    const button = event.currentTarget.querySelector<HTMLButtonElement>("button[type=submit]");
    if (button === null) return;
    setFailure(null);
    pending(button, save, { error: false }).catch((error: Error) =>
      setFailure(errorMessage(error)),
    );
  };
  const fileIssues = issues.filter((issue) => issue.file === openFile);
  let revealedLine: RecipeIssue | undefined;
  if (revealed?.file === openFile) revealedLine = revealed;
  return (
    <Section>
      <SectionHeader title="Recipe" hideTitle />
      <form noValidate onSubmit={submit}>
        <Tray render={<div />}>
          <TrayRow render={<div />} variant="flush">
            <div className="flex items-center justify-between gap-3 px-2 py-1.5">
              <Tabs
                value={openFile}
                onValueChange={(value) => {
                  if (isRecipeFileName(value)) setOpenFile(value);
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
              <Text className="pe-1" aria-live="polite">
                {statusOf(changed, issues.length)}
              </Text>
            </div>
            {openFile === RecipeFileNames.SbxYaml && (
              <CodeEditor
                aria-label="sbx.yaml"
                language="yaml"
                value={files.sbxYaml}
                onChange={(sbxYaml) => setFiles((previous) => ({ ...previous, sbxYaml }))}
                issues={fileIssues}
                revealedLine={revealedLine}
                languageServer={SBX_YAML_SERVER}
                languageServerSettings={serviceContext}
                variant="flush"
              />
            )}
            {openFile === RecipeFileNames.Dockerfile && (
              <CodeEditor
                aria-label="Dockerfile"
                language="dockerfile"
                value={files.dockerfile}
                onChange={(dockerfile) => setFiles((previous) => ({ ...previous, dockerfile }))}
                issues={fileIssues}
                revealedLine={revealedLine}
                languageServer={DOCKERFILE_SERVER}
                variant="flush"
              />
            )}
          </TrayRow>
          {issues.map((issue) => (
            <TrayRow
              key={`${issue.file}:${issue.line}:${issue.message}`}
              variant="link"
              render={<div />}
            >
              <TrayRowLink
                render={<button type="button" />}
                className="text-start"
                onClick={() => {
                  setOpenFile(issue.file);
                  setRevealed({ ...issue });
                }}
              >
                <span className="flex items-center gap-3">
                  <CircleAlertIcon
                    aria-hidden="true"
                    className="size-4 shrink-0 text-destructive"
                  />
                  <span className="w-28 shrink-0 font-mono text-muted-foreground tabular-nums">
                    {issue.file}:{issue.line}
                  </span>
                  <span className="min-w-0 flex-1 text-foreground">{issue.message}</span>
                </span>
              </TrayRowLink>
            </TrayRow>
          ))}
          <TrayFooter>
            <TrayFooterText>
              {failure !== null && (
                <FieldError className="min-w-0">
                  <span className="block truncate">{failure}</span>
                </FieldError>
              )}
            </TrayFooterText>
            <Button type="submit" disabled={!changed}>
              <BusyLabel>Save</BusyLabel>
            </Button>
          </TrayFooter>
        </Tray>
      </form>
    </Section>
  );
}
