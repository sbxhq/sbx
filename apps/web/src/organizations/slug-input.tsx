import { type OrganizationId, OrganizationSlug } from "@sbx/contract";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMatches, useNavigate } from "@tanstack/react-router";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { currentAccountQuery } from "../account/use-current-account.ts";
import { runApi } from "../shared/run-api.ts";
import { SavingInput } from "../shared/saving-input.tsx";
import { useSlug } from "./use-slug.ts";

const decodeSlug = Schema.decodeUnknownResult(OrganizationSlug);

/**
 * An organization's slug, the first part of its pages' paths. The page moves to the new one at
 * once; links to the old one stop working.
 */
export function SlugInput(props: {
  id: string;
  organizationId: OrganizationId;
  slug: string;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const shownSlug = useSlug();
  const matches = useMatches();
  const saveSlug = useMutation({
    mutationFn: async (entered: string) => {
      const decoded = decodeSlug(entered.toLowerCase());
      if (Result.isFailure(decoded)) throw new Error(decoded.failure.message);
      return runApi((client) =>
        client.organization.changeSlug({
          params: { organizationId: props.organizationId },
          payload: { slug: decoded.success },
        }),
      );
    },
    onSuccess: async (slugChange) => {
      await queryClient.invalidateQueries({ queryKey: currentAccountQuery.queryKey });
      if (shownSlug !== props.slug) return;
      const here = matches.at(-1)?.pathname ?? `/${props.slug}`;
      await navigate({
        href: `/${slugChange.slug}${here.slice(props.slug.length + 1)}`,
        replace: true,
      });
    },
  });
  return (
    <SavingInput
      id={props.id}
      value={props.slug}
      disabled={props.disabled}
      onSave={saveSlug.mutateAsync}
    />
  );
}
