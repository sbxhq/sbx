import { Link } from "@tanstack/react-router";

// The letters are outlines, so the logo looks the same whether or not Outfit has loaded.
export function SbxWordmark() {
  return (
    <Link to="/" className="mb-6 flex justify-center">
      <img src="/sbx-wordmark.svg" alt="sbx" className="h-8 dark:hidden" />
      <img src="/sbx-wordmark-white.svg" alt="sbx" className="hidden h-8 dark:block" />
    </Link>
  );
}
