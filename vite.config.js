import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 3000,
    strictPort: true,
    allowedHosts: [
      'r7d33g7xyh-3000.agent37.app',
      '.agent37.app',
      'pv-8bac9ecfce1c-a37l-157cbcd0-1118-4d0f-b994-e7e733152dae.freebuff.site',
      'pv-8bac9ecfce1c-a37l-6cb3cfe9-cba0-4a0c-9af2-3ca8e9be84be.freebuff.site',
      'pv-8bac9ecfce1c-a37l-27a9a159-01e1-42e9-ad06-fba7b18cec62.freebuff.site',
      'localhost'
    ],
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3001',
        changeOrigin: false
      }
    }
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsInlineLimit(filePath) {
      // Logo dipakai lintas halaman dan dapat di-cache sebagai file dengan hash.
      if (/[/\\](?:app|operator)-logos[/\\]/.test(filePath)) return false;
    }
  }
});
