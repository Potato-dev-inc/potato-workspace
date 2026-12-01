// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesCard, absolutePath } from './FilesCard';
import { fakeApi } from './fakes';
import { resetFileTabs } from '../../lib/file-tabs';
import { resetTaskViews, useTaskView } from '../../lib/task-view';
import { resetComposerInserts, takeComposerInserts } from '../../lib/composer-insert';
import { useEnglish } from '../../i18n/test-utils';
import { HostProvider } from '../../lib/host/context';
import { ALL_CAPS, type Host } from '../../lib/host/host';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  useEnglish();
  resetFileTabs();
  resetTaskViews();
  resetComposerInserts();
  host = document.createElement('div');
  host.className = 'cockpit';
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});
const flush = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
const names = () => [...host.querySelectorAll('[role="treeitem"] .ck-ftree-name')].map((e) => e.textContent);
const row = (path: string) => host.querySelector<HTMLButtonElement>(`[data-path="${path}"]`)!;

function OpenFiles({ paneId }: { paneId: string }) {
  const file = useTaskView(paneId)?.view;
  return <output data-testid="open">{file?.kind === 'file' ? file.path : ''}</output>;
}

async function show(api = fakeApi(), search = vi.fn(async () => [] as never[])) {
  await act(async () =>
    root.render(
      <>
        <FilesCard paneId="p1" cwd={'C:\\work\\shop'} api={api} search={search} />
        <OpenFiles paneId="p1" />
      </>,
    ),
  );
  await flush();
  return { api, search };
}

