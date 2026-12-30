import { StepMarker, StepTab } from "@sbx/ui/components/step-marker";

/**
 * The steps of a setup in a row, each opening its own: Get started's and a repository's Set up.
 */
export function SetupSteps<Step extends string>(props: {
  steps: ReadonlyArray<{ id: Step; label: string; done: boolean; reachable: boolean }>;
  current: Step;
  onOpen: (step: Step) => void;
}) {
  return (
    <ol className="flex flex-wrap gap-x-4 gap-y-2" aria-label="Steps">
      {props.steps.map((each, index) => (
        <li key={each.id}>
          <StepTab
            disabled={!each.reachable}
            aria-current={currentOf(each.id === props.current)}
            onClick={() => props.onOpen(each.id)}
            aria-label={each.label}
            className="group/step flex items-center gap-2"
          >
            <StepMarker
              state={markerStateOf(each.done, each.id === props.current)}
              number={index + 1}
            />
            <span className="hidden group-aria-[current=step]/step:inline xl:inline">
              {each.label}
            </span>
          </StepTab>
        </li>
      ))}
    </ol>
  );
}

const markerStateOf = (done: boolean, current: boolean) => {
  if (done) return "done";
  if (current) return "current";
  return "next";
};

const currentOf = (current: boolean) => {
  if (current) return "step";
  return undefined;
};
