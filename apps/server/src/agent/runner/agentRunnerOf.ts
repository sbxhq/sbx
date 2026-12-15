import { AgentVendors, type AgentVendorId } from "@sbx/contract";

import type { AgentRunner } from "./AgentRunner.ts";
import { AmpRunner } from "./amp/AmpRunner.ts";

/**
 * The registry of vendors' runners: everything that differs between vendors lives in their folder
 * (`runner/<id>/`), and adding one is a folder and a case here.
 */
export const agentRunnerOf = (agentVendorId: AgentVendorId): AgentRunner => {
  switch (agentVendorId) {
    case AgentVendors.Amp:
      return AmpRunner;
  }
};
