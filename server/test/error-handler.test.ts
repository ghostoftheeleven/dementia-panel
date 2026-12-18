import { describe, expect, it } from 'vitest';
import { redactUrlForLog } from '../src/middleware/error-handler.js';

describe('адрес в журнале ошибок', () => {
  it('скрывает токен подписки: он даёт рабочие конфиги с приватными ключами', () => {
    expect(redactUrlForLog('/sub/sub_0123456789abcdef?format=clash')).toBe('/sub/[скрыто]');
    expect(redactUrlForLog('/SUB/sub_0123456789abcdef')).toBe('/SUB/[скрыто]');
  });

  it('оставляет обычные пути для разбора сбоя и не пишет строку запроса', () => {
    expect(redactUrlForLog('/api/servers/12?search=иван')).toBe('/api/servers/12');
    expect(redactUrlForLog('/api/federation/v1/nodes')).toBe('/api/federation/v1/nodes');
  });
});
