import type { BaseLayoutProps } from "fumadocs-ui/layouts/shared";

export function baseOptions(): BaseLayoutProps {
  return {
    nav: {
      title: (
        <>
          <img
            src="/sbx-intro.svg"
            alt="sbx"
            width={70}
            height={24}
            className="h-6 w-auto dark:hidden"
          />
          <img
            src="/sbx-intro-white.svg"
            alt="sbx"
            width={70}
            height={24}
            className="hidden h-6 w-auto dark:block"
          />
          <span className="text-sm text-muted-foreground">Docs</span>
        </>
      ),
      url: "/docs",
    },
    githubUrl: "https://github.com/sbxhq/sbx",
  };
}
