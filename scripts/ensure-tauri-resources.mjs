#!/usr/bin/env node
/**
 * Ensure Tauri bundle resource globs exist before `tauri dev` / `tauri build`.
 * `pwa-dist`, `bin` and `relay-worker` are gitignored and produced by the production build scripts.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pwaDist = join(root, 'packages/app/src-tauri/resources/pwa-dist');
const pwaAssets = join(pwaDist, 'assets');
const viteDist = join(root, 'packages/app/dist');
const binDir = join(root, 'packages/app/src-tauri/resources/bin');
const binName = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
const cloudflaredSource = join(root, 'node_modules/cloudflared/bin', binName);

const relayBundle = join(root, 'packages/app/src-tauri/resources/relay-worker/manifest.json');

function runNodeScript(scriptName) {
  const script = join(root, scriptName.includes('/') ? scriptName : `scripts/${scriptName}`);
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

function writeDevStubPwaDist() {
  mkdirSync(pwaAssets, { recursive: true });
  writeFileSync(
    join(pwaDist, 'index.html'),
    '<!doctype html><title>Potato Workspace PWA</title><p>Dev stub - run npm run build -w @potato-workspace/app for production assets.</p>\n',
    'utf-8',
  );
  writeFileSync(join(pwaAssets, 'dev-stub.txt'), 'dev\n', 'utf-8');
  console.error('[ensure-tauri-resources] wrote dev stub pwa-dist (vite serves the real UI in dev)');
}

function ensurePwaDist() {
  if (existsSync(join(pwaDist, 'index.html')) && existsSync(pwaAssets)) {
    return;
  }
  if (existsSync(viteDist)) {
    runNodeScript('stage-pwa-dist.mjs');
    return;
  }
  writeDevStubPwaDist();
}

/** `watch-dist` is gitignored and staged by the production build; a dev run gets an empty stub so the resource glob matches. */
function ensureWatchDist() {
  const dir = join(root, 'packages/app/src-tauri/resources/watch-dist');
  if (existsSync(dir)) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'dev-stub.txt'), 'dev\n', 'utf-8');
}

function ensureCloudflaredBin() {
  const dest = join(binDir, binName);
  if (existsSync(dest)) {
    return;
  }
  if (existsSync(cloudflaredSource)) {
    runNodeScript('bundle-cloudflared.mjs');
    return;
  }
  mkdirSync(binDir, { recursive: true });
  writeFileSync(dest, '', 'utf-8');
  console.error('[ensure-tauri-resources] cloudflared missing - wrote empty bin stub for tauri dev');
}

/** The relay Worker the app deploys for "Create team relay" (relay/worker/scripts/bundle-for-app.mjs). */
function ensureRelayBundle() {
  if (!existsSync(relayBundle)) runNodeScript('relay/worker/scripts/bundle-for-app.mjs');
}

export function ensureTauriResources() {
  ensurePwaDist();
  ensureWatchDist();
  ensureCloudflaredBin();
  ensureRelayBundle();
}

const invokedDirectly =
  process.argv[1] &&
  fileURLToPath(import.meta.url).replace(/\\/g, '/') ===
    process.argv[1].replace(/\\/g, '/');

if (invokedDirectly) {
  ensureTauriResources();
}
