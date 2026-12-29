import type { AgentSessionType, AgentVendorDetails } from "@sbx/contract";
import { Button } from "@sbx/ui/components/button";
import { StepMarker } from "@sbx/ui/components/step-marker";
import { Tray, TrayRow, TrayRowText, TrayRowTitle } from "@sbx/ui/components/tray";
import { Text } from "@sbx/ui/components/text";
import { ArrowUpRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { CopyButton } from "../shared/copy-button.tsx";
import { KeyFields } from "../shared/key-fields.tsx";
import { codingAgentsGuideUrl } from "./coding-agents-guide-url.ts";

/**
 * Connecting a coding agent, in the order the vendor's page asks for it: make the key, add sbx's
 * session types in the same place, then paste the key here. A vendor that names the repository itself
 * has no session types, so that step is left out.
 */
export function AgentSetupSteps(props: {
  vendor: AgentVendorDetails;
  sessionTypes: ReadonlyArray<AgentSessionType>;
  value: string;
  onChange: (value: string) => void;
  error: string | null;
}) {
  const { vendor } = props;
  let sessionTypes = props.sessionTypes;
  if (vendor.sessionTypeStep === null) sessionTypes = [];
  let keyNumber = 3;
  if (sessionTypes.length === 0) keyNumber = 2;
  return (
    <ol className="grid gap-5">
      <Numbered number={1}>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          {vendor.keyStep}
          <Button
            type="button"
            variant="outline"
            size="sm"
            nativeButton={false}
            render={<a href={vendor.keyUrl} target="_blank" rel="noreferrer" />}
          >
            Open {vendor.name}
            <ArrowUpRightIcon data-icon="inline-end" />
          </Button>
        </div>
        <Text render={<p />} className="mt-1 text-pretty">
          {vendor.keyNote}{" "}
          <a
            href={codingAgentsGuideUrl}
            target="_blank"
            rel="noreferrer"
            className="ix-link whitespace-nowrap"
          >
            Read the docs
          </a>
        </Text>
      </Numbered>
      {sessionTypes.length > 0 && (
        <Numbered number={2}>
          <span className="grid gap-2">
            {vendor.sessionTypeStep}
            <Tray aria-label={vendor.sessionTypeLabel}>
              {sessionTypes.map((sessionType) => (
                <TrayRow key={sessionType.name}>
                  <TrayRowText className="flex-1">
                    <TrayRowTitle mono>
                      <code>{sessionType.name}</code>
                    </TrayRowTitle>
                  </TrayRowText>
                  <CopyButton value={sessionType.name} />
                </TrayRow>
              ))}
            </Tray>
          </span>
        </Numbered>
      )}
      <Numbered number={keyNumber}>
        <KeyFields
          keyParts={[`Paste the ${vendor.keyLabel.toLowerCase()}`]}
          values={[props.value]}
          onChange={(next) => props.onChange(next[0] ?? "")}
          error={props.error}
        />
      </Numbered>
    </ol>
  );
}

function Numbered(props: { number: number; children: ReactNode }) {
  return (
    <li className="flex gap-3 text-foreground">
      <StepMarker number={props.number} />
      <div className="min-w-0 flex-1">{props.children}</div>
    </li>
  );
}
