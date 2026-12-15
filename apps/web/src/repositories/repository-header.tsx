import type { RepositoryId } from "@sbx/contract";
import { Badge } from "@sbx/ui/components/badge";
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@sbx/ui/components/breadcrumb";
import { Link } from "@tanstack/react-router";

import { useRepository } from "./use-repository.ts";

export function RepositoryHeader(props: { readonly repositoryId: RepositoryId }) {
  const repository = useRepository(props.repositoryId);
  const title = repository.data && `${repository.data.owner}/${repository.data.name}`;
  return (
    <div className="flex items-center justify-between gap-2">
      <Breadcrumb>
        <BreadcrumbList>
          <BreadcrumbItem>
            <BreadcrumbLink render={<Link to="/repositories" />}>Repositories</BreadcrumbLink>
          </BreadcrumbItem>
          <BreadcrumbSeparator />
          <BreadcrumbItem>
            <BreadcrumbPage>{title ?? "Repository"}</BreadcrumbPage>
          </BreadcrumbItem>
        </BreadcrumbList>
      </Breadcrumb>
      {repository.data && <Badge variant="outline">{repository.data.defaultBranch}</Badge>}
    </div>
  );
}
