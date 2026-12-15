import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@sbx/ui/components/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Spinner } from "@sbx/ui/components/spinner";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@sbx/ui/components/table";
import { FolderGit2Icon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { AddRepositoryDialog } from "./add-repository-dialog.tsx";
import { RepositoryRow } from "./repository-row.tsx";
import { useRepositories } from "./use-repositories.ts";

export function RepositoriesCard({ adding }: { adding: boolean }) {
  const repositories = useRepositories();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Repositories</CardTitle>
        <CardDescription>What sbx builds sandboxes from.</CardDescription>
        <CardAction>
          <AddRepositoryDialog defaultOpen={adding} />
        </CardAction>
      </CardHeader>
      <CardContent>
        {repositories.isPending && <Spinner />}
        {repositories.isError && (
          <Alert variant="destructive">
            <AlertTitle>Could not load the repositories</AlertTitle>
            <AlertDescription>{errorMessage(repositories.error)}</AlertDescription>
          </Alert>
        )}
        {repositories.isSuccess && repositories.data.length === 0 && (
          <Empty>
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <FolderGit2Icon />
              </EmptyMedia>
              <EmptyTitle>No repositories yet</EmptyTitle>
              <EmptyDescription>Add one, then write its recipe.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
        {repositories.isSuccess && repositories.data.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Repository</TableHead>
                <TableHead>Default branch</TableHead>
                <TableHead>Runs on</TableHead>
                <TableHead>Recipe</TableHead>
                <TableHead className="w-0" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {repositories.data.map((organizationRepository) => (
                <RepositoryRow
                  key={organizationRepository.id}
                  repository={organizationRepository}
                />
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
