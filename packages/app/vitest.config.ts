import { defineConfig } from 'vitest/config';
import { tauriCoreShim } from './vite-tauri-core';

export default defineConfig({
  plugins: [tauriCoreShim()],
  test: {
    // Node by default: a test that needs `document` or `window` says so on its first line with
    // `// @vitest-environment jsdom`. Building a jsdom window for every file cost about 40 % of a full run
    // (see docs/DEV-SPEED.md); most of the files never touch the DOM.
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}', 'watch/**/*.test.ts', 'vite-bridge-proxy.test.ts'],
    // vmThreads builds the jsdom window inside a vm context instead of a fresh worker per file, which cut
    // jsdom setup by about two thirds in the sister project. `npm run test:safe` falls back to forks.
    pool: 'vmThreads',
    css: false,
    // The editor imports several CodeMirror packages at once; run them through vite-node, because native ESM linking in the
    // vm pool fails at random ("request for '@lezer/common' is not in cache") when they load in parallel.
    server: { deps: { inline: [/@codemirror\//, /@lezer\//] } },
    // "Show terminals" is off by default in the app; the older tests are about terminals, so they start with it on (a test of the
    // hidden state calls forceShowTerminals(false) itself).
    setupFiles: ['src/test-setup.ts'],
  },
});
