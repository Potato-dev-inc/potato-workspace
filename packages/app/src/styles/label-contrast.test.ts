// Colour tokens, read from the CSS as text so the test follows the tokens:
//  - small text in --label-2 and --label-3 (hints, "waiting 9s", "Low risk") reaches WCAG AA, 4.5:1, on every surface it
//    sits on, in both themes;
//  - the dark theme has no pure-black surface (Carbon: near-black steps that get lighter);
//  - the accent is readable as text on those surfaces, its fill carries --accent-fg at 4.5:1, and its
//    1-2 px markers reach 3:1 (non-text contrast).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

type RGB = [number, number, number];

const hex = (h: string): RGB => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as RGB;
const lin = (c: number) => {
  const v = c / 255;
  return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: RGB) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const blend = (fg: RGB, alpha: number, bg: RGB): RGB => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha)) as RGB;
export function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Token files and the names they use for the grounds (the Settings window calls them --window and --list). */
const FILES: Record<string, { ground: string[]; float: string }> = {
  // Sidebar, work area, cards (in Carbon's dark theme the work area is darker than the sidebar).
  'cockpit.css': { ground: ['--bg-side', '--bg', '--bg-raised'], float: '--bg-float' },
  'phone.css': { ground: ['--bg-side', '--bg', '--bg-raised'], float: '--bg-float' },
  'askbar.css': { ground: ['--bg-side', '--bg', '--bg-raised'], float: '--bg-float' },
  'settings.css': { ground: ['--bg-side', '--window', '--list'], float: '--float-bg' },
  'point-box.css': { ground: ['--bg', '--bg-raised'], float: '--bg-float' },
};

const read = (file: string) => readFileSync(join(__dirname, file), 'utf8');
/** Every value a custom property is given in the file, in order: [dark, light]. */
function values(file: string, token: string): string[] {
  const css = read(file);
  return [...css.matchAll(new RegExp(`^\\s*${token}:\\s*([^;]+);`, 'gm'))].map((m) => m[1].trim());
}
const rgba = (v: string): { rgb: RGB; a: number } => {
  const m = v.match(/rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/);
  if (!m) throw new Error('not an rgba(): ' + v);
  return { rgb: [Number(m[1]), Number(m[2]), Number(m[3])], a: m[4] === undefined ? 1 : Number(m[4]) };
};
const alphas = (file: string, token: string): number[] => values(file, token).map((v) => rgba(v).a);

/** The grounds of a theme (0 = dark, 1 = light), the float surface drawn over the main ground included. */
function grounds(file: string, theme: 0 | 1): RGB[] {
  const { ground, float } = FILES[file];
  const solid = ground.map((name) => hex(values(file, name)[theme]));
  const f = rgba(values(file, float)[theme]);
  return [...solid, blend(f.rgb, f.a, solid[0])];
}

