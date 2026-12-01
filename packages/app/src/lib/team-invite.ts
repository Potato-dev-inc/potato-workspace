// Reading a pasted invite. People paste the whole message ("Join my team: https://…/join#… code KQ7M-4XPD"),
// so the link and the code are picked out of any text around them. Pure, so it is tested without a page.

/** What was found in pasted text. `link` and `code` are each null when the text has none. */
export interface PastedInvite {
  link: string | null;
  code: string | null;
}

// `<relay>/join#v=1&…`, or `potato-workspace://join#v=1&…` (a shared folder). Only the characters the app
// writes after `#`, so text typed right behind a link (Chinese has no space there) is not swallowed.
const LINK = /(?:https?:\/\/[^\s"'<>#]+\/join\/?|potato-workspace:\/\/join\/?)#v=1&[A-Za-z0-9%&=._~+-]+/i;
// The code alphabet leaves out 0, 1, I, L, O and U (see src-tauri/src/team/invite.rs), so ordinary words rarely match.
const CODE_ALPHABET = 'A-HJ-NP-TV-Z2-9';
const DASHED_CODE = new RegExp(`(?<![A-Z0-9])([${CODE_ALPHABET}]{4})[-\s]([${CODE_ALPHABET}]{4})(?![A-Z0-9])`, 'i');
const LABELLED_CODE = new RegExp(`code(?:\\s+is)?\\W{0,4}([${CODE_ALPHABET}]{4})[-\\s]?([${CODE_ALPHABET}]{4})(?![A-Z0-9])`, 'i');

/** "abcd efgh" or "abcdefgh" -> "ABCD-EFGH" (letters and digits only, 8 at most). */
export function formatCode(text: string): string {
  const raw = text
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
    .slice(0, 8);
  return raw.length > 4 ? `${raw.slice(0, 4)}-${raw.slice(4)}` : raw;
}

/** An invite link from 1.2.1 or older, which can no longer be used. */
export const isOldInvite = (text: string): boolean => /pm:\/\/team\/join/i.test(text);

/** Find the invite link and, when it is there too, the one-time code in text that was pasted. */
export function parsePastedInvite(text: string): PastedInvite {
  const found = LINK.exec(text);
  // A full stop or bracket right after the link belongs to the sentence, not to the link.
  const link = found ? found[0].replace(/[.,;:!?)\]]+$/, '') : null;
  const rest = found ? text.replace(found[0], ' ') : text;
  const code = LABELLED_CODE.exec(rest) ?? DASHED_CODE.exec(rest);
  return { link, code: code ? formatCode(`${code[1]}${code[2]}`) : null };
}
