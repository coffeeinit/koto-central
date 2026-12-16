import tailwindcss from '@tailwindcss/vite'

const apiTarget = 'http://127.0.0.1:8080'

export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: false },
  css: ['~/assets/css/app.css'],
  vite: {
    plugins: [tailwindcss()],
    server: {
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          configure(proxy) {
            const proxyWithEvents = proxy as unknown as {
              on(event: 'proxyReq', handler: (request: { setHeader(name: string, value: string): void }) => void): void
            }
            proxyWithEvents.on('proxyReq', (proxyReq) => {
              // The Go API checks same-origin writes. The browser talks to
              // the Nuxt dev server while Vite proxies requests to Go.
              proxyReq.setHeader('Origin', apiTarget)
            })
          },
        },
      },
    },
  },
  nitro: { preset: 'static' },
  app: {
    head: {
      title: 'MicroVM Runner',
      meta: [
        { name: 'description', content: 'Pull, store, and run Firecracker MicroVM images.' },
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      ],
    },
  },
  typescript: { strict: true, typeCheck: true },
})