describe('Files card', () => {
  it('re-reads every 15 s when the agent is idle and every 5 s while it works (not 5 s always: a far PC pays a call for each)', async () => {
    vi.useFakeTimers();
    try {
      const api = fakeApi();
      const mount = async (key: string) => act(async () => root.render(<FilesCard paneId="p1" cwd={'C:\work\shop'} api={api} refreshKey={key} />));
      await mount('idle|0');
      const calls = () => vi.mocked(api.marks).mock.calls.length;
      const base = calls();
      await act(async () => void vi.advanceTimersByTime(14_000));
      expect(calls()).toBe(base);
      await act(async () => void vi.advanceTimersByTime(1_500));
      expect(calls()).toBe(base + 1);
      await mount('running|0');
      const working = calls();
      await act(async () => void vi.advanceTimersByTime(5_500));
      expect(calls()).toBe(working + 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lists the top folder with folders first, and reads a folder only when it is opened', async () => {
    const { api } = await show();
    expect(names()).toEqual(['src', 'docs', 'README.md', 'logo.png']);
    expect(api.list).toHaveBeenCalledTimes(1);
    await act(async () => row('src').click());
    await flush();
    expect(api.list).toHaveBeenCalledWith('p1', 'src');
    expect(names()).toEqual(['src', 'app.ts', 'new.ts', 'docs', 'README.md', 'logo.png']);
    expect(row('src').getAttribute('aria-expanded')).toBe('true');
    await act(async () => row('src').click());
    expect(names()).toEqual(['src', 'docs', 'README.md', 'logo.png']);
  });

  it('marks changed and new files, and a folder that holds changes', async () => {
    await show();
    await act(async () => row('src').click());
    await flush();
    expect(row('src/app.ts').querySelector('[data-mark="M"]')?.getAttribute('aria-label')).toBe('Changed');
    expect(row('src/new.ts').querySelector('[data-mark="N"]')?.getAttribute('aria-label')).toBe('New');
    expect(row('src').querySelector('.ck-ftree-dot')).not.toBeNull();
    expect(row('docs').querySelector('.ck-ftree-dot')).toBeNull();
  });

  it('opens a file in the dock when it is clicked', async () => {
    await show();
    await act(async () => row('src').click());
    await flush();
    await act(async () => row('src/app.ts').click());
    expect(host.querySelector('[data-testid="open"]')?.textContent).toBe('src/app.ts');
  });

  it('moves with the arrow keys and opens or closes folders', async () => {
    await show();
    await act(async () => {
      row('src').focus();
      row('src').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    await flush();
    expect(row('src').getAttribute('aria-expanded')).toBe('true');
    await act(async () => row('src').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(document.activeElement).toBe(row('src/app.ts'));
    await act(async () => row('src/app.ts').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
    expect(document.activeElement).toBe(row('src'));
  });

  it('finds files by name anywhere in the project with the filter box', async () => {
    const search = vi.fn(async () => [{ path: 'docs/guide.md', absPath: 'x', name: 'guide.md', size: 3 }]);
    await show(fakeApi(), search as never);
    const input = host.querySelector<HTMLInputElement>('[data-testid="files-filter"]')!;
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      set.call(input, 'gui');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 250));
    });
    expect(search).toHaveBeenCalledWith('p1', 'gui', 50);
    const hit = host.querySelector<HTMLButtonElement>('[data-testid="files-hits"] button')!;
    expect(hit.textContent).toContain('guide.md');
    await act(async () => hit.click());
    expect(host.querySelector('[data-testid="open"]')?.textContent).toBe('docs/guide.md');
  });

  describe('right-click menu', () => {
    const menu = () => [...document.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[];
    const pick = (label: string) => menu().find((b) => b.textContent === label)!;
    const rightClick = async (path: string) => {
      await act(async () => {
        row(path).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
      });
    };

    it('offers Copy path, Show in Explorer, Open in editor, Fence this file and Mention in chat', async () => {
      await show();
      await rightClick('README.md');
      expect(menu().map((b) => b.textContent)).toEqual(['Open', 'Copy path', 'Show in Explorer', 'Open in editor', 'Fence this file', 'Mention in chat']);
    });

    it('on a file of another PC it offers only what works there: Open, Copy path, Mention in chat', async () => {
      const far = { place: { kind: 'pc', node: 'n1', name: 'Mac mini' }, live: true, caps: ALL_CAPS, invoke: async () => null, listen: async () => () => {} } as unknown as Host;
      await act(async () =>
        root.render(
          <HostProvider host={far}>
            <FilesCard paneId="p1" cwd={'/home/me/shop'} api={fakeApi()} search={vi.fn(async () => [] as never[])} />
          </HostProvider>,
        ),
      );
      await flush();
      await rightClick('README.md');
      expect(menu().map((b) => b.textContent)).toEqual(['Open', 'Copy path', 'Mention in chat']);
    });

    it('offers "Fence this folder" on a folder, and the click fences it inside the pane project', async () => {
      const fenceAdd = vi.fn(async () => ['docs']);
      const { api } = await show();
      await act(async () =>
        root.render(<FilesCard paneId="p1" cwd={'C:\\work\\shop'} api={api} rules={{ fenceAdd }} search={vi.fn(async () => [] as never[])} />),
      );
      await flush();
      await rightClick('docs');
      expect(menu().map((b) => b.textContent)).toContain('Fence this folder');
      await act(async () => pick('Fence this folder').click());
      await flush();
      expect(fenceAdd).toHaveBeenCalledWith('C:\\work\\shop', 'C:\\work\\shop\\docs');
      expect(host.textContent).toContain('Fenced. Agents will not touch docs.');
    });

    it('says why when the fence could not be saved', async () => {
      const { api } = await show();
      await act(async () =>
        root.render(<FilesCard paneId="p1" cwd={'C:\\work\\shop'} api={api} rules={{ fenceAdd: vi.fn(async () => Promise.reject('INVALID_ARGUMENT: that path is not inside this project')) }} search={vi.fn(async () => [] as never[])} />),
      );
      await flush();
      await rightClick('docs');
      await act(async () => pick('Fence this folder').click());
      await flush();
      expect(host.textContent).toContain('Could not fence docs: that path is not inside this project');
    });

    it('Copy path copies the full path', async () => {
      const writeText = vi.fn(async () => undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      await show();
      await rightClick('README.md');
      await act(async () => pick('Copy path').click());
      expect(writeText).toHaveBeenCalledWith('C:\\work\\shop\\README.md');
    });

    it('Show in Explorer asks the backend', async () => {
      const { api } = await show();
      await rightClick('README.md');
      await act(async () => pick('Show in Explorer').click());
      expect(api.reveal).toHaveBeenCalledWith('p1', 'README.md');
    });

    it('Mention in chat puts @path in the pane message box', async () => {
      await show();
      await rightClick('README.md');
      await act(async () => pick('Mention in chat').click());
      expect(takeComposerInserts('p1')).toBe('@README.md ');
    });

    it('opens with the menu key from the keyboard', async () => {
      await show();
      await act(async () => {
        row('README.md').dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
      });
      expect(menu().length).toBe(6);
    });
  });

  it('a big folder shows the first 2000, says "Showing first 2000 of N", and Show more adds 2000 each time with the right count', async () => {
    const entries = Array.from({ length: 5000 }, (_, i) => ({ path: `f${i}.txt`, name: `f${i}.txt`, isDir: false, size: 1 }));
    await show(fakeApi({ list: vi.fn(async () => ({ truncated: false, entries })) }));
    const more = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.startsWith('Show more'));
    expect(names()).toHaveLength(2000);
    expect(host.querySelector('[data-testid="files-showing"]')!.textContent).toBe('Showing first 2000 of 5000');
    expect(more()!.textContent).toBe('Show more (3000 hidden)');
    await act(async () => more()!.click());
    expect(names()).toHaveLength(4000);
    expect(more()!.textContent).toBe('Show more (1000 hidden)');
    await act(async () => more()!.click());
    expect(names()).toHaveLength(5000);
    expect(more()).toBeUndefined();
    expect(host.querySelector('[data-testid="files-showing"]')).toBeNull();
  });

  it('an empty project folder is one block with a sentence and a button that opens the folder', async () => {
    const api = fakeApi({ list: vi.fn(async () => ({ truncated: false, entries: [] })) });
    await show(api);
    const block = host.querySelector('[data-testid="files-empty"]')!;
    expect(block.querySelector('.ck-empty-title')!.textContent).toBe('No files yet');
    expect(block.querySelector('.ck-empty-line')!.textContent).toContain('This project folder is empty');
    const open = [...block.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Show in folder')!;
    await act(async () => open.click());
    expect(api.reveal).toHaveBeenCalledWith('p1', '');
  });

  it('says why when the folder cannot be read', async () => {
    await show(fakeApi({ list: vi.fn(async () => Promise.reject(new Error('FILES_NO_ROOT: The project folder is not there.'))) }));
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy();
  });
});

describe('absolutePath', () => {
  it('keeps the style of the project folder', () => {
    expect(absolutePath('C:\\work\\shop\\', 'src/a.ts')).toBe('C:\\work\\shop\\src\\a.ts');
    expect(absolutePath('/home/me/shop', 'src/a.ts')).toBe('/home/me/shop/src/a.ts');
  });
});
