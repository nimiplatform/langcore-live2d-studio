import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import { nimiManagedWebBundlePlugin } from './nimi/managedWebBundle.ts';

const repoRoot = fileURLToPath(new URL('.', import.meta.url));
const nimiEntryHtmlPath = fileURLToPath(new URL('./nimi/index.html', import.meta.url));

function nimiEntryHtmlPlugin(): Plugin {
  return {
    name: 'nimi-entry-html',
    enforce: 'pre',
    transformIndexHtml: {
      order: 'pre',
      handler() {
        return readFileSync(nimiEntryHtmlPath, 'utf8');
      },
    },
  };
}

export default defineConfig({
  base: './',
  cacheDir: '.vite',
  publicDir: 'public',
  plugins: [
    nimiEntryHtmlPlugin(),
    nimiManagedWebBundlePlugin(repoRoot),
    nimiAppVitePlugin(),
    react(),
    tailwindcss(),
  ],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
  },
  server: {
    watch: {
      ignored: ['**/.nimi/local/**', '**/dist/**', '**/dist-web/**'],
    },
  },
});
