import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

const IS_WIN = process.platform === 'win32';
const normPath = (p: string): string => {
  const clean = p.replaceAll('\\', '/').split('?')[0];
  return IS_WIN ? clean.toLowerCase() : clean;
};

const SHIM_URL = new URL('./src/lib/tauri-core.ts', import.meta.url);
const SHIM = (SHIM_URL.protocol === 'file:' ? fileURLToPath(SHIM_URL) : SHIM_URL.pathname).replaceAll('\\', '/');
const SHIM_NORM = normPath(SHIM);

/** Sends every `invoke` import (ours, the plugins', and the event module's own `./core.js`) to src/lib/tauri-core.ts, which
 *  wraps the real one. The shim itself is left alone so it reaches the real package (no alias loop). Nothing touches the
 *  read-only Tauri internals. */
export function tauriCoreShim(): Plugin {
  return {
    name: 'tauri-core-shim',
    enforce: 'pre',
    config() {
      // Keep Tauri's pure-ESM packages out of esbuild pre-bundling so dev mode also routes their internal `./core.js`
      // and `@tauri-apps/api/core` imports through this shim instead of inlining the unwrapped module.
      return {
        optimizeDeps: {
          exclude: ['@tauri-apps/api', '@tauri-apps/plugin-dialog', '@tauri-apps/plugin-store'],
        },
      };
    },
    resolveId(source, importer, options) {
      if (!importer) return null;
      // Vite's esbuild dep-scan caches resolveId by `id + dirname(importer)`. Since `src/lib/tauri-core.ts` shares
      // `src/lib/` with other importers (`files-api.ts`, etc.), aliasing during scan makes the shim's own
      // `export * from '@tauri-apps/api/core'` hit that cache and self-alias.
      if ((options as { scan?: boolean } | undefined)?.scan) return null;
      const from = importer.replaceAll('\\', '/').split('?')[0];
      if (normPath(from) === SHIM_NORM) return null;
      if (source === '@tauri-apps/api/core') return SHIM;
      if (/^\.\/core(\.js)?$/.test(source) && from.includes('/@tauri-apps/api/')) return SHIM;
      return null;
    },
  };
}
