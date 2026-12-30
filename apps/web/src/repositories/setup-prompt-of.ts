import { type RepositoryDetails, fullNameOf } from "@sbx/contract";

/**
 * What a person pastes into their coding agent, in the repository's checkout: every step goes
 * through the sbx CLI, so the Setup guide sees each one land. Keys and secrets never pass through
 * the agent's chat: the person connects services and adds outside accounts' credentials in the web
 * app, which has no tabs while the setup is open, so the agent gives the link to where they go.
 */
export const setupPromptOf = (
  repositoryDetails: RepositoryDetails,
  origin: string,
  email: string,
) => {
  const fullName = fullNameOf(repositoryDetails);
  const variablesUrl = `${origin}/repositories/${repositoryDetails.id}?tab=variables`;
  return `Set up sbx for ${fullName}, the repository in this checkout, and start its first sandbox.

1. If \`sbx --version\` fails, install it: \`curl -fsSL ${origin}/install.sh | sh\`.
2. Run \`sbx whoami\`. If it names ${email} on ${origin}, go on to step 3.
   If it names someone else there, run \`sbx logout\`. Then run \`sbx login ${origin}\`,
   show me its link and code, and wait until I approve it.
3. Run \`sbx recipe prompt ${fullName}\` and follow it to write the recipe. Saving it
   lists what each service still needs.
4. If services the app needs aren't connected, tell me all of them and wait. I connect
   them in sbx, so never ask for a key. Then run \`sbx service list\` again: it shows
   the projects or databases to name in the recipe. Name them and save it.
5. Give the app's settings their values as that guide says, and make up the passwords and
   keys only this app uses. Ask me only for outside credentials the app can't start
   without: tell me all their names and wait until I have added them at
   ${variablesUrl}.
6. Once every service and secret is there, run \`sbx sandbox create ${fullName} --wait\`
   and give me the preview link. If the sandbox fails or gets stuck, the command says why
   and what to do: try again, fix the recipe, or stop. Do that, and stop when the same
   error comes back. It works only once the app is up and its health checks
   pass. If you stop before that, start your report with "The app isn't running", then
   say why and what is left.
7. Show me the hiccups in \`.sbx/hiccups.md\`, whether or not the app came up, and ask
   whether to send them as feedback. Keep the file until I have answered.`;
};
