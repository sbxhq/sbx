/**
 * What a person pastes into their coding agent, in the repository's checkout: every step goes
 * through the sbx CLI, so the Setup guide sees each one land. Keys and secrets never pass through
 * the agent's chat: the person connects services and adds secret values in the web app.
 */
export const setupPromptOf = (
  fullName: string,
  origin: string,
) => `Set up sbx for ${fullName}, the repository in this checkout, and start its first sandbox.

1. Run \`sbx --version\`. If sbx isn't installed, install it with
   \`curl -fsSL ${origin}/install.sh | sh\`.
2. Run \`sbx login ${origin}\`. It opens a page where I approve the sign-in. Wait until I have.
3. Run \`sbx recipe prompt ${fullName}\` and follow what it prints to write the recipe.
   Check it with \`sbx recipe check\`, then save it with \`sbx recipe save ${fullName}\`.
4. If the app needs a database or another service, run \`sbx service list\` and use the
   accounts there. If one is missing, tell me which one to connect. I connect it in sbx,
   so never ask me to paste its key here.
5. List the environment variables the app needs. Set the ones that aren't secret with
   \`sbx env set ${fullName} <name>\`. For secrets, tell me their names and I add them in sbx.
6. Run \`sbx sandbox create ${fullName} --wait\` and give me the preview link it prints.
   If the app doesn't come up, read the error, fix the recipe, save it and try again.`;
