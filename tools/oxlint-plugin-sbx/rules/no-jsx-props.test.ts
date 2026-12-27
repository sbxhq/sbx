import { describe, expect, it } from "vite-plus/test";

import { lintFixture } from "../test/lint-fixture.ts";

const lint = (source: string) =>
  lintFixture(source, { "sbx/no-jsx-props": "error" }, "src/sandboxes/sandbox-page.tsx");

const count = (output: string) => output.match(/no-jsx-props/gu)?.length ?? 0;

describe("sbx/no-jsx-props", () => {
  it("reports an element, a fragment or a component passed as a prop", () => {
    const linted = lint(
      'export const A = () => <RowMessage title="Failed" action={<RetryButton />} />;\n' +
        "export const B = () => <PageHeader meta={<>{link}</>} />;\n" +
        "export const C = () => <Badge icon={MailIcon} />;\n",
    );
    expect(count(linted.output)).toBe(3);
  });

  it("reports markup behind a condition and a render prop", () => {
    const linted = lint(
      'export const A = () => <Section title="X" action={shown && <Link to="/" />} />;\n' +
        "export const B = () => <List renderItem={(item) => <Row item={item} />} />;\n",
    );
    expect(count(linted.output)).toBe(2);
  });

  it("reports a component's props typed as markup, other than children", () => {
    const linted = lint(
      "export function Fact(props: { label: string; action?: React.ReactNode; icon: LucideIcon }) {\n" +
        "  return <dt>{props.label}</dt>;\n" +
        "}\n",
    );
    expect(count(linted.output)).toBe(2);
  });

  it("allows children, Base UI's render and Suspense's fallback", () => {
    expect(
      lint(
        "export function Row(props: { title: string; children: React.ReactNode }) {\n" +
          "  return (\n" +
          "    <Suspense fallback={<Skeleton />}>\n" +
          '      <Button render={<Link to="/" />} children={<span />}>{props.children}</Button>\n' +
          "    </Suspense>\n" +
          "  );\n" +
          "}\n",
      ).failed,
    ).toBe(false);
  });

  it("allows strings, values and handlers as props", () => {
    expect(
      lint(
        'export const A = () => <RowMessage title="Failed" detail={message} onRetry={() => refetch()} max={Infinity} />;\n',
      ).failed,
    ).toBe(false);
  });

  it("allows markup types in data that isn't a component's props", () => {
    expect(
      lint(
        "type SettingsEntry = { label: string; icon: LucideIcon };\n" +
          "export const entries: Array<SettingsEntry> = [];\n",
      ).failed,
    ).toBe(false);
  });
});
