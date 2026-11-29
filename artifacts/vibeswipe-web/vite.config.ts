import { mkdirSync, writeFileSync } from 'fs';
import path from 'path';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { queryClientSingletonGuard } from './build/query-client-singleton.mjs';

import runtimeErrorOverlay from '@replit/vite-plugin-runtime-error-modal';

const rawPort = process.env.PORT;

if (!rawPort) {
  throw new Error(
    'PORT environment variable is required but was not provided.',
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const basePath = process.env.BASE_PATH;

function assetLinksJson() {
  return `${JSON.stringify([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: process.env.TWA_ANDROID_PACKAGE_NAME || 'PLACEHOLDER_ANDROID_PACKAGE_NAME',
        sha256_cert_fingerprints: [
          process.env.TWA_SHA256_CERT_FINGERPRINT || 'PLACEHOLDER_SHA256_FINGERPRINT',
        ],
      },
    },
  ], null, 2)}\n`;
}

function twaAssetLinks() {
  const serve = (req: { url?: string }, res: { setHeader: (name: string, value: string) => void; end: (body: string) => void }, next: () => void) => {
    const requestPath = req.url?.split('?')[0];
    if (requestPath !== '/.well-known/assetlinks.json') {
      next();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Cache-Control', 'no-cache');
    res.end(assetLinksJson());
  };
  return {
    name: 'twa-assetlinks',
    enforce: 'post' as const,
    configureServer(server: { middlewares: { use: (handler: typeof serve) => void } }) {
      server.middlewares.use(serve);
    },
    configurePreviewServer(server: { middlewares: { use: (handler: typeof serve) => void } }) {
      server.middlewares.use(serve);
    },
    closeBundle() {
      const directory = path.resolve(import.meta.dirname, 'dist/public/.well-known');
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, 'assetlinks.json'), assetLinksJson());
    },
  };
}

if (!basePath) {
  throw new Error(
    'BASE_PATH environment variable is required but was not provided.',
  );
}

export default defineConfig({
  base: basePath,
  define: {
    'import.meta.env.VITE_MYAGE_EXTERNAL_CLERK_PUBLISHABLE_KEY': JSON.stringify(
      process.env.MYAGE_EXTERNAL_CLERK_PUBLISHABLE_KEY ?? '',
    ),
  },
  plugins: [
    queryClientSingletonGuard(),
    twaAssetLinks(),
    react(),
    tailwindcss({ optimize: false }),
    runtimeErrorOverlay(),
    ...(process.env.NODE_ENV !== 'production' &&
    process.env.REPL_ID !== undefined
      ? [
          await import('@replit/vite-plugin-cartographer').then((m) =>
            m.cartographer({
              root: path.resolve(import.meta.dirname, '..'),
            }),
          ),
          await import('@replit/vite-plugin-dev-banner').then((m) =>
            m.devBanner(),
          ),
        ]
      : []),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
      '@assets': path.resolve(
        import.meta.dirname,
        '..',
        '..',
        'attached_assets',
      ),
      'wouter': path.resolve(import.meta.dirname, 'src/lib/router-compat.tsx'),
    },
    // Shared API hooks and the app must use the same QueryClientContext.
    dedupe: ['react', 'react-dom', '@tanstack/react-query'],
  },
  root: path.resolve(import.meta.dirname),
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist/public'),
    emptyOutDir: true,
  },
  server: {
    port,
    strictPort: true,
    host: '0.0.0.0',
    allowedHosts: true,
    fs: {
      strict: true,
    },
  },
  preview: {
    port,
    host: '0.0.0.0',
    allowedHosts: true,
  },
});
