import { AgentVendors, type AgentVendorId } from "@sbx/contract";

import { AmpController } from "./amp/AmpController.ts";
import { ClaudeController } from "./claude/ClaudeController.ts";
import { CursorController } from "./cursor/CursorController.ts";
import { DevinController } from "./devin/DevinController.ts";
import type { VendorController } from "./VendorController.ts";

/**
 * The registry of vendors' controllers: everything that differs between vendors inside the
 * container lives in their folder (`controller/<id>/`), and adding one is a folder and a case here.
 */
export const controllerOf = (agentVendorId: AgentVendorId): VendorController => {
  switch (agentVendorId) {
    case AgentVendors.Amp:
      return AmpController;
    case AgentVendors.Claude:
      return ClaudeController;
    case AgentVendors.Cursor:
      return CursorController;
    case AgentVendors.Devin:
      return DevinController;
  }
};
