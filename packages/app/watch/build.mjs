// `npm run build:watch`: bundles the app's REAL chat view (SessionChatView) into watch-dist/ as one script + stylesheet.
// Anything that can act (composer, Send, Stop, Retry, Allow/Deny, Undo, Keep, Branch, Remember, export, open file, every Tauri
// call) is swapped for a null stub at build time, so its code is not in watch-dist at all (see stubs.mjs).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import * as vite from 'vite';
import { APP, WATCH_DIST, watchViteConfig } from '../vite.watch.config.mjs';
import { STUBS, PACKAGE_STUBS, PATCHES } from './stubs.mjs';

const SRC = APP + '/src';
const norm = (p) => p.replaceAll('\\', '/').split('?')[0];
const rel = (id) => norm(id).replace(SRC + '/', '').replace(/\.(tsx?|jsx?)$/, '');
const STUB = '\0stub:';

// Anything on the stub list is replaced before it is read, so its own imports never enter the build.
function watchPlugin(seen, keep) {
  return {
    name: 'watch-stubs',
    enforce: 'pre',
    async resolveId(source, importer, opts) {
      if (importer?.startsWith('\0')) return null;
      for (const [re, key] of PACKAGE_STUBS) if (re.test(source)) return STUB + key;
      if (!importer) return null;
      const r = await this.resolve(source, importer, { ...opts, skipSelf: true });
      if (r && !r.external && !r.id.startsWith('\0')) {
        const key = rel(r.id);
        if (Object.hasOwn(STUBS, key)) return STUBS[key].startsWith('file:') ? APP + '/watch/stubs/' + STUBS[key].slice(5) : STUB + key;
      }
      return r;
    },
    load(id) {
      if (!id.startsWith(STUB)) return null;
      const key = id.slice(STUB.length);
      return Object.hasOwn(STUBS, key) ? STUBS[key] : PACKAGE_STUBS.find(([, k]) => k === key)[2];
    },
    async transform(code, id) {
      if (id.startsWith('\0')) return null;
      seen.add(norm(id));
      if (keep && /\/i18n\/(en|zh-TW)\/[^/]+\.ts$/.test(norm(id))) return pruneCatalog.call(this, code, id, keep);
      const edits = PATCHES[rel(id)];
      if (!edits) return null;
      for (const [from, to] of edits) {
        if (!from.test(code)) throw new Error('build patch no longer matches in ' + rel(id) + ': ' + from);
        code = code.replace(from, to);
      }
      return { code, map: null };
    },
  };
}

// The app's two language catalogs hold every message of the whole app. Only the messages the bundled files can name are kept:
// every quoted dotted string in them, plus any "prefix." that is joined to something at run time.
function usedKeys(files) {
  const words = new Set();
  const prefixes = new Set();
  for (const f of files) {
    if (f.includes('/i18n/')) continue;
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(['"`])([A-Za-z][\w-]*(?:\.[\w-]+)+)\1/g)) words.add(m[2]);
    for (const m of text.matchAll(/['"`]([A-Za-z][\w.-]*\.)(?:\$\{|['"`]\s*\+)/g)) prefixes.add(m[1]);
  }
  return { words, prefixes: [...prefixes] };
}

async function pruneCatalog(code, id, keep) {
  const js = (await vite.transformWithEsbuild(code, id, { loader: 'ts', format: 'esm' })).code;
  const ast = this.parse(js);
  const drop = [];
  for (const node of ast.body) {
    const obj = (node.type === 'VariableDeclaration' ? node : node.declaration)?.declarations?.[0]?.init;
    if (!obj || obj.type !== 'ObjectExpression') continue;
    for (const p of obj.properties) {
      const key = p.key?.value ?? p.key?.name;
      if (typeof key !== 'string') continue;
      const base = key.replace(/_(one|other)$/, '');
      if (!keep.words.has(key) && !keep.words.has(base) && !keep.prefixes.some((x) => key.startsWith(x))) drop.push([p.start, p.end + (/^\s*,/.exec(js.slice(p.end))?.[0].length ?? 0)]);
    }
  }
  let out = '';
  let at = 0;
  for (const [a, b] of drop) { out += js.slice(at, a); at = b; }
  return { code: out + js.slice(at), map: null };
}

// Pass 1 finds which app files the bundle really uses, so Tailwind scans only those and the catalogs keep only their words.
async function bundle(contentFiles, write, keep = null) {
  const seen = new Set();
  await vite.build(watchViteConfig({ plugin: watchPlugin(seen, keep), contentFiles, write }));
  return seen;
}

process.env.NODE_ENV = 'production'; // a build started from a test run must still be a production build
const first = await bundle([APP + '/watch/entry.tsx'], false);
const files = [...first].filter((f) => f.startsWith(SRC + '/') || f.startsWith(APP + '/watch/'));
await bundle(files, true, usedKeys(files));

// watch-dist must hold no absolute path, user name or source map.
const bad = [];
// Only as a path part: a short name like "user" would match ordinary code.
const userName = new RegExp('[\\\\/]' + basename(homedir()).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[\\\\/]', 'i');
let total = 0;
for (const f of readdirSync(WATCH_DIST)) {
  const p = join(WATCH_DIST, f);
  total += statSync(p).size;
  if (f.endsWith('.map')) bad.push(f + ' is a source map');
  if (/\.(js|css|svg)$/.test(f)) {
    const text = readFileSync(p, 'utf8');
    for (const re of [/[A-Za-z]:[\\/][^\s"'`]*(Users[\\/]+(?!you)|potato-workspace|pm-wt|node_modules)/i, userName, /pm-wt/i, /sourceMappingURL/]) if (re.test(text)) bad.push(`${f} matches ${re}`);
  }
}
if (bad.length) { console.error('watch-dist check FAILED:\n  ' + bad.join('\n  ')); process.exit(1); }
console.log(`built ${readdirSync(WATCH_DIST).length} files, ${(total / 1024).toFixed(0)} KiB, no absolute paths or user names inside`);
