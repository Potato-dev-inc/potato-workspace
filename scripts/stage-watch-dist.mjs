#!/usr/bin/env node
/** Stage the read-only watch page (packages/app/watch-dist, built by watch/build.mjs) for the Tauri resources. */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'packages/app/watch-dist');
const dest = join(root, 'packages/app/src-tauri/resources/watch-dist');

if (!existsSync(join(source, 'app.js'))) {
  console.error(`[stage-watch-dist] missing ${source} — run npm run build:watch first`);
  process.exit(1);
}
rmSync(dest, { recursive: true, force: true });
mkdirSync(dirname(dest), { recursive: true });
cpSync(source, dest, { recursive: true });
console.error(`[stage-watch-dist] staged ${source} → ${dest}`);
