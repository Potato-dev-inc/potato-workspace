// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import type { OutboxMessage } from '../lib/paneOutbox';
import { usePendingBubbles } from './usePendingBubbles';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const held: OutboxMessage = { id: 'hidden-stays-1', text: 'held', createdAt: 1, state: 'failed', waitingFor: null, error: 'x' };

describe('Hide on a held message', () => {
  it('stays hidden when the chat is left and opened again', () => {
    let api!: ReturnType<typeof usePendingBubbles>;
    const list = [held];
    const none: string[] = [];
    function Probe() {
      api = usePendingBubbles(list, none);
      return null;
    }
    const open = () => {
      const root = createRoot(document.createElement('div'));
      act(() => root.render(<Probe />));
      return root;
    };
    const first = open();
    expect(api.bubbles).toHaveLength(1);
    act(() => api.hide(held.id));
    act(() => first.unmount());
    const second = open();
    expect(api.bubbles).toHaveLength(0);
    act(() => second.unmount());
  });
});
