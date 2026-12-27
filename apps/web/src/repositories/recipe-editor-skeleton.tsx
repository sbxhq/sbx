import { Tray, TrayRowText } from "@sbx/ui/components/tray";

import { Section } from "../shared/section.tsx";
import { SectionHeader } from "../shared/section-header.tsx";
import { SkeletonRows } from "../shared/skeleton-rows.tsx";

/** The recipe editor before its code or the recipe has arrived, at the editor's height. */
export function RecipeEditorSkeleton() {
  return (
    <Section>
      <SectionHeader title="Recipe" hideTitle />
      <Tray>
        <SkeletonRows count={1}>
          <TrayRowText title=".sbx/sbx.yaml" detail="Loading" className="h-72" />
        </SkeletonRows>
      </Tray>
    </Section>
  );
}
