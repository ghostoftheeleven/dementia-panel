import { afterEach, describe, expect, it, vi } from 'vitest';
import { uptimeApi } from './uptime';

const jsonResponse = (body: unknown = {}) => new Response(JSON.stringify(body), {
  status: 200,
  headers: { 'Content-Type': 'application/json' },
});

describe('uptimeApi maintenance/incidents contract', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('запрашивает открытые инциденты с offset и open=1, а общий список без open', async () => {
    const fetchMock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(jsonResponse({ items: [], total: 0 })));
    vi.stubGlobal('fetch', fetchMock);

    await uptimeApi.getUptimeIncidents({ offset: 20, openOnly: true });
    await uptimeApi.getUptimeIncidents({ offset: 40, openOnly: false });

    expect(fetchMock.mock.calls[0][0]).toBe('/api/uptime/incidents?offset=20&open=1');
    expect(fetchMock.mock.calls[1][0]).toBe('/api/uptime/incidents?offset=40');
  });

  it('отправляет окно обслуживания и отменяет его тем же ресурсом', async () => {
    const fetchMock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(jsonResponse({ id: 1 })));
    vi.stubGlobal('fetch', fetchMock);

    await uptimeApi.scheduleUptimeMaintenance(1, { start: '2026-12-15T10:00:00.000Z', minutes: 90 });
    await uptimeApi.cancelUptimeMaintenance(1);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/uptime/1/maintenance');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'PUT' });
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({
      start: '2026-12-15T10:00:00.000Z',
      minutes: 90,
    });
    expect(fetchMock.mock.calls[1][0]).toBe('/api/uptime/1/maintenance');
    expect(fetchMock.mock.calls[1][1]).toMatchObject({ method: 'DELETE' });
  });

  it('запрашивает хронологию инцидента отдельным безопасным ресурсом', async () => {
    const fetchMock = vi.fn((_url: string, _options: RequestInit) => Promise.resolve(jsonResponse([])));
    vi.stubGlobal('fetch', fetchMock);

    await uptimeApi.getUptimeIncidentTimeline(7);

    expect(fetchMock.mock.calls[0][0]).toBe('/api/uptime/incidents/7');
  });
});
