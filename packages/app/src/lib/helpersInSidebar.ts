// Helpers are listed under the agent that started them. Always on: the Settings switch was removed.
// shortcut: the off path (bar only) has no way to be reached outside tests; delete it when the bar is reworked.
import { useSyncExternalStore } from 'react';

let current = true;
const listeners = new Set<() => void>();

export const getHelpersInSidebar = (): boolean => current;

export function subscribeHelpersInSidebar(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Tests only. */
export function setHelpersInSidebar(on: boolean): void {
  current = on;
  for (const listener of listeners) listener();
}

export function useHelpersInSidebar(): [boolean, (on: boolean) => void] {
  return [useSyncExternalStore(subscribeHelpersInSidebar, getHelpersInSidebar, getHelpersInSidebar), setHelpersInSidebar];
}
