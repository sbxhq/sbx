import type { ServiceKind } from "@sbx/contract";
import {
  ChartColumnIcon,
  DatabaseIcon,
  DatabaseZapIcon,
  HardDriveIcon,
  KeyRoundIcon,
  type LucideIcon,
  SearchIcon,
  SparklesIcon,
} from "lucide-react";

/** What a service makes per sandbox, as an icon, in the sandbox diagram of the signed-out pages. */
export const SERVICE_ICONS: Record<ServiceKind, LucideIcon> = {
  database: DatabaseIcon,
  cache: DatabaseZapIcon,
  storage: HardDriveIcon,
  search: SearchIcon,
  ai: SparklesIcon,
  analytics: ChartColumnIcon,
  secrets: KeyRoundIcon,
};
