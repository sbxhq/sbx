# Fumadocs

This site is built with [Fumadocs](https://fumadocs.dev) on TanStack Start. The APIs and conventions of Fumadocs may differ from your training data, so check its docs for the task at hand:

- Writing pages: https://fumadocs.dev/docs/tanstack-start/markdown.md
- Organizing pages and folders: https://fumadocs.dev/docs/tanstack-start/page-conventions.md
- Customizing the UI: https://fumadocs.dev/docs/tanstack-start/guides/customize-ui.md
- Changing the theme and colors: https://fumadocs.dev/docs/ui/theme.md
- Upgrading Fumadocs: https://fumadocs.dev/docs/tanstack-start/upgrade.md
- Other tasks: https://fumadocs.dev/llms.txt lists every docs page.

## Writing the docs

Every user-visible line here needs Batuhan's review before it is committed or published: show him
the copy first. Keep it very short, in plain Markdown (numbered `##` steps, tables, code blocks), so
the `.md` copies and `llms.txt` read cleanly; `Callout` and `Cards` sparingly. A page's
`description` is its meta description and search snippet; the page doesn't show it under the title.

Pages of one kind share one outline, so a reader finds the same thing in the same place:

- **A provider** (`content/docs/providers/<id>.mdx`): a one-row table (pause keeps, after a
  resume, events, you are), `## Connect` as `<Steps>` (get the key, linked to the provider's key
  page; paste it in sbx with its `connect-<id>` screenshot; a manual webhook's steps; the base
  image), then a `<Callout title="Good to know">`. Add it to `providers/meta.json` and as a row of
  the table in `providers/index.mdx`. Document a provider only once it is merged.
- **A service** (`content/docs/services/<id>.mdx`): a one-row table (each sandbox gets, starts
  with, options), `## Connect` as `<Steps>` (get a key; paste it in sbx), `## Use it` (a recipe with
  `services:` and `env:`, then a table of every output), `## Options` (a table of its `with` options
  from the contract's `service/fields.ts`, or "None."), then a `Good to know` callout. Add it to
  `services/meta.json` and the table in `services/index.mdx`.
- **An app over SSH** (`content/docs/remote-access/<id>.mdx`): a one-row table (needs, deep
  link, open it), `## Connect` as `<Steps>`, `## Deep link` (its URL pattern and an example, as
  `appLinkOf` in `apps/cli/src/ssh/commands.ts` builds it, or "None."), then a `Good to know`
  callout. Add it to `remote-access/meta.json` and the table in `remote-access/index.mdx`.
- **A guide** (the Set up and Use sections): one or two sentences on what it is, then a section per
  task, with the web app's way and the CLI's (`<Tabs>` where both take steps), and a `Good to know`
  callout last. There is no separate page of tips: a lesson goes on the page it belongs to.

Screenshots are the web app at `deviceScaleFactor: 2`, light and dark, as
`public/docs/screenshots/<name>-{light,dark}.webp`, with their sizes in
`src/components/screenshots.json`; `<Screenshot name alt />` shows them. Diagrams are components in
`src/components/diagrams.tsx`, in the theme's colors. A removed or renamed page gets a line in
`public/_redirects`.
