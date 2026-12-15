/**
 * GitHub's page for installing sbx's App, or choosing its repositories where it is installed. GitHub
 * hands `state` back to the App's setup URL, `/repositories`, which then returns to `returnPath`.
 */
export const githubInstallUrl = (slug: string, returnPath: string) => {
  const installUrl = new URL(`https://github.com/apps/${slug}/installations/new`);
  installUrl.searchParams.set("state", returnPath);
  return installUrl.href;
};
