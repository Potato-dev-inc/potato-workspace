import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../../styles/individual-mode.css', import.meta.url), 'utf8');
const rule = (sel: string) => css.slice(css.indexOf(sel + ' {'), css.indexOf('}', css.indexOf(sel + ' {')));

describe('Individual bar Undo toast CSS', () => {
  it('never wraps or shrinks the Undo button, and ellipsises the name', () => {
    const link = rule('.mb-link');
    expect(link).toMatch(/white-space: nowrap/);
    expect(link).toMatch(/flex-shrink: 0/);
    const name = rule('.mb-toast span');
    expect(name).toMatch(/min-width: 0/);
    expect(name).toMatch(/text-overflow: ellipsis/);
  });
});
