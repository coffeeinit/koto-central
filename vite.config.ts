import vue from '@vitejs/plugin-vue';
import frappeui from 'frappe-ui/vite';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

function benchSocketioPort(): number | null {
  let directory = import.meta.dirname;
  while (directory !== path.dirname(directory)) {
    const config = path.join(directory, 'sites', 'common_site_config.json');
    if (fs.existsSync(config)) {
      return JSON.parse(fs.readFileSync(config, 'utf8')).socketio_port ?? null;
    }
    directory = path.dirname(directory);
  }
  return null;
}

export default defineConfig({
  define: {
    __SOCKETIO_PORT__: JSON.stringify(benchSocketioPort()),
  },
  plugins: [
    frappeui({
      lucideIcons: true,
      frontendRoute: '/dashboard',
      frappeProxy: false,
      jinjaBootData: false,
    }),
    vue(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, 'src'),
    },
    dedupe: ['reka-ui'],
  },
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    sourcemap: true,
    manifest: true,
  },
  server: {
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: process.env.DISABLE_HMR === 'true' ? null : {},
  },
  optimizeDeps: {
    exclude: ['frappe-ui'],
    include: [
      'vue',
      'vue-router',
      'reka-ui',
      'dayjs',
      'dompurify',
      'uqr',
      'vue-sonner',
      '@stripe/stripe-js',
      '@vueuse/core',
      '@floating-ui/vue',
      '@floating-ui/dom',
      'idb-keyval',
      'fuzzysort',
      'echarts/core',
      'echarts/charts',
      'echarts/components',
      'echarts/features',
      'echarts/renderers',
      'tippy.js',
      'engine.io-client',
      'socket.io-client',
      'debug',
    ],
  },
});
