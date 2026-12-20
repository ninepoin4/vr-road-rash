import { defineConfig } from 'vite';
import basicSsl from '@vitejs/plugin-basic-ssl';

const useHttps = process.env.HTTPS === '1' || process.argv.includes('--https');

export default defineConfig({
  base: './',
  plugins: useHttps ? [basicSsl()] : [],
  server: {
    host: true,
    port: 5175,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
