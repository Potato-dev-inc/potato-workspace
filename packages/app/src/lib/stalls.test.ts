// @vitest-environment jsdom
// A dismissed "seems stuck" card stays away while the pane stays stuck (a later update must not bring it back).
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { dismissStall, setStall, useStall } from './stalls';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
function renderHook<T>(use: () => T): { current: T } {
  const result = { current: undefined as T };
  const root = createRoot(document.createElement('div'));
  function P() {
    result.current = use();
    return null;
  }
  act(() => root.render(createElement(P)));
  return result;
}

describe('dismissStall', () => {
  it('hides the stall until the pane is no longer stuck, then a new stall shows again', () => {
    const result = renderHook(() => useStall('p1'));
    act(() => setStall('p1', 20));
    expect(result.current).toBe(20);
    act(() => dismissStall('p1'));
    expect(result.current).toBeNull();
    act(() => setStall('p1', 25));
    expect(result.current).toBeNull();
    act(() => setStall('p1', null));
    act(() => setStall('p1', 5));
    expect(result.current).toBe(5);
  });
});
