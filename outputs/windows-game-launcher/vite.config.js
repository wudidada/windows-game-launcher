import { defineConfig } from 'vite';

export default defineConfig({
  clearScreen: false,
  build: { rollupOptions: { input: { main: 'index.html', reader: 'reader.html', achievementOverlay: 'achievement-overlay.html', trayMenu: 'tray-menu.html' } } },
  server: { port: 1420, strictPort: true, watch: { ignored: ['**/src-tauri/**'] } }
});
