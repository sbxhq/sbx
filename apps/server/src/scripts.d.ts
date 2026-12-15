/** A shell script imported as text (`with { type: "text" }`), to run in a provider sandbox. */
declare module "*.sh" {
  const script: string;
  export default script;
}
