// The intro plays once on load and holds still for visitors who turn off motion; its letters are
// outlines, so it doesn't wait for Outfit. Width and height (its 2573 × 881 viewBox at 32px) reserve
// its space before it loads.
export function Logo({ loading }: { loading?: "lazy" }) {
  return (
    <a href="/" className="flex items-center">
      <img
        src="/sbx-intro.svg"
        alt="sbx"
        width={94}
        height={32}
        loading={loading}
        className="h-8 w-auto dark:hidden"
      />
      <img
        src="/sbx-intro-white.svg"
        alt="sbx"
        width={94}
        height={32}
        loading={loading}
        className="hidden h-8 w-auto dark:block"
      />
    </a>
  );
}
