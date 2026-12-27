// Types for interaction-states.js, copied as is from the interaction-states skill.

export type PendingOptions = {
  delay?: number;
  min?: number;
  hold?: number;
  /** The work moves to another page: the spinner stays until it does, with no check. */
  leavesPage?: boolean;
  say?: { loading?: string; success?: string };
  error?: string | false | ((error: Error) => string | false);
};

export function guard(): void;
export function status(
  element: HTMLElement,
  state: "idle" | "loading" | "success",
  options?: { say?: string; duration?: number },
): Animation[];
export function toggle(element: HTMLElement, on?: boolean): Animation[];
export function confirm<A>(
  element: HTMLElement,
  work: () => Promise<A>,
  options?: PendingOptions & { timeout?: number; label?: string },
): Promise<A> | null;
export function disarm(element: HTMLElement, options?: { duration?: number }): Animation[];
export function pending<A>(
  element: HTMLElement,
  work: () => Promise<A>,
  options?: PendingOptions,
): Promise<A>;
export function press(element: HTMLElement, options?: { min?: number }): () => void;
export function invalid(
  element: HTMLElement,
  message: string | null,
  options?: {
    focus?: boolean;
    shake?: boolean;
    after?: HTMLElement;
    valid?: (value: string) => boolean;
    duration?: number;
  },
): Animation[];
