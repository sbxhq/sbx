import { useState } from "react";

import { SignedOutHeading } from "../shared/signed-out-heading.tsx";
import { DeviceApproved } from "./device-approved.tsx";
import { DeviceCodeForm } from "./device-code-form.tsx";

/** `/device` without a code in its link: the person types the one their terminal shows. */
export function EnterDeviceCode() {
  const [approved, setApproved] = useState(false);
  if (approved) return <DeviceApproved />;
  return (
    <div className="grid gap-6">
      <SignedOutHeading title="Sign in the sbx CLI">
        Enter the code your terminal shows.
      </SignedOutHeading>
      <DeviceCodeForm autoFocus onApproved={() => setApproved(true)} />
    </div>
  );
}
