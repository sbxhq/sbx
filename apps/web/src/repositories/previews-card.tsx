import {
  PreviewAccess,
  PreviewAccesses,
  type RepositoryDetails,
  type RepositoryId,
} from "@sbx/contract";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@sbx/ui/components/card";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@sbx/ui/components/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@sbx/ui/components/select";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import * as Schema from "effect/Schema";
import { toast } from "sonner";

import { errorMessage } from "../account/auth-client.ts";
import { runApi } from "../shared/api.ts";
import { useRepository } from "./use-repository.ts";

const ACCESS_ITEMS: ReadonlyArray<{ readonly value: PreviewAccess; readonly label: string }> = [
  { value: PreviewAccesses.Public, label: "Anyone with the link" },
  { value: PreviewAccesses.Organization, label: "Members of the team" },
];

const ACCESS_DESCRIPTIONS: { readonly [Access in PreviewAccess]: string } = {
  public: "Whoever has a preview's link opens the app, without signing in.",
  organization:
    "Members sign in with their sbx account once per preview; scripts and agents send an API key in x-api-key.",
};

const isPreviewAccess = Schema.is(PreviewAccess);

function PreviewAccessField(props: { readonly repository: RepositoryDetails }) {
  const { repository } = props;
  const queryClient = useQueryClient();
  const changePreviewAccess = useMutation({
    mutationFn: (previewAccess: PreviewAccess) =>
      runApi((client) =>
        client.repository.changePreviewAccess({
          params: { repositoryId: repository.id },
          payload: { previewAccess },
        }),
      ),
    onError: (error) => toast.error(`Could not change who opens previews: ${errorMessage(error)}`),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["repositories"] }),
  });

  return (
    <Field orientation="horizontal">
      <FieldContent>
        <FieldLabel htmlFor="preview-access">Who can open them</FieldLabel>
        <FieldDescription>{ACCESS_DESCRIPTIONS[repository.previewAccess]}</FieldDescription>
      </FieldContent>
      <Select
        items={ACCESS_ITEMS}
        value={repository.previewAccess}
        disabled={changePreviewAccess.isPending}
        onValueChange={(value) => {
          if (isPreviewAccess(value)) changePreviewAccess.mutate(value);
        }}
      >
        <SelectTrigger id="preview-access" className="w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {ACCESS_ITEMS.map((accessItem) => (
            <SelectItem key={accessItem.value} value={accessItem.value}>
              {accessItem.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Field>
  );
}

export function PreviewsCard(props: { readonly repositoryId: RepositoryId }) {
  const repository = useRepository(props.repositoryId);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Previews</CardTitle>
        <CardDescription>
          Each port the recipe lists under previews opens at its own address, the preview&apos;s
          name and the sandbox&apos;s id. Opening one wakes a paused sandbox.
        </CardDescription>
      </CardHeader>
      {repository.isSuccess && (
        <CardContent>
          <PreviewAccessField repository={repository.data} />
        </CardContent>
      )}
    </Card>
  );
}
