import { FillingBar } from "@sbx/ui/components/filling-bar";
import { Text } from "@sbx/ui/components/text";

/** The whole page while a new account's trial starts, under the wordmark they signed up with. */
export function SettingUpAccount() {
  return (
    <main className="grid min-h-svh animate-in place-content-center justify-items-center gap-6 duration-300 ease-out fade-in">
      <img src="/sbx-wordmark.svg" alt="sbx" className="h-10 dark:hidden" />
      <img src="/sbx-wordmark-white.svg" alt="sbx" className="hidden h-10 dark:block" />
      <FillingBar className="w-48" />
      <Text variant="aside" role="status">
        Setting up your account
      </Text>
    </main>
  );
}
