// @vitest-environment jsdom
// A file the chat mentions: which texts become one, and what its menu offers.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileRefOf } from '../../lib/fileRef';
import { forgetRemotePane, markRemotePane } from '../../lib/remotePanes';
import { ChatMarkdown } from './ChatMarkdown';
import { ChatPaneContext } from './ChatPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { path?: string }) => {
    if (cmd === 'editors_found') return [];
    if (cmd === 'file_ref_find') {
      if (args.path?.includes('gone')) throw 'FILES_NOT_FOUND: That file is not there any more.';
      return { path: `C:\\p\\${args.path}`, isDir: false, inProject: !!args.path?.includes('proj'), openable: !args.path?.endsWith('.exe') };
    }
    return undefined;
  });
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const show = async (text: string, pane: string | null = 'p1') => {
  await act(async () =>
    root.render(
      <ChatPaneContext.Provider value={pane}>
        <ChatMarkdown text={text} />
      </ChatPaneContext.Provider>,
    ),
  );
  await settle();
};
const refs = () => [...host.querySelectorAll<HTMLButtonElement>('.ck-file-ref')];
const open = async (button: HTMLButtonElement) => {
  await act(async () => button.click());
  await settle();
  return [...host.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent);
};

describe('fileRefOf', () => {
  it('takes drive paths, project paths and file links, and cuts a line number', () => {
    expect(fileRefOf('C:\\Users\\x\\a b.txt')).toEqual({ path: 'C:\\Users\\x\\a b.txt', absolute: true });
    expect(fileRefOf('src/a.ts:12:3')).toEqual({ path: 'src/a.ts', absolute: false });
    expect(fileRefOf('file:///C:/x/a%20b.txt#L3', true)).toEqual({ path: 'C:/x/a b.txt', absolute: true });
  });
  it('refuses addresses, network paths and plain words', () => {
    for (const text of ['https://x.test/a.txt', 'mailto:a@b.co', '\\\\server\\a.txt', '//server/a', 'npm', 'a | b', 'C:a.txt']) {
      expect(fileRefOf(text), text).toBeNull();
    }
    expect(fileRefOf('file://server/a.txt', true)).toBeNull();
    expect(fileRefOf('%5C%5Cserver%5Ca.txt', true)).toBeNull();
  });
});

describe('a file named in chat text', () => {
  it('inline code and a file link are buttons; a missing project path and a web link are not', async () => {
    await show('`src/a.ts` `src/gone.ts` [notes](docs/n.md) [web](https://x.test/a.txt) `C:\\x\\gone.txt`');
    expect(refs().map((b) => b.textContent)).toEqual(['src/a.ts', 'notes', 'C:\\x\\gone.txt']);
  });

  it('shows only the name of a file inside the project, with the whole path on hover; others keep the path', async () => {
    await show('`C:\\proj\\src\\in.ts:12` `C:\\x\\out.txt`');
    expect(refs().map((b) => b.textContent)).toEqual(['in.ts:12', 'C:\\x\\out.txt']);
    expect(refs()[0].title).toBe('C:\\proj\\src\\in.ts');
  });

  it('offers Show in Explorer, Open and Copy path, and asks the PC', async () => {
    await show('`C:\\x\\a.txt`');
    expect(await open(refs()[0])).toEqual(['Show in Explorer', 'Open', 'Copy path']);
    await act(async () => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(invoke).toHaveBeenCalledWith('file_ref_reveal', { paneId: 'p1', path: 'C:\\x\\a.txt' });
  });

  it('a program gets no Open, and a missing file says so', async () => {
    await show('`C:\\x\\a.exe`');
    expect(await open(refs()[0])).toEqual(['Show in Explorer', 'Copy path']);
    await show('`C:\\x\\gone.txt`');
    await open(refs()[0]);
    expect(host.querySelector('[role="menu"]')!.textContent).toContain('That file is not there any more.');
  });

  it('is plain text outside a chat and in a chat on another computer', async () => {
    await show('`C:\\x\\a.txt`', null);
    expect(refs()).toHaveLength(0);
    markRemotePane('far', 'h', 'Lab');
    await show('`C:\\x\\a.txt`', 'far');
    expect(refs()).toHaveLength(0);
    expect(invoke).not.toHaveBeenCalledWith('file_ref_find', expect.anything());
    forgetRemotePane('far');
  });
});
