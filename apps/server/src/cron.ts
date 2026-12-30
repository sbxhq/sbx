import * as Cron from "effect/Cron";

/** In UTC. One Cron Trigger fires every minute and runs what is due in a `Maintenance` Workflow. */
const schedules = [
  { name: "SandboxIdlePause", expression: "* * * * *" },
  { name: "OrganizationDeletionResume", expression: "* * * * *" },
  { name: "SandboxReconcile", expression: "0 * * * *" },
  { name: "OutboxRetention", expression: "0 * * * *" },
  { name: "GitHubReconcile", expression: "30 * * * *" },
  { name: "BillingReconcile", expression: "*/5 * * * *" },
  { name: "AgentControllerReconcile", expression: "15 * * * *" },
  { name: "AgentSessionCleanup", expression: "20 * * * *" },
  { name: "TunnelIdleClose", expression: "5 * * * *" },
  { name: "BaseImageRebuild", expression: "0 2 * * *" },
  { name: "TemplateRefresh", expression: "0 3 * * *" },
] as const;

export type ScheduledJobName = (typeof schedules)[number]["name"];

const parsedSchedules = schedules.map(({ name, expression }) => ({
  name,
  cron: Cron.parseUnsafe(expression, "UTC"),
}));

/** The UTC minute a trigger belongs to, even when it fires, or its Workflow runs, late. */
export const minuteOf = (scheduledTime: number) => Math.floor(scheduledTime / 60_000) * 60_000;

export const scheduledJobsAt = (scheduledTime: number): ReadonlyArray<ScheduledJobName> => {
  const minute = minuteOf(scheduledTime);
  return parsedSchedules.filter(({ cron }) => Cron.match(cron, minute)).map(({ name }) => name);
};
