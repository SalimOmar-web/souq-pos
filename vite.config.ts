import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { VitePWA } from 'vite-plugin-pwa';

// `vite build --mode cloud` → one self-contained HTML file for the claude.ai cloud edition
// `vite build` → installable Android PWA (offline service worker, on-device database)
export default defineConfig(({ mode }) => {
  const cloud = mode === 'cloud';
  const version = process.env.npm_package_version || '1.0.0';
  return {
    base: './',
    define: { __BUILD__: JSON.stringify(`v${version} ${new Date().toISOString().slice(0, 10)}`), 'import.meta.env.VITE_TARGET': JSON.stringify(cloud ? 'cloud' : 'pwa') },
    plugins: [
      react(),
      cloud ? viteSingleFile({ removeViteModuleLoader: true }) : VitePWA({
        registerType: 'autoUpdate', injectRegister: 'auto',
        includeAssets: ['icon.svg', 'icon-192.png', 'icon-512.png'],
        workbox: { globPatterns: ['**/*.{js,css,html,woff2,png,svg}'], maximumFileSizeToCacheInBytes: 6_000_000, navigateFallback: 'index.html' },
        manifest: {
          name: 'نقطة بيع سوق', short_name: 'نقطة البيع', description: 'نقطة بيع عربية للمحامص ومحلات المكسرات والبهارات',
          lang: 'ar', dir: 'rtl', display: 'standalone', orientation: 'any', start_url: './', scope: './',
          background_color: '#F2F4F7', theme_color: '#FFFFFF',
          icons: [
            { src: 'icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: 'icon-512.png', sizes: '512x512', type: 'image/png' },
            { src: 'icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          ],
        },
      }),
    ],
    build: { outDir: cloud ? 'dist-cloud' : 'dist', assetsInlineLimit: cloud ? 100_000_000 : 4096, chunkSizeWarningLimit: 2000 },
    test: { environment: 'node' },
  };
});
