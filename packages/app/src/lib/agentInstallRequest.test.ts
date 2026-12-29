import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerInstallOpener, requestAgentInstall, takeInstallRequest } from './agentInstallRequest';

afterEach(() => registerInstallOpener(null));

describe('Install beside an agent that is not here', () => {
  it('opens the page once for that agent, and says so when there is no page to open', () => {
    expect(requestAgentInstall('codex')).toBe(false);
    expect(takeInstallRequest()).toBeNull();
    const open = vi.fn();
    registerInstallOpener(open);
    expect(requestAgentInstall('codex')).toBe(true);
    expect(open).toHaveBeenCalledTimes(1);
    expect(takeInstallRequest()).toBe('codex');
    expect(takeInstallRequest()).toBeNull();
  });
});
