import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    maxWorkers: 2,
    testTimeout: 20_000,
    setupFiles: './src/test/setup.ts',
    // jsdom создаётся один раз на воркер, а не на каждый файл (изоляция файлов сохраняется)
    pool: 'vmThreads',
  },
});
