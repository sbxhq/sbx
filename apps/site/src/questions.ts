import { PLAN_NAMES, Plans } from "@sbx/contract/billing/fields";

export type Question = { question: string; answer: string; docs: string };

// In the order someone deciding asks them: what it is, whether it fits, whether it's safe, what it costs.
export const questions: ReadonlyArray<Question> = [
  {
    question: "What is sbx?",
    answer: "The open-source orchestrator that turns any sandbox into your dev environment.",
    docs: "/docs",
  },
  {
    question: "What's in a sandbox?",
    answer:
      "Your app's processes, its own branch of each service and a preview link for each port.",
    docs: "/docs/sandboxes",
  },
  {
    question: "Do I need Docker?",
    answer: "No. One recipe file says how your app runs, and your agent writes it.",
    docs: "/docs/recipes",
  },
  {
    question: "Does it work with my coding agent?",
    answer: "Yes. Any agent that can use a terminal or SSH.",
    docs: "/docs/coding-agents",
  },
  {
    question: "Does every pull request get a sandbox?",
    answer: `On ${PLAN_NAMES[Plans.Pro]} and ${PLAN_NAMES[Plans.Team]}, yes, with its preview link in a comment.`,
    docs: "/docs/github",
  },
  {
    question: "Will agents touch my production database?",
    answer: "No. Every sandbox gets its own branch of each service.",
    docs: "/docs/services",
  },
  {
    question: "Where do my secrets live?",
    answer: "In a secret store, never in your repository or sbx's database.",
    docs: "/docs/environment-variables",
  },
  {
    question: "Who pays for the compute?",
    answer: "You do, directly. Sandboxes run on your own provider account.",
    docs: "/docs/providers",
  },
  {
    question: "What happens to idle sandboxes?",
    answer: "sbx pauses them, and they wake up when you come back.",
    docs: "/docs/sandboxes",
  },
  {
    question: "Can I try it before paying?",
    answer: `Yes. ${PLAN_NAMES[Plans.Free]} has no time limit, and ${PLAN_NAMES[Plans.Pro]} and ${PLAN_NAMES[Plans.Team]} start with a 14-day trial.`,
    docs: "/docs/teams-and-billing",
  },
];
