// A file the chat mentions (inline code, a markdown link, a tool card's chip): which written texts can be one, and the
// calls that find, show and open it. The text is the agent's, so the backend checks every path again.
import { invoke } from '@tauri-apps/api/core';

export interface FileRefInfo {
  /** The full path on this PC. */
  path: string;
  isDir: boolean;
  inProject: boolean;
  /** A document or picture: "Open" may start it in its default program. */
  openable: boolean;
}

/** The calls (a test double can stand in). */
export interface FileRefApi {
  find(paneId: string, path: string): Promise<FileRefInfo>;
  reveal(paneId: string, path: string): Promise<void>;
  open(paneId: string, path: string): Promise<void>;
}

export const fileRefApi: FileRefApi = {
  find: (paneId, path) => invoke<FileRefInfo>('file_ref_find', { paneId, path }),
  reveal: (paneId, path) => invoke<void>('file_ref_reveal', { paneId, path }),
  open: (paneId, path) => invoke<void>('file_ref_open', { paneId, path }),
};

/**
 * The path a piece of inline code or a link address names, or null when it cannot be one. `absolute` is a drive path
 * (`C:\...`); anything else is only a reference once the project is found to have it. A `:line:column` ending is cut off.
 */
export function fileRefOf(written: string, link = false): { path: string; absolute: boolean } | null {
  let s = written.trim();
  if (link) {
    s = s.replace(/^file:\/\/\//i, '').replace(/#.*$/, '');
    try {
      s = decodeURIComponent(s);
    } catch {
      return null;
    }
  }
  s = s.replace(/(:\d+){1,2}$/, '');
  // Two leading slashes are a network or device address.
  if (!s || s.length > 400 || /[\x00-\x1f<>"|?*]/.test(s) || /^[\\/]{2}/.test(s)) return null;
  const absolute = /^[A-Za-z]:[\\/]/.test(s);
  // Any other colon is an address (`https:`, `mailto:`) or not a file.
  if (s.slice(absolute ? 2 : 0).includes(':')) return null;
  if (!absolute && !/[\\/]/.test(s) && !/\.[A-Za-z0-9]{1,8}$/.test(s)) return null;
  return { path: s, absolute };
}
