import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icons/favicon-64.png', 'marca/*.png'],
      manifest: {
        name: 'PVPro3',
        short_name: 'PVPro3',
        description: 'Gestão de pastagem por lotação ocorrida.',
        lang: 'pt-BR',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#F7F6F2',
        theme_color: '#2F4538',
        icons: [
          { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Tudo entra no precache, inclusive os chunks das telas de escritório:
        // depois da primeira visita o app abre inteiro sem sinal.
        globPatterns: ['**/*.{js,css,html,svg,png,woff2}'],
        navigateFallback: '/index.html',
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    // Os testes de tela digitam e clicam de verdade; em máquina carregada passam de 5 s.
    testTimeout: 30_000,
    // Cada arquivo de banco sobe um Postgres inteiro; em paralelo, a máquina pesa.
    hookTimeout: 180_000,
  },
});
