import { describe, expect, it } from 'vitest';
import type { AddonStatus } from './acpAddon';
import { chatWay } from './chatFirst';

const addon = (state: AddonStatus['state']) => ({ state }) as AddonStatus;

describe('chatWay', () => {
  it('says what choosing Chat leads to', () => {
    expect(chatWay(false, undefined)).toBe('terminal');
    expect(chatWay(true, undefined)).toBe('chat'); // an agent that needs no add-on
    expect(chatWay(true, addon('installed'))).toBe('chat');
    for (const state of ['not_installed', 'installing', 'failed'] as const) expect(chatWay(true, addon(state))).toBe('addon');
  });
});
