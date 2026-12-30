import { createFileRoute } from "@tanstack/react-router";

import { CreateTeam } from "../../../../organizations/create-team.tsx";

export const Route = createFileRoute("/_signed-in/_new-team/teams/new")({ component: CreateTeam });
