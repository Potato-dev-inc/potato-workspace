// Commands people know from the agent's terminal, typed in a chat. Some are screens of that terminal: in a chat they did nothing,
// or something else than the person expected (Claude's /clear forgot the talk while it stayed on screen; Codex's /logout signed the
// whole PC out at once; Codex's /model went to the model as words). Each one does here what the person meant, or says where it is.
import type { Host } from './host/host';
export type ChatCommand =
  /** The agent's own sign-in, in the app's sheet. */
  | 'signIn'
  /** The agent's page in Settings, where Sign out asks first. */
  | 'signOut'
  /** A new chat of the same agent in the same folder. */
  | 'newChat'
  /** The pickers under the message box. */
  | 'pickers'
  /** Only the terminal has it. */
  | 'terminalOnly';

const SAME: Record<string, ChatCommand> = { login: 'signIn', logout: 'signOut', clear: 'newChat', new: 'newChat', reset: 'newChat', model: 'pickers', models: 'pickers', permissions: 'pickers', approvals: 'pickers', effort: 'pickers' };
const TERMINAL_SCREENS = new Set(['config', 'mcp', 'agents', 'resume', 'doctor', 'plugin', 'plugins', 'memory', 'help', 'status', 'cost', 'usage', 'hooks', 'theme', 'vim', 'ide', 'add-dir', 'terminal-setup', 'exit', 'quit']);

/**
 * What a bare "/word" means in this chat; null: send it as it is. `offered` is what the agent says its chat can do: those are sent,
 * except a sign-in, a sign-out and a fresh start, which are the app's to do.
 */
export function chatCommand(text: string, offered: readonly { name: string }[]): ChatCommand | null {
  const word = /^\/([a-z][a-z-]*)\s*$/i.exec(text.trim())?.[1].toLowerCase();
  if (!word) return null;
  const known = SAME[word] ?? null;
  if (known === 'signIn' || known === 'signOut' || known === 'newChat') return known;
  if (offered.some((c) => c.name.replace(/^\/+/, '').toLowerCase() === word)) return null;
  return known ?? (TERMINAL_SCREENS.has(word) ? 'terminalOnly' : null);
}

/** The app can sign in, open a key or start a chat only for the agents of this PC. */
export const onThisPc = (host: Host): boolean => host.place.kind === 'local';
