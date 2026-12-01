// @vitest-environment jsdom
// A file deleted after the agent wrote it shows as gone in Outputs and Changes at the Files card's next re-read, with no click and
// one call for all of them (R22-17).
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEnglish } from '../../i18n/test-utils';

const disk = vi.hoisted(() => ({ missing: new Set<string>(), asked: [] as string[][] }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: { paths?: string[] }) =>
    new Promise((resolve) =>
      setTimeout(() => {
        if (cmd !== 'path_kinds') return resolve(null);
        disk.asked.push(args!.paths!);
        resolve(args!.paths!.map((p) => (disk.missing.has(p) ? 'missing' : p === 'D:/p' ? 'dir' : 'file')));
      }, 30),
    ),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: async () => () => undefined }));

import { resetRailFoldForTests } from '../cockpit/rail/railFold';
import { ChangesSection } from '../cockpit/rail/ChangesSection';
import { OutputsSection } from '../cockpit/rail/OutputsSection';
import type { FilesApi } from '../../lib/files-api';
import { FilesCard } from './FilesCard';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const outputs = [{ path: 'D:/p/x.txt', tool: 'Write', wrote: true }];
const api = { list: async () => ({ entries: [], truncated: false }), marks: async () => [], cancelSearch: async () => undefined } as unknown as FilesApi;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  useEnglish();
  window.localStorage.clear();
  resetRailFoldForTests();
  disk.missing.clear();
  disk.asked.length = 0;
  (window as unknown as { __TAURI_INTERNALS__: object }).__TAURI_INTERNALS__ = {};
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  vi.useRealTimers();
});

// React runs the re-read's effect when `act` ends; the call then sits behind a lazy import (a real tick) and a 30 ms desktop.
const wait = async (ms: number) => {
  await act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  await act(async () => {
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(100);
  });
};
const section = (title: string) => [...host.querySelectorAll('section')].find((s) => s.textContent?.startsWith(title))!;

describe('a deleted output file', () => {
  it('is seen when the chat opens and on window focus even before the Files card is drawn', async () => {
    disk.missing.add('D:/p/x.txt');
    await act(async () => root.render(<OutputsSection paneId="pn" cwd="D:/p" outputs={outputs} />));
    await wait(100);
    expect(host.textContent).toContain('Gone from disk');
    disk.missing.clear();
    await act(async () => void window.dispatchEvent(new Event('focus')));
    await wait(100);
    expect(host.textContent).not.toContain('Gone from disk');
  });

  it('is struck through in Outputs and marked deleted in Changes after the next re-read, and comes back with the file', async () => {
    await act(async () =>
      root.render(
        <>
          <OutputsSection paneId="pd" cwd="D:/p" outputs={outputs} />
          <ChangesSection paneId="pd" status="idle" cwd="D:/p" outputs={outputs} canCreatePr={false} showDone={false} />
          <FilesCard paneId="pd" cwd="D:/p" api={api} />
        </>,
      ),
    );
    await wait(100);
    expect(host.textContent).not.toContain('Gone from disk');

    disk.missing.add('D:/p/x.txt');
    disk.asked.length = 0;
    await wait(15_100);
    expect(disk.asked).toEqual([['D:/p', 'D:/p/x.txt']]);
    expect(section('Outputs').textContent).toContain('Gone from disk');
    expect(section('Changes').textContent).toContain('Gone from disk');
    expect(section('Changes').querySelector('.rp-mk')?.textContent).toBe('D');

    // Removed from the list by the person, then written again: it is listed again.
    await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Remove')!.click());
    expect(section('Outputs').textContent).not.toContain('x.txt');
    disk.missing.clear();
    await wait(15_100);
    expect(section('Outputs').textContent).toContain('x.txt');
    expect(host.textContent).not.toContain('Gone from disk');
  });
});
