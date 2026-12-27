import { AgentVendors, type AgentVendorId } from "@sbx/contract";

import type { AgentRunner } from "./AgentRunner.ts";
import { AmpRunner } from "./amp/AmpRunner.ts";
import { ClaudeRunner } from "./claude/ClaudeRunner.ts";
import { CursorRunner } from "./cursor/CursorRunner.ts";
import { DevinRunner } from "./devin/DevinRunner.ts";

/**
 * The registry of vendors' runners: everything that differs between vendors lives in their folder
 * (`runner/<id>/`), and adding one is a folder and a case here.
 */
export const agentRunnerOf = (agentVendorId: AgentVendorId): AgentRunner => {
  switch (agentVendorId) {
    case AgentVendors.Amp:
      return AmpRunner;
    case AgentVendors.Claude:
      return ClaudeRunner;
    case AgentVendors.Cursor:
      return CursorRunner;
    case AgentVendors.Devin:
      return DevinRunner;
  }
};
