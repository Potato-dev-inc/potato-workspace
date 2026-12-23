#!/usr/bin/env node
// Guard: Potato Workspace must not use the other product's names for its own paths, ports,
// tool-server key or skills. Deliberate mentions (the legacy folder name used only to copy old
// data, the kept crate/binary names, the checkpoint env scrub list) are allowed.
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const scanRoots = ['packages/app/src-tauri/src', 'packages/app/src-tauri/crates', 'packages/app/src', 'packages/shared/src', 'packages/cli/src', 'packages/mcp-server/src'];

const banned = [
  // A production path or env var belonging to the other product.
  [/\.puppet-master\b/, 'path folder `.puppet-master`'],
  [/\bPUPPET_MASTER_[A-Z_]+/, 'environment variable `PUPPET_MASTER_*`'],
  [/@puppet-master\//, 'package scope `@puppet-master/`'],
  [/puppet-master:\/\//, 'resource URI `puppet-master://`'],
  // Our own tool-server key must never be the other product's name.
  [/mcpServers\.puppet-master\b/, 'agent config key `mcpServers.puppet-master`'],
  [/mcp_servers\.puppet-master\b/, 'agent config key `mcp_servers.puppet-master`'],
  [/mcp\.puppet-master\b/, 'agent config key `mcp.puppet-master`'],
  [/["'`]puppet-master["'`]/, 'tool-server key `puppet-master`'],
  // The MCP program and the watcher bundle are `potato-workspace-mcp` / `potato-workspace-cli`. The old file name
  // `puppet-master-mcp` survives only where an old install still points at it (see `compatFiles`).
  [/puppet-master-mcp|puppet-master-cli(?!ent)/, 'old program name `puppet-master-mcp` / `puppet-master-cli`'],
  // Text a person or an agent reads is "Potato Workspace". Comments and the compat files may name the old product.
  [/Puppet Master/, 'visible name `Puppet Master`', 'code-only'],
  // Our own port range must stay away from the other product's 17321..17399.
  [/\(17321,\s*17399\)/, 'bridge port range 17321..17399'],
  [/17321\.\.=17330/, 'shim probe range 17321..=17330'],
  [/(PORT_MIN|PORT_MAX|BRIDGE_PORT_MIN|BRIDGE_PORT_MAX)[^=\n]*=\s*173\d\d\b/, "bridge port constant in the other product's 173xx range"],
];

// These lines are deliberate and safe: they only recognise/never write the old names, or keep
// the existing crate/binary names (a later, separate rename).
const allow = [
  /LEGACY_PROJECT_DIR_NAME|LEGACY_HOME_DIR_NAME|LEGACY_COMPANION_HOME_DIR_NAME/,
  // The one place that names the other product's bridge port range: Point and Fix keeps refusing it,
  // so a preview can never open another app's bridge.
  /OTHER_PRODUCT_BRIDGE_RANGE/,
  /ALWAYS_DROP|"GIT_",\s*"POTATO_WORKSPACE",\s*"PM_"/,
  /puppet_master_app_lib|puppet_master_app\b/,
  // mcp_shim/endpoint.rs: the legacy tool-server key and env var are read only to explain an old
  // failure, and one test fixture models another product's bridge. These exact lines only.
  /The legacy variable an old "puppet-master" MCP entry sets\./,
  /const LEGACY_PORT_FILE_ENV: &str = "PUPPET_MASTER_BRIDGE_PORT_FILE";/,
  /let foreign = \|port: u16\| \(port == 17430\)\.then\(\|\| json!\(\{"product": "puppet-master"/,
];

// Files that deliberately keep an old name, each for a stated reason:
//  - agent_hooks/install/stable_exe.rs: the frozen hook copy keeps its path (vendor configs hold it; Codex re-asks to trust a new one).
//  - agent_hooks/render.rs, pane_jobs/select.rs: recognise the old program name (entries written before the rename).
//  - agent_hooks/tests, mcp_install/legacy*.rs, mcp_install/stale_tests.rs: fixtures of old installs and the migration.
//  - bin/puppet-master-mcp.rs, Cargo.toml: the second bin that keeps shipping the old file name.
//  - the lines of glossary / brand tests that must spell the old name to forbid it.
const compatFiles = [
  /agent_hooks\/install\/stable_exe\.rs$/, /agent_hooks\/render\.rs$/, /agent_hooks\/mod\.rs$/, /agent_hooks\/tests\//,
  /pane_jobs\/select\.rs$/, /mcp_install\/legacy(_tests)?\.rs$/, /mcp_install\/stale(_tests)?\.rs$/,
  /src\/bin\/puppet-master-mcp\.rs$/, /src\/bin\/potato-workspace-mcp\.rs$/, /src-tauri\/Cargo\.toml$/,
  /mcp_shim\/(endpoint|hook)\.rs$/, /app\/src\/brand-labels\.test\.ts$/, /app\/src\/lib\/glossary(\.test)?\.(ts|tsx)$/, /app\/src\/lib\/roam-rules\.test\.ts$/,
];
const isComment = (line) => /^\s*(\/\/|\*|\/\*|#)/.test(line);

const exts = new Set(['.rs', '.ts', '.tsx', '.js', '.mjs', '.cjs', '.toml', '.json']);

function walk(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'target' || name === 'dist' || name.endsWith('.bundle.cjs') || name.endsWith('.bundle.mjs')) continue;
    const path = join(dir, name);
    const st = statSync(path);
    if (st.isDirectory()) out.push(...walk(path));
    else if (exts.has(name.slice(name.lastIndexOf('.')))) out.push(path);
  }
  return out;
}

const problems = [];
for (const rel of scanRoots) {
  for (const file of walk(join(root, rel))) {
    // The migration of old entries and its fixtures name the old key on purpose, and nothing else.
    if (/mcp_install[\\/]legacy(_tests)?\.rs$|agent_pack[\\/]legacy_key\.rs$/.test(file)) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      if (allow.some((re) => re.test(line))) return;
      for (const [re, what, mode] of banned) {
        if (mode === 'code-only' && isComment(line)) continue;
        if (/old program name|visible name/.test(what) && compatFiles.some((c) => c.test(file.split('\\').join('/')))) continue;
        if (re.test(line)) problems.push(`${relative(root, file)}:${i + 1}: ${what}\n    ${line.trim().slice(0, 160)}`);
      }
    });
  }
}

// The skill pack must be named for this product.
const skills = join(root, 'integrations', 'skills');
if (existsSync(skills) && readdirSync(skills).some((n) => /puppet/i.test(n))) {
  problems.push(`integrations/skills still has a puppet-named skill`);
}

// Everything the app copies into an agent (skills, plugin manifests, agent instructions) is named for this product.
// Compat: a skill may say the old connector key once, only to tell an agent which old entry to ignore (none do today).
function walkAll(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walkAll(path) : [path];
  });
}
for (const file of [...walkAll(join(root, 'integrations')), ...walkAll(join(root, '.agents'))]) {
  if (!/\.(md|json|toml|yaml|yml|txt|mdc)$/i.test(file)) continue;
  readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
    if (/puppet[- ]?master/i.test(line)) problems.push(`${relative(root, file)}:${i + 1}: agent-facing text names the old product: ${line.trim().slice(0, 160)}`);
  });
}

if (problems.length) {
  console.error(`[separation] ${problems.length} problem(s):`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log('[separation] clean: no other-product paths, ports, tool key or skill names.');
