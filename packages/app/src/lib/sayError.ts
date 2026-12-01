// One place that turns anything a screen catches (an Error, a string, a backend `{ code, message }`, nothing at
// all) into a sentence a person can read. The raw text goes in `details` for a Details area or a log, never
// in `text` when it looks like a programmer's message ("Cannot read properties of null", "[object Object]").

import { t, type MessageKey } from '../i18n';

// The English sentinel: some screens compare with it by identity. The sentence a person sees is t('common.err.generic').
export const GENERIC_ERROR = 'Something went wrong. Try again.';

export interface SaidError {
  /** The plain sentence to show. */
  text: string;
  /** The raw text for a Details area or the log. May be empty. */
  details: string;
}

/** Backend codes that have a plain sentence. A code not listed here shows the backend's own sentence. */
const CODE_KEYS: Readonly<Record<string, MessageKey>> = {
  WORKSPACE_TRUST_DECLINED: 'common.err.trustDeclined',
  AGENT_EXITED: 'common.err.agentExited',
  AGENT_NOT_INSTALLED: 'common.err.notInstalled',
  PANE_NOT_READY: 'common.err.notReady',
  PROMPT_NOT_SUBMITTED: 'common.err.promptNotSubmitted',
};

/** Things only a programmer should read: JS engine messages, stack lines, serialised objects. */
const TECHNICAL = [
  /cannot (read|set|destructure) propert/i,
  /\bis not (a function|defined|iterable|a constructor)\b/i,
  /\bundefined is not\b/i,
  /\b(null|undefined) (is not|has no)\b/i,
  /\[object \w+\]/,
  /^(Type|Reference|Range|Syntax|Eval|URI)Error\b/,
  /\bUnexpected (token|end of JSON|identifier)/i,
  /^\s*at\s.+\(.*:\d+:\d+\)/m,
  /\bTauri command unavailable\b/i,
  /\binvalid args `/i,
  /\bmissing required key\b/i,
  /\bunknown pane:/i,
  /\bfailed to fetch\b/i,
  /\bload failed\b/i,
  /\bNetworkError\b/i,
];

const CODE_PREFIX = /^([A-Z][A-Z0-9_]{2,}):\s*/;
const TYPE_PREFIX = /^(Error|Uncaught Error):\s*/i;
const MAX_LEN = 280;

function rawOf(e: unknown): { raw: string; code: string | null } {
  if (typeof e === 'string') return { raw: e, code: null };
  if (e instanceof Error) {
    const code = (e as { code?: unknown }).code;
    return { raw: e.message, code: typeof code === 'string' ? code : null };
  }
  if (e && typeof e === 'object') {
    const o = e as { message?: unknown; error?: unknown; code?: unknown; reason?: unknown };
    const code = typeof o.code === 'string' ? o.code : null;
    for (const v of [o.message, o.error, o.reason]) {
      if (typeof v === 'string') return { raw: v, code };
      if (v && typeof v === 'object') return rawOf(v);
    }
    return { raw: '', code };
  }
  return { raw: '', code: null };
}

/**
 * The sentence for a caught value. `where` names the part of the app ("saving the key"); it only goes into
 * `details`. `fallback` replaces the generic sentence when the screen knows better ("Could not send the message.").
 */
export function sayError(e: unknown, where = '', fallback?: string): SaidError {
  const { raw, code: ownCode } = rawOf(e);
  const prefixed = CODE_PREFIX.exec(raw.trim());
  const code = ownCode ?? prefixed?.[1] ?? null;
  const cleaned = raw.trim().replace(CODE_PREFIX, '').replace(TYPE_PREFIX, '').trim();
  const details = [where && `Where: ${where}`, code && `Code: ${code}`, raw.trim() && `Message: ${raw.trim()}`].filter(Boolean).join('\n');

  if (code === 'FILES_NOT_FOUND' && cleaned === 'That file is not there any more.') return { text: t('r9.err.fileGone'), details };
  if (code === 'FILES_NOT_FOUND' && cleaned === 'That folder is not there any more.') return { text: t('r9.err.folderGone'), details };
  // A chat asked to start in a folder that was deleted or moved after it was picked.
  if (code === 'INVALID_ARGUMENT' && cleaned === 'The folder must be an existing folder (a full path).') return { text: t('r23ui.err.startFolderGone'), details };
  if (code && CODE_KEYS[code]) return { text: t(CODE_KEYS[code]), details };
  if (cleaned === 'This invite is from an older Potato Workspace. Ask them to update and send a new link.') return { text: t('teamPage.oldInvite'), details };
  // The operating system's key store failing is not something a person can read: say what it means.
  if (/secure storage failure.*error code 8(?!\d)/i.test(cleaned)) return { text: t('common.err.secureStoreFull'), details };
  if (/secure storage failure/i.test(cleaned)) return { text: t('common.err.secureStore'), details };
  // An agent without its sign-in variable ("Missing environment variable: SABLE_API_KEY.") is a setup problem.
  if (/^Missing environment variable/i.test(cleaned)) return { text: t('r13.end.codexUnset'), details };
  // The relay's raw network error ("Connection Failed ... os error 10061") is for the log; the person gets the address and what to do.
  const relayDown = /^Can't reach the relay: https?:\/\/([^/\s]+)/i.exec(cleaned);
  if (relayDown) return { text: t('common.err.relayDown', { host: relayDown[1] }), details };
  if (!cleaned || cleaned.length > MAX_LEN || cleaned.includes('\n') || TECHNICAL.some((re) => re.test(cleaned))) {
    return { text: fallback ?? t('common.err.generic'), details };
  }
  return { text: cleaned, details };
}

/** The caught value's own text, unprocessed: for matching a known code or marker, never for showing. */
export const rawText = (e: unknown): string => rawOf(e).raw;

/** Just the sentence, for the many places that only show one line. */
export const errorSentence = (e: unknown, fallback?: string): string => sayError(e, '', fallback).text;

/** The backend code on a caught value (`{ code }` or a `CODE: message` text), or null. */
export function errorCode(e: unknown): string | null {
  const { raw, code } = rawOf(e);
  return code ?? CODE_PREFIX.exec(raw.trim())?.[1] ?? null;
}
