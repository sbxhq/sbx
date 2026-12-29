/**
 * What went wrong, from the `error` Better Auth puts on the page GitHub's sign-in returns to
 * (its OAuth callback codes, and GitHub's own `access_denied`).
 */
export const githubSignInErrorMessage = (code: string): string => {
  switch (code) {
    case "access_denied":
      return "GitHub didn't authorize sbx, so nothing changed.";
    case "account_not_linked":
      return "An sbx account already has this GitHub account's address, but hasn't confirmed it. Confirm it from the email sbx sent, or sign in with your password and link GitHub under Settings → Profile.";
    case "account_already_linked_to_different_user":
      return "This GitHub account is already linked to another person in sbx.";
    case "unable_to_link_account":
      return "sbx couldn't link this GitHub account. A GitHub account links to one person, and a person links one GitHub account: unlink the other one first.";
    case "sign_up_closed":
      return "Signing up here is by invitation only.";
    case "email_not_found":
      return "GitHub has no verified email address for this account. Verify one on GitHub, then try again.";
    default:
      return `Signing in with GitHub failed (${code}).`;
  }
};
