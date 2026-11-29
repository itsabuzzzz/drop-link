import { defineConfig } from 'vite';

export default defineConfig({
  base: process.env.VITE_BASE_PATH ?? '/Drop-link-/',
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2020'
  }
});
