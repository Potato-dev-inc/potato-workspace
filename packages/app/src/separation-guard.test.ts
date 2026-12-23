// Guard: what the app writes into agent configs, skills, plugin manifests, the client name and resource
// addresses uses the Potato Workspace names, never the old Puppet Master ones. The rules and the short list
// of documented compat files (old program name kept for installs that still point at it) live in
// scripts/check-separation.mjs; this runs it in the normal test run.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

describe('separation guard', () => {
  it('finds no old product name in app-written config, skills, client name or resource scheme', () => {
    const script = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../scripts/check-separation.mjs');
    const run = spawnSync(process.execPath, [script], { encoding: 'utf8' });
    expect(run.stderr + run.stdout).toContain('[separation] clean');
    expect(run.status).toBe(0);
  });
});
