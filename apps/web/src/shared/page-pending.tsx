import { Tray, TrayRowText } from "@sbx/ui/components/tray";

import { PageHeader } from "./page-header.tsx";
import { PageActions } from "./page-actions.tsx";
import { PageTitle } from "./page-title.tsx";
import { PageTitleBar } from "./page-title-bar.tsx";
import { PageMain } from "./page-main.tsx";
import { SkeletonRows } from "./skeleton-rows.tsx";

/**
 * A page whose route still reads what it needs before it draws: its heading's place and a tray of
 * skeleton rows, so the shell beside it never stands empty.
 */
export function PagePending() {
  return (
    <>
      <PageHeader>
        <PageTitleBar>
          <PageTitle title={undefined} />
          <PageActions />
        </PageTitleBar>
      </PageHeader>
      <PageMain>
        <Tray>
          <SkeletonRows count={3}>
            <TrayRowText title="Loading" detail="Reading the page" />
          </SkeletonRows>
        </Tray>
      </PageMain>
    </>
  );
}
