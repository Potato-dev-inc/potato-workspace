// @vitest-environment jsdom
// A failed step says why, or says plainly that no reason came.
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { useEnglish } from '../../i18n/test-utils';
import type { ToolStep } from '../../lib/sessionChatModel';
import { ToolRow } from './ToolRow';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
useEnglish();

const step = (output: string): ToolStep => ({
  kind: 'tool',
  id: '1',
  status: 'error',
  call: { kind: 'toolCall', id: '1', at: null, callId: '1', name: 'edit', summary: 'write' },
  result: { kind: 'toolResult', id: 'r1', at: null, callId: '1', ok: false, output },
});

const closed = (output: string) => {
  const el = document.createElement('div');
  const root = createRoot(el);
  act(() => root.render(<ToolRow step={step(output)} fromScreen={false} />));
  const text = el.querySelector('[data-testid="tool-failed-why"]')?.textContent;
  act(() => root.unmount());
  return text;
};

const shown = (output: string) => {
  const el = document.createElement('div');
  const root = createRoot(el);
  act(() => root.render(<ToolRow step={step(output)} fromScreen={false} defaultOpen />));
  const text = el.querySelector('[data-testid="tool-output"]')!.textContent;
  act(() => root.unmount());
  return text;
};

describe('a failed step', () => {
  it('shows the reason the agent gave', () => {
    expect(shown('Permission denied: story.txt')).toBe('Permission denied: story.txt');
  });
  it('shows it on the closed card: the first line, or that none came', () => {
    expect(closed('\nPermission denied: story.txt\nat line 3')).toBe('Permission denied: story.txt');
    expect(closed('Stopped before it finished.')).toBe('Stopped before it finished.');
    expect(closed('')).toBe('The agent gave no reason.');
  });
  it('says no reason came, never "No output yet" or an empty box', () => {
    expect(shown('  ')).toBe('The agent gave no reason.');
  });
});
