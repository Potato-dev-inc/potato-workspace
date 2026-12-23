#!/usr/bin/env node
/**
 * Bundle @potato-workspace/mcp into a single Node script for the Tauri app bundle.
 * Production Codex/Claude/OpenCode configs invoke this file — not `npx @potato-workspace/mcp`
 * (that package is not published to npm).
 */
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { cliBundleOptions } from './cli-bundle-options.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outfile = resolve(root, 'packages/app/src-tauri/resources/mcp-stdio.bundle.cjs');
const entry = resolve(root, 'packages/mcp-server/src/index.ts');
const binName = process.platform === 'win32' ? 'potato-workspace-mcp.exe' : 'potato-workspace-mcp';
const mcpDistBinary = resolve(root, 'packages/mcp-server/dist', binName);
const resourceBin = resolve(root, 'packages/app/src-tauri/resources/bin');
const resourceBinary = resolve(resourceBin, binName);

function run(cmd, args) {
  const result = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: true });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

run('npm', ['run', 'build', '-w', '@potato-workspace/shared']);

const mcpDist = resolve(root, 'packages/mcp-server/dist/index.js');
if (!existsSync(mcpDist)) {
  const mcpBuild = spawnSync('npm', ['run', 'build', '-w', '@potato-workspace/mcp'], {
    cwd: root,
    stdio: 'inherit',
    shell: true,
  });
  if (mcpBuild.status !== 0) {
    console.error('[bundle-mcp] @potato-workspace/mcp build failed — bundling from source via esbuild');
  }
}

const rustBuild = spawnSync('node', ['scripts/build-rust-mcp.mjs'], {
  cwd: root,
  stdio: 'inherit',
  shell: true,
});
if (rustBuild.status !== 0) {
  console.error('[bundle-mcp] Rust MCP build failed — continuing with legacy bundle');
}
if (existsSync(mcpDistBinary)) {
  mkdirSync(resourceBin, { recursive: true });
  copyFileSync(mcpDistBinary, resourceBinary);
  if (process.platform !== 'win32') {
    chmodSync(resourceBinary, 0o755);
  }
  console.error(`[bundle-mcp] staged Rust MCP binary ${resourceBinary}`);
}

mkdirSync(dirname(outfile), { recursive: true });

// Standalone watcher for `watch_command`: an absolute-path script works from any directory,
// unlike `npx potato-workspace`. ESM because the CLI uses import.meta.
try {
  await esbuild.build(cliBundleOptions(root, resolve(root, 'packages/app/src-tauri/resources/potato-workspace-cli.bundle.mjs')));
} catch (err) {
  console.error('[bundle-mcp] CLI bundle failed — watch_command falls back to npx', err);
}

try {
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'cjs',
    outfile,
    logLevel: 'info',
  });
  console.error(`[bundle-mcp] wrote ${outfile}`);
} catch (err) {
  if (existsSync(outfile)) {
    console.error('[bundle-mcp] esbuild failed — keeping existing mcp-stdio.bundle.cjs');
  } else {
    throw err;
  }
}
