import * as Schema from "effect/Schema";
import { createContext, use, useEffect, useState, type ReactNode } from "react";

export const Theme = Schema.Literals(["light", "dark", "system"]);
export type Theme = typeof Theme.Type;

const storageKey = "sbx-theme";

export const isTheme = Schema.is(Theme);

const storedTheme = (): Theme => {
  try {
    const savedTheme = localStorage.getItem(storageKey);
    if (isTheme(savedTheme)) return savedTheme;
    return "system";
  } catch {
    return "system";
  }
};

const storeTheme = (theme: Theme) => {
  try {
    localStorage.setItem(storageKey, theme);
  } catch {
    return;
  }
};

const ThemeContext = createContext<{ theme: Theme; setTheme: (theme: Theme) => void }>({
  theme: "system",
  setTheme: () => undefined,
});

export function ThemeProvider(props: { children: ReactNode }) {
  const [theme, setTheme] = useState(storedTheme);

  useEffect(() => {
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      let dark = theme === "dark";
      if (theme === "system") dark = prefersDark.matches;
      document.documentElement.classList.toggle("dark", dark);
    };
    apply();
    prefersDark.addEventListener("change", apply);
    return () => prefersDark.removeEventListener("change", apply);
  }, [theme]);

  const choose = (chosenTheme: Theme) => {
    storeTheme(chosenTheme);
    setTheme(chosenTheme);
  };

  return <ThemeContext value={{ theme, setTheme: choose }}>{props.children}</ThemeContext>;
}

export const useTheme = () => use(ThemeContext);
