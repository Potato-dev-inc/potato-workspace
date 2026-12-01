// @vitest-environment jsdom
// The picker's side of the shared handoff: when switching to another agent is off, and what a switch asks for.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { HandoffDeps } from '../lib/handoff';
import type { CockpitApi } from './useCockpit';
import { useHandoff, type HandoffControl } from './useHandoff';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('switching to another agent', () => {
  it('says why it is off, and names the new agent by its label', async () => {
    const c = {
      registry: { panes: new Map([['p1', { info: { agent_type: 'a' } }]]) },
      launchEntries: [{ type: 'b', label: 'Bee' }],
    } as unknown as CockpitApi;
    const deps = { pane: () => undefined } as unknown as HandoffDeps;
    let control!: HandoffControl;
    function Probe() {
      control = useHandoff(c, deps, async () => ({ mode: 'file', fixedNotes: '' }));
      return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(control.otherOff('p1')).toBeNull();
    expect(control.otherOff('p1', { can: () => false, notYet: 'Not yet.' })).toBe('Not yet.');
    expect(control.otherOff('far')).toMatch(/not available/);
    const seen = vi.fn();
    deps.pane = (id) => void seen(id);
    await act(async () => control.switchTo('far', { agentId: 'b', model: '' }));
    expect(seen).not.toHaveBeenCalled();
    await act(async () => control.switchTo('p1', { agentId: 'b', model: '' }));
    expect(seen).toHaveBeenCalledWith('p1');
    expect(control.status?.kind).toBe('failed');
    act(() => root.unmount());
  });
});
