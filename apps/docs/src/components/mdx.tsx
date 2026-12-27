import defaultMdxComponents from "fumadocs-ui/mdx";
import { Step, Steps } from "fumadocs-ui/components/steps";
import { Tab, Tabs } from "fumadocs-ui/components/tabs";
import type { MDXComponents } from "mdx/types";
import { AgentSessions, HowSbxWorks, RemoteAccess, RecipeFlow, SandboxStates } from "./diagrams";
import { AnnotatedRecipe } from "./annotated-recipe";
import { Experimental } from "./experimental";
import { Screenshot } from "./screenshot";

export function useMDXComponents(extraMDXComponents?: MDXComponents): MDXComponents {
  return {
    ...defaultMdxComponents,
    Step,
    Steps,
    Tab,
    Tabs,
    Screenshot,
    Experimental,
    AnnotatedRecipe,
    AgentSessions,
    HowSbxWorks,
    RemoteAccess,
    RecipeFlow,
    SandboxStates,
    ...extraMDXComponents,
  };
}

declare global {
  type MDXProvidedComponents = ReturnType<typeof useMDXComponents>;
}
