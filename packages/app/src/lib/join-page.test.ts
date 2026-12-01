// @vitest-environment jsdom
// The relay's static invite page (relay/server/src/join.html): its one script only ever points the button at the app,
// with exactly what came after `#`.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const html = readFileSync(resolve(__dirname, '../../../../relay/server/src/join.html'), 'utf8');
const script = html.split('<script>')[1].split('</script>')[0];

function open(hash: string, language = 'en-US') {
  document.documentElement.innerHTML = html.split('<body>')[1].split('<script>')[0];
  const location = { hash, href: `https://relay.acme.dev/join${hash}` };
  const timers: (() => void)[] = [];
  new Function('location', 'navigator', 'window', 'setTimeout', script)(location, { language }, {}, (f: () => void) => timers.push(f));
  timers.forEach((f) => f());
  return { location, go: document.getElementById('go')!, ok: !document.getElementById('ok')!.hidden };
}

describe('the invite page', () => {
  it('opens the app with the invite, and shows the address to paste', () => {
    const hash = '#v=1&t=abc&r=https%3A%2F%2Frelay.acme.dev';
    const page = open(hash);
    expect(page.ok).toBe(true);
    expect(page.go.getAttribute('href')).toBe(`potato-workspace://join${hash}`);
    expect(page.location.href).toBe(`potato-workspace://join${hash}`);
    expect((document.getElementById('link') as HTMLTextAreaElement).value).toBe(`https://relay.acme.dev/join${hash}`);
    open(hash, 'zh-TW');
    expect(document.documentElement.lang).toBe('zh-TW');
  });

  it('does nothing with a missing or odd invite', () => {
    for (const hash of ['', '#', '#v=2&t=a', '#v=1&t="><img src=x>', '#javascript:alert(1)', `#v=1&t=${'a'.repeat(5000)}`]) {
      const page = open(hash);
      expect(page.ok, hash).toBe(false);
      expect(page.go.getAttribute('href'), hash).toBeNull();
      expect(page.location.href.startsWith('https://'), hash).toBe(true);
    }
    vi.restoreAllMocks();
  });

  it('loads nothing from anywhere else', () => {
    expect(html).not.toMatch(/<(script|img|link|iframe)[^>]+(src|href)=|url\(|@import|fetch\(|XMLHttpRequest/i);
  });
});
