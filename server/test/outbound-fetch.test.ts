import dns from 'node:dns/promises';
import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { outboundFetch } from '../src/utils/outbound-fetch.js';

async function startServer(handler: http.RequestListener) {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('outboundFetch: pinned DNS и безопасные внешние запросы', () => {
  it('подключается только к заранее проверенному IP и сохраняет Host исходного имени', async () => {
    const seen: { host?: string; body?: string } = {};
    const srv = await startServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk));
      req.on('end', () => {
        seen.host = req.headers.host;
        seen.body = Buffer.concat(chunks).toString();
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('ok');
      });
    });
    const lookup = vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);

    try {
      const res = await outboundFetch(`http://pinned.example:${srv.port}/path?q=1`, {
        method: 'POST',
        headers: { 'x-test': 'yes' },
        body: 'payload',
      }, { allowHttp: true, allowLoopback: true });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('ok');
      expect(seen.host).toBe(`pinned.example:${srv.port}`);
      expect(seen.body).toBe('payload');
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      await srv.close();
    }
  });

  it('redirect:error отклоняет перенаправление, redirect:manual возвращает его для ручной проверки', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(302, { location: '/next' });
      res.end();
    });
    try {
      await expect(outboundFetch(`http://127.0.0.1:${srv.port}/`, { redirect: 'error' }, { allowHttp: true, allowLoopback: true }))
        .rejects.toThrow(/redirect/i);
      const manual = await outboundFetch(`http://127.0.0.1:${srv.port}/`, { redirect: 'manual' }, { allowHttp: true, allowLoopback: true });
      expect(manual.status).toBe(302);
      expect(manual.headers.get('location')).toBe('/next');
      await manual.body?.cancel();
    } finally {
      await srv.close();
    }
  });


  it('корректно возвращает ответ 204 без тела', async () => {
    const srv = await startServer((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    try {
      const res = await outboundFetch(`http://127.0.0.1:${srv.port}/`, {}, { allowHttp: true, allowLoopback: true });
      expect(res.status).toBe(204);
      expect(res.body).toBeNull();
      expect(await res.text()).toBe('');
    } finally {
      await srv.close();
    }
  });

  it('не делает второй DNS-запрос при подключении: rebinding после проверки не влияет на адрес сокета', async () => {
    let connected = false;
    const srv = await startServer((_req, res) => {
      connected = true;
      res.end('ok');
    });
    const lookup = vi.spyOn(dns, 'lookup').mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    try {
      const res = await outboundFetch(`http://rebinding.invalid:${srv.port}/`, {}, { allowHttp: true, allowLoopback: true });
      expect(res.ok).toBe(true);
      await res.body?.cancel();
      expect(connected).toBe(true);
      expect(lookup).toHaveBeenCalledTimes(1);
    } finally {
      await srv.close();
    }
  });
});
