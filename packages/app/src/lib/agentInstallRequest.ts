// "Install" beside an agent that is not here, from any screen: Set up agents opens with that agent's install sheet (the exact
// command, then Run). The cockpit registers how to show that page; without one (the separate Settings window) the caller gets false.
let opener: (() => void) | null = null;
let wanted: string | null = null;

export function registerInstallOpener(open: (() => void) | null): void {
  opener = open;
}

/** Whether `requestAgentInstall` can open anything from here. */
export const canRequestInstall = (): boolean => opener !== null;

/** Shows the install sheet of `agentId`. False when no cockpit is listening. */
export function requestAgentInstall(agentId: string): boolean {
  if (!opener) return false;
  wanted = agentId;
  opener();
  return true;
}

/** The agent Set up agents was opened for; asking clears it. */
export function takeInstallRequest(): string | null {
  const id = wanted;
  wanted = null;
  return id;
}
