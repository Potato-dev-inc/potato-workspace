import { describe, expect, it } from 'vitest';
import { chatCommand } from './chatCommands';

describe('chatCommand', () => {
  it('does what the person meant, for commands that are screens of the terminal', () => {
    expect(chatCommand('/login', [])).toBe('signIn');
    expect(chatCommand(' /clear ', [])).toBe('newChat');
    expect(chatCommand('/model', [])).toBe('pickers');
    expect(chatCommand('/mcp', [])).toBe('terminalOnly');
  });
  it('never lets a sign-out through to the agent, even when the agent offers it', () => {
    expect(chatCommand('/logout', [{ name: 'logout' }])).toBe('signOut');
  });
  it('sends what the agent offers, its own commands, and anything that says more', () => {
    expect(chatCommand('/status', [{ name: '/status' }])).toBeNull();
    expect(chatCommand('/review', [])).toBeNull();
    expect(chatCommand('/model opus', [])).toBeNull();
    expect(chatCommand('how do I /login', [])).toBeNull();
  });
});
