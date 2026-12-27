/** A shell script imported as text (`with { type: "text" }`), run by a controller. */
declare module "*.sh" {
  const script: string;
  export default script;
}
