/** A Markdown file, imported as the HTML it renders to (vite.config.ts). */
declare module "*.md" {
  const html: string;
  export default html;
}
