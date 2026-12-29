/**
 * What a person pastes into their coding agent, in the repository's checkout: every step goes
 * through the sbx CLI, so the Setup guide sees each one land. Keys and secrets never pass through
 * the agent's chat: the person connects services and adds outside accounts' credentials in the web
 * app.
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
   accounts there. If any are missing, tell me all of them at once and wait until I say
   they are connected. I connect them in sbx, so never ask me to paste a key here.
5. Give the app's settings their values as that guide says, and make up the passwords and
   keys that only this app uses. Ask me only for credentials from an outside account that
   the app can't start without: tell me all their names at once and wait until I have
   added them in sbx.
6. Once every service and secret is there, run \`sbx sandbox create ${fullName} --wait\`
   and give me the preview link it prints. If the app doesn't come up, read the error,
   fix the recipe, save it and try again. It works only once the app is up and its health
   checks pass. If you have to stop before that, start your report with "The app isn't
   running", then say why and what is left to do.
7. Show me the hiccups you noted for sbx in \`.sbx/hiccups.md\`, whether or not the app came
   up, and ask whether to send them as feedback, as the guide says. Keep the file until I
   have answered.`;
