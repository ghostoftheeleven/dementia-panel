import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    setupFiles: ['test/setup.ts'],
    // Каждый файл получает свою временную БД и может идти параллельно. Исключение — прогон с общими
    // реальными Docker-нодами (e2e): там файлы делят контейнеры и обязаны выполняться последовательно.
    fileParallelism: process.env.VELAFALL_TEST_SERIAL !== '1',
  },
});
