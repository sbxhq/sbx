/** A shell script imported as text (`with { type: "text" }`), run in a sandbox over SSH. */
declare module "*.sh" {
  const script: string;
  export default script;
}
