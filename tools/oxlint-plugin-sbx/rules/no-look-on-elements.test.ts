import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/no-look-on-elements": "error" }, "src/people/row.tsx");

const component = (jsx: string) => `export const A = () => ${jsx};\n`;

describe("sbx/no-look-on-elements", () => {
  it("reports text size, weight and tracking on an element", () => {
    for (const token of ["text-sm", "font-medium", "tracking-tight", "md:text-3xl"]) {
      const linted = lint(component(`<span className="truncate ${token}">Ada</span>`));
      expect(linted.failed).toBe(true);
      expect(linted.output).toContain("@sbx/ui");
    }
  });

  it("reports a surface drawn by hand: radius, ring, shadow and tints", () => {
    for (const token of [
      "rounded-lg",
      "ring-1",
      "shadow-xs",
      "bg-primary/5",
      "border-foreground/15",
    ]) {
      expect(lint(component(`<div className="p-3 ${token}" />`)).failed).toBe(true);
    }
  });

  it("reports classes in cn() and conditionals", () => {
    expect(lint(component('<p className={cn("grid", on && "text-xs")} />')).failed).toBe(true);
    expect(lint(component('<p className={on ? "font-medium" : "grid"} />')).failed).toBe(true);
  });

  it("reports a font moved onto the element that fills an @sbx/ui component", () => {
    const linted = lint(
      'import { TabsTrigger } from "@sbx/ui/components/tabs";\n' +
        component(
          '<TabsTrigger value="a"><span className="font-mono">sbx.yaml</span></TabsTrigger>',
        ),
    );
    expect(linted.failed).toBe(true);
    expect(linted.output).toContain("restyles <TabsTrigger> from inside");
  });

  it("allows a font on an element beside others inside a component", () => {
    expect(
      lint(
        'import { TabsTrigger } from "@sbx/ui/components/tabs";\n' +
          component(
            '<TabsTrigger value="a"><Icon /><span className="font-mono">sbx.yaml</span></TabsTrigger>',
          ),
      ).failed,
    ).toBe(false);
  });

  it("allows layout, spacing and plain theme colors on elements", () => {
    expect(
      lint(
        component(
          '<div className="flex min-w-0 items-center gap-2 px-3 text-muted-foreground bg-muted border-b ring-offset-2 truncate font-mono">x</div>',
        ),
      ).failed,
    ).toBe(false);
  });

  it("leaves components alone; no-restyle checks them", () => {
    expect(lint(component('<Badge className="text-sm rounded-full" />')).failed).toBe(false);
  });
});
