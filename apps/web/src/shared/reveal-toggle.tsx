import { InputGroupAddon, InputGroupButton } from "@sbx/ui/components/input-group";
import { EyeIcon, EyeOffIcon } from "lucide-react";

/** The eye at the end of a secret input: shows what it holds, or hides it again. */
export function RevealToggle(props: { shown: boolean; what: string; onToggle: () => void }) {
  let label = `Show ${props.what}`;
  if (props.shown) label = `Hide ${props.what}`;
  return (
    <InputGroupAddon align="inline-end">
      <InputGroupButton
        size="icon-xs"
        aria-label={label}
        aria-pressed={props.shown}
        onClick={props.onToggle}
      >
        {props.shown && <EyeOffIcon />}
        {!props.shown && <EyeIcon />}
      </InputGroupButton>
    </InputGroupAddon>
  );
}
