import {
  type ConnectionDetails,
  type RepositoryDetails,
  type RepositoryId,
  fullNameOf,
} from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { Tray, TrayRow, TrayRowText } from "@sbx/ui/components/tray";

import { useSlug } from "../organizations/use-slug.ts";
import { RepositoryPicker } from "../repositories/repository-picker.tsx";
import { RunsOn } from "../repositories/runs-on.tsx";

/**
 * The repository step: the repository picked, with where it runs when there is a choice; or the
 * team's repositories to pick from, then GitHub's to add one, which runs on the first provider.
 */
export function RepositoryStep(props: {
  repositories: ReadonlyArray<RepositoryDetails>;
  connections: ReadonlyArray<ConnectionDetails>;
  picked: RepositoryDetails | undefined;
  changing: boolean;
  onChoose: (repositoryId: RepositoryId) => void;
  onChange: () => void;
}) {
  const slug = useSlug();
  const { picked } = props;
  if (picked !== undefined && !props.changing) {
    return (
      <div className="grid gap-6">
        <Tray>
          <TrayRow>
            <TrayRowText
              className="flex-1"
              title={fullNameOf(picked)}
              detail={picked.defaultBranch}
            />
            <Button variant="ghost" onClick={props.onChange}>
              Change
            </Button>
          </TrayRow>
        </Tray>
        {(props.connections.length > 1 || picked.connectionId === null) && (
          <RunsOn repository={picked} />
        )}
      </div>
    );
  }
  return (
    <div className="grid gap-3">
      {props.repositories.length > 0 && (
        <Tray aria-label="Your team's repositories">
          {props.repositories.map((repository) => (
            <TrayRow key={repository.id}>
              <TrayRowText
                className="flex-1"
                title={fullNameOf(repository)}
                detail={repository.defaultBranch}
              />
              <Button variant="outline" onClick={() => props.onChoose(repository.id)}>
                Pick
              </Button>
            </TrayRow>
          ))}
        </Tray>
      )}
      <RepositoryPicker
        connectionId={props.connections[0]?.id ?? null}
        returnPath={`/${slug}/get-started`}
        onAdded={async (repository) => props.onChoose(repository.id)}
      />
    </div>
  );
}
