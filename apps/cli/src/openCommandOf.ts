import { platform } from "node:os";

import { ChildProcess } from "effect/process";

/** Opens a link in the app the system has for it: a browser, or an editor for its own scheme. */
export const openCommandOf = (target: string) => {
  if (platform() === "darwin") return ChildProcess.make("open", [target]);
  if (platform() === "win32") {
    return ChildProcess.make("rundll32", ["url.dll,FileProtocolHandler", target]);
  }
  return ChildProcess.make("xdg-open", [target]);
};
