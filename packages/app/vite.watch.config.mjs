// The build of the read-only watch page (see watch/build.mjs). Its own entry and output: the normal app build (vite.config.ts)
// does not know this page and its bundle is not touched.
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwindcss from 'tailwindcss';
import autoprefixer from 'autoprefixer';

export const APP = dirname(fileURLToPath(import.meta.url)).replaceAll('\\', '/');
export const WATCH_DIST = join(APP, 'watch-dist');
const SRC = APP + '/src';
const COLOURS = ['bg', 'panel', 'raised', 'border', 'accent', 'ok', 'warn', 'err', 'muted', 'text'];

/** `plugin` is the stub plugin (watch/build.mjs); `contentFiles` the app files Tailwind scans. */
export function watchViteConfig({ plugin, contentFiles, write }) {
  return {
    configFile: false,
    mode: 'production',
    root: APP + '/watch',
    base: './',
    cacheDir: join(tmpdir(), 'pm-watch-vite-cache'),
    envDir: false,
    logLevel: 'warn',
    publicDir: false,
    plugins: [plugin, react()],
    resolve: { alias: [{ find: /^@\//, replacement: SRC + '/' }] },
    css: {
      postcss: {
        plugins: [
          tailwindcss({ content: contentFiles, theme: { extend: { colors: Object.fromEntries(COLOURS.map((c) => [c, `rgb(var(--pm-${c}) / <alpha-value>)`])) } } }),
          autoprefixer(),
        ],
      },
    },
    define: { 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"' },
    esbuild: { legalComments: 'none' },
    build: {
      write,
      outDir: WATCH_DIST,
      emptyOutDir: true,
      assetsDir: '',
      target: 'es2022',
      minify: 'esbuild',
      sourcemap: false,
      cssCodeSplit: false,
      reportCompressedSize: false,
      assetsInlineLimit: 0,
      chunkSizeWarningLimit: 4000,
      rollupOptions: {
        input: APP + '/watch/entry.tsx',
        output: {
          entryFileNames: 'app.js',
          chunkFileNames: '[name].js',
          assetFileNames: (a) => ((a.names?.[0] ?? a.name ?? '').endsWith('.css') ? 'app.css' : '[name]-[hash][extname]'),
          inlineDynamicImports: true,
        },
        onwarn(w, warn) { if (w.code !== 'SOURCEMAP_ERROR') warn(w); },
      },
    },
  };
}
