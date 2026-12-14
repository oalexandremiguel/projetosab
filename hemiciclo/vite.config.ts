import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// Publicado dentro da Plataforma Are&Be, em projetosab.areandbe.pt/hemiciclo/.
// O build vai para ../site/hemiciclo, a pasta que o Netlify já publica (não há build no Netlify).
export default defineConfig({
  base: '/hemiciclo/',
  build: { outDir: '../site/hemiciclo', emptyOutDir: true },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['themes/**/*'],
      manifest: {
        name: 'Hemiciclo · cronómetro de assembleias',
        short_name: 'Hemiciclo',
        lang: 'pt-PT',
        display: 'standalone',
        background_color: '#0E2A47',
        theme_color: '#2873B9',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }],
      },
      workbox: {
        navigateFallback: '/hemiciclo/index.html',
        navigateFallbackAllowlist: [/^\/hemiciclo\//],
        globPatterns: ['**/*.{js,css,html,svg,webp,png,woff2}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.(googleapis|gstatic)\.com\/.*/,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'google-fonts' },
          },
        ],
      },
    }),
  ],
  server: { port: 5173, strictPort: true },
})
