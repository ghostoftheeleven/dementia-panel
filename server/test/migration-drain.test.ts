import { beforeAll, expect, it } from 'vitest';
import { initDatabase } from '../src/db/index.js';
import { beginActivity } from '../src/services/activity.js';
import { MigrationService } from '../src/services/migration.service.js';
import { runExclusive } from '../src/services/provision-queue.js';

beforeAll(() => initDatabase());

it('не создаёт снимок при занятой очереди и снимает паузу по таймауту', async () => {
  MigrationService.prepare();
  await runExclusive('bridge:1', async () => {
    await expect(MigrationService.exportWhenIdle(0)).rejects.toThrow(/ещё выполняются/);
  });
  expect(MigrationService.isBackgroundPaused()).toBe(false);
  expect(MigrationService.getState()).toBe('prepared');
});

it('ждёт завершения опроса, не допускает второй экспорт и сохраняет паузу после снимка', async () => {
  MigrationService.prepare();
  const release = beginActivity();
  const archive = MigrationService.exportWhenIdle();
  expect(MigrationService.isBackgroundPaused()).toBe(true);
  expect(MigrationService.getState()).toBe('prepared');
  await expect(MigrationService.exportWhenIdle()).rejects.toThrow(/уже запущена/);
  release();
  await expect(archive).resolves.toBeInstanceOf(Buffer);
  expect(MigrationService.getState()).toBe('exporting');
  MigrationService.cancel();
});

it('после отключения клиента учитывает асинхронную запись до завершения обработчика', async () => {
  const { asyncHandler } = await import('../src/utils/http.js');
  const { hasActivity } = await import('../src/services/activity.js');
  let finish!: () => void;
  const handler = asyncHandler(() => new Promise<void>(resolve => { finish = resolve; }));
  handler({method: 'PUT'} as never, {} as never, () => {});
  expect(hasActivity()).toBe(true);
  finish();
  await new Promise(resolve => setImmediate(resolve));
  expect(hasActivity()).toBe(false);
});