describe.each(Object.keys(FILES))('%s colour tokens', (file) => {
  const darkFg = hex(values(file, '--label')[0]);
  const lightFg = hex(values(file, '--label')[1]);

  for (const token of ['--label-2', '--label-3']) {
    it(`${token}: at least 4.5:1 on every ground, dark and light`, () => {
      const [dark, light] = alphas(file, token);
      expect(dark, 'dark token found').toBeGreaterThan(0);
      expect(light, 'light token found').toBeGreaterThan(0);
      const ratios = {
        dark: grounds(file, 0).map((bg) => contrast(blend(darkFg, dark, bg), bg)),
        light: grounds(file, 1).map((bg) => contrast(blend(lightFg, light, bg), bg)),
      };
      // The numbers go into docs/design/theme.md.
      console.log(file, token, { dark, light }, JSON.stringify({ dark: ratios.dark.map((r) => +r.toFixed(2)), light: ratios.light.map((r) => +r.toFixed(2)) }));
      for (const r of [...ratios.dark, ...ratios.light]) expect(r).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('label-3 stays quieter than label-2', () => {
    const [d2, l2] = alphas(file, '--label-2');
    const [d3, l3] = alphas(file, '--label-3');
    expect(d3).toBeLessThan(d2);
    expect(l3).toBeLessThan(l2);
  });

  it('the dark theme has no pure-black surface and the grounds step up from the work area to cards', () => {
    const solid = FILES[file].ground.map((name) => luminance(hex(values(file, name)[0])));
    // Carbon's darkest ground is #0a0a0a (about 0.003); pure black is 0.
    for (const l of solid) expect(l).toBeGreaterThan(0.002);
    const steps = solid.length === 3 ? [solid[1], solid[0], solid[2]] : solid;
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThan(steps[i - 1]);
  });

  it('the accent: text 4.5:1 on every ground, --accent-fg 4.5:1 on the fill, the marker 3:1', () => {
    for (const theme of [0, 1] as const) {
      // The phone's one orange (#F08A24) is a fill for both themes; its text is --accent-text, its markers --accent-line.
      const accent = hex(values(file, file === 'phone.css' ? '--accent-text' : '--accent')[theme]);
      const fill = hex(values(file, '--accent')[theme]);
      const fg = hex(values(file, '--accent-fg')[theme]);
      const line = hex(values(file, '--accent-line')[theme]);
      for (const bg of grounds(file, theme)) {
        expect(contrast(accent, bg), `accent text, theme ${theme}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(line, bg), `accent marker, theme ${theme}`).toBeGreaterThanOrEqual(3);
      }
      expect(contrast(fg, fill), `accent-fg on accent, theme ${theme}`).toBeGreaterThanOrEqual(4.5);
      for (const name of ['--accent-hover', '--accent-press']) {
        expect(contrast(fg, hex(values(file, name)[theme])), `${name}, theme ${theme}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

/** The signal colours: one meaning each. Text 4.5:1 on every ground, and on its own soft tint over each solid layer, both themes. */
describe.each(Object.keys(FILES))('%s signal tokens', (file) => {
  for (const name of ['--accent', '--live', '--risk', '--danger']) {
    it(`${name}: readable on every ground and on its own soft tint, dark and light`, () => {
      for (const theme of [0, 1] as const) {
        // phone.css: the orange fill is not a text colour; --accent-text is (checked above), so the text check reads it here.
        const c = hex(values(file, file === 'phone.css' && name === '--accent' ? '--accent-text' : name)[theme]);
        const soft = rgba(values(file, `${name}-soft`)[theme]);
        const all = grounds(file, theme);
        for (const bg of all) expect(contrast(c, bg), `${name} on ground, theme ${theme}`).toBeGreaterThanOrEqual(4.5);
        // Tinted chips sit on the three solid layers, not on the floating sheet (the last ground).
        for (const bg of all.slice(0, -1)) {
          expect(contrast(c, blend(soft.rgb, soft.a, bg)), `${name} on tint, theme ${theme}`).toBeGreaterThanOrEqual(4.5);
        }
      }
    });
  }

  it('brand icons reach 3:1 on every ground', () => {
    for (const theme of [0, 1] as const) {
      for (const name of ['--icon-claude', '--icon-blue']) {
        const c = hex(values(file, name)[theme]);
        for (const bg of grounds(file, theme)) expect(contrast(c, bg), `${name}, theme ${theme}`).toBeGreaterThanOrEqual(3);
      }
    }
  });
});

/** The new colours. --info, --pr and --lend can be text: 4.5:1 on every ground, dark and light. --ft-* are small glyphs
 *  (the file-type icon): 3:1 in dark and light (non-text contrast). In the dimmed tone all of them are held to 4.5:1. */
const TEXT_INK = ['--info', '--pr', '--lend'];
const GLYPH_INK = ['--ft-code', '--ft-style', '--ft-data', '--ft-doc', '--ft-image', '--ft-web'];
const NEW_INK = [...TEXT_INK, ...GLYPH_INK];
describe.each(['cockpit.css', 'phone.css', 'settings.css'])('%s new colour tokens (dark and light)', (file) => {
  for (const name of NEW_INK) {
    const need = TEXT_INK.includes(name) ? 4.5 : 3;
    it(`${name}: ${need}:1 on every ground`, () => {
      for (const theme of [0, 1] as const) {
        const c = hex(values(file, name)[theme]);
        for (const bg of grounds(file, theme)) expect(contrast(c, bg), `${name}, theme ${theme}`).toBeGreaterThanOrEqual(need);
      }
    });
  }
  it('--add and --del are the live and danger colours; --ft-plain is label-3', () => {
    const css = read(file);
    expect(css).toMatch(/--add:\s*var\(--live\)/);
    expect(css).toMatch(/--del:\s*var\(--danger\)/);
    expect(css).toMatch(/--ft-plain:\s*var\(--label-3\)/);
  });
});

/** "Light, dimmed" (data-theme='light' + data-tone='dim'): the third value of each token. Tokens the tone does not redefine keep the light value. */
const dim = (file: string, token: string): string => {
  const v = values(file, token);
  return v[2] ?? v[1];
};
function dimGrounds(file: string): RGB[] {
  const { ground, float } = FILES[file];
  const solid = ground.map((name) => hex(dim(file, name)));
  const f = rgba(dim(file, float));
  return [...solid, blend(f.rgb, f.a, solid[0])];
}

describe.each(['cockpit.css', 'phone.css', 'settings.css'])('%s Light, dimmed tone', (file) => {
  it('the dim surfaces are the design values and sit between white and the dark theme', () => {
    const { ground } = FILES[file];
    const want = ['#e2ddd5', '#ece8e1', '#f2eee8'];
    ground.forEach((name, i) => expect(dim(file, name)).toBe(want[i]));
    for (const name of ground) expect(luminance(hex(dim(file, name)))).toBeLessThan(luminance(hex(values(file, name)[1])) + 1e-9);
  });

  for (const token of ['--label-2', '--label-3']) {
    it(`${token}: at least 4.5:1 on every dim ground`, () => {
      const fg = hex(dim(file, '--label'));
      const a = rgba(dim(file, token)).a;
      const out = dimGrounds(file).map((bg) => contrast(blend(fg, a, bg), bg));
      console.log(file, 'dim', token, JSON.stringify(out.map((r) => +r.toFixed(2))));
      for (const r of out) expect(r).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('--label itself is at least 4.5:1', () => {
    for (const bg of dimGrounds(file)) expect(contrast(hex(dim(file, '--label')), bg)).toBeGreaterThanOrEqual(4.5);
  });

  for (const name of ['--accent', '--live', '--risk', '--danger']) {
    it(`${name}: 4.5:1 on every dim ground and on its own soft tint`, () => {
      const c = hex(dim(file, file === 'phone.css' && name === '--accent' ? '--accent-text' : name));
      const soft = rgba(dim(file, `${name}-soft`));
      const all = dimGrounds(file);
      const out = all.map((bg) => contrast(c, bg));
      console.log(file, 'dim', name, JSON.stringify(out.map((r) => +r.toFixed(2))));
      for (const r of out) expect(r).toBeGreaterThanOrEqual(4.5);
      for (const bg of all.slice(0, -1)) expect(contrast(c, blend(soft.rgb, soft.a, bg))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('the accent marker reaches 3:1 and --accent-fg 4.5:1 on the accent fill', () => {
    for (const bg of dimGrounds(file)) expect(contrast(hex(dim(file, '--accent-line')), bg)).toBeGreaterThanOrEqual(3);
    const fillName = file === 'phone.css' ? '--accent' : '--accent';
    const fg = hex(dim(file, '--accent-fg'));
    expect(contrast(fg, hex(dim(file, fillName)))).toBeGreaterThanOrEqual(4.5);
    for (const name of ['--accent-hover', '--accent-press']) expect(contrast(fg, hex(dim(file, name)))).toBeGreaterThanOrEqual(4.5);
  });

  for (const name of NEW_INK) {
    it(`${name}: 4.5:1 on every dim ground`, () => {
      const c = hex(dim(file, name));
      for (const bg of dimGrounds(file)) expect(contrast(c, bg), name).toBeGreaterThanOrEqual(4.5);
    });
  }

  it('--icon-blue and --icon-claude reach 3:1 (glyphs)', () => {
    for (const name of ['--icon-claude', '--icon-blue']) for (const bg of dimGrounds(file)) expect(contrast(hex(dim(file, name)), bg), name).toBeGreaterThanOrEqual(3);
  });
});

describe('the old values (control for the check itself)', () => {
  it('failed 4.5:1 for label-3 at the old alphas', () => {
    const black = hex('#0a0a0b');
    expect(contrast(blend(hex('#f5f5f7'), 0.4, black), black)).toBeLessThan(4.5);
    const white = hex('#ffffff');
    expect(contrast(blend(hex('#1d1d1f'), 0.42, white), white)).toBeLessThan(4.5);
  });
});
