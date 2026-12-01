// @vitest-environment jsdom
// Run 24 (C-1, C-2, C-3): the palette speaks the app's language, ranks a title match first, and says the same status word as the header.
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CockpitApi } from '../../hooks/useCockpit';
import { useChinese, useEnglish } from '../../i18n/test-utils';
import { acpStatusWords } from './acp-pane';
import { liveLine, rankByTitle } from './model';
import { Palette } from './Palette';
import { railState } from './rail/RailTop';
import { t } from '../../i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  useEnglish();
});

const c = {
  registry: { paneList: [], panes: new Map([['p1', {}]]) },
  launchEntries: [],
  readyAgents: new Set(),
  names: new Map([['p1', 'Claude']]),
  selectedId: 'p1',
  mode: 'orchestration',
  theme: 'dark',
  interrupt: vi.fn(),
} as unknown as CockpitApi;

const rows = () => Array.from(host.querySelectorAll('[role="option"]')).map((r) => r.textContent ?? '');
const type = (text: string) => {
  const input = host.querySelector('input') as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const render = () => act(() => root.render(<Palette c={c} onClose={vi.fn()} onUndoLastTurn={vi.fn()} onOpenStore={vi.fn()} />));

describe('palette ranking', () => {
  it('lists "Open Agent Store" before "Undo last turn" when you type Agent Store', () => {
    render();
    type('Agent Store');
    const list = rows();
    expect(list[0]).toContain('Open Agent Store');
    expect(list.some((r) => r.includes('Undo last turn'))).toBe(true);
  });

  it('keeps the order with an empty query, and the group order when ranking', () => {
    const r = [
      { group: 'A', title: 'x', keywords: 'store' },
      { group: 'A', title: 'store', keywords: '' },
      { group: 'B', title: 'store', keywords: '' },
    ];
    expect(rankByTitle(r, '')).toBe(r);
    expect(rankByTitle(r, 'store').map((x) => `${x.group}${x.title}`)).toEqual(['Astore', 'Ax', 'Bstore']);
  });
});

describe('palette in Traditional Chinese', () => {
  it('has no English action titles, and 復原 finds the undo row', () => {
    useChinese();
    render();
    const list = rows();
    expect(list.join('|')).not.toMatch(/Undo last turn|Open the Inbox|Keyboard shortcuts|Open settings|Next agent/);
    expect(list.join('|')).toContain('復原上一輪');
    type('復原');
    expect(rows()[0]).toContain('復原上一輪');
  });
});

describe('one status word for a chat at rest', () => {
  it('sidebar, palette, header and panel all say Done, in both languages', () => {
    for (const use of [useEnglish, useChinese]) {
      use();
      const done = t('state.done');
      expect(liveLine({ status: 'idle', chat: true })).toBe(done);
      expect(acpStatusWords('idle')).toBe(done);
      expect(railState('idle')).toBe('done');
      expect(t('rail.state.done')).toBe(done);
    }
  });

  it('a terminal that rests still says Idle', () => {
    expect(liveLine({ status: 'idle' })).toBe('Idle');
  });
});
