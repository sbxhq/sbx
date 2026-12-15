import { Alert, AlertDescription, AlertTitle } from "@sbx/ui/components/alert";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@sbx/ui/components/empty";
import { Spinner } from "@sbx/ui/components/spinner";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@sbx/ui/components/table";
import { InboxIcon } from "lucide-react";

import { errorMessage } from "../account/auth-client.ts";
import { DeadLetterRow } from "./dead-letter-row.tsx";
import { useDeadLetters } from "./use-dead-letters.ts";

export function DeadLettersSection() {
  const deadLetters = useDeadLetters();

  if (deadLetters.isPending) return <Spinner />;
  if (deadLetters.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load dead letters</AlertTitle>
        <AlertDescription>{errorMessage(deadLetters.error)}</AlertDescription>
      </Alert>
    );
  }
  if (deadLetters.data.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <InboxIcon />
          </EmptyMedia>
          <EmptyTitle>No dead letters</EmptyTitle>
          <EmptyDescription>
            Every call and job sbx gave up on has been dealt with.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground">
        Calls to providers and services, and sbx's own jobs, that still failed after all their
        retries. Nothing retries them on its own.
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Call</TableHead>
            <TableHead>At</TableHead>
            <TableHead>Last error</TableHead>
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {deadLetters.data.map((deadLetter) => (
            <DeadLetterRow key={deadLetter.id} deadLetter={deadLetter} />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
