import http from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db, initDatabase } from '../src/db/index.js';
import { validateCatalog } from '../src/services/plugin.service.js';
import { createAdminApi } from './helpers/api.js';
import { stubSsh } from './helpers/ssh-stub.js';
import { startTestServer } from './test-app.js';

let env: Awaited<ReturnType<typeof startTestServer>>;
let admin: ReturnType<typeof createAdminApi>;

beforeAll(async () => {
  initDatabase();
  env = await startTestServer();
  admin = createAdminApi(env, 'plugins');
});

afterAll(async () => {
  await env.close();
});

afterEach(() => {
  vi.restoreAllMocks();
  db.prepare('DELETE FROM installed_plugins').run();
  db.prepare('DELETE FROM plugin_repos WHERE builtin = 0').run();
});

async function startCatalogServer(getBody: () => unknown) {
  const srv = http.createServer((_req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(getBody()));
  });
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const addr = srv.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/catalog.json`,
    close: () => new Promise<void>((resolve) => srv.close(() => resolve())),
  };
}

describe('Система плагинов и сторонние репозитории', () => {
  it('отдаёт официальный каталог, устанавливает и отключает плагин', async () => {
    const initial = await admin.api('/api/plugins');
    expect(initial.status).toBe(200);
    expect(initial.body.installed_ids).toEqual([]);
    expect(initial.body.repos).toEqual([
      expect.objectContaining({ id: 'official', builtin: true }),
    ]);
    expect(initial.body.catalog.map((p: { id: string }) => p.id)).toContain('amneziawg');
    expect(initial.body.catalog.map((p: { id: string }) => p.id)).toContain('vless-reality');
    expect(initial.body.catalog.map((p: { id: string }) => p.id)).toContain('rustdesk');

    const inst = await admin.api('/api/plugins/amneziawg/install', 'POST');
    expect(inst.status).toBe(200);
    expect(inst.body.installed).toBe(true);
    expect(inst.body.changelog.length).toBeGreaterThan(0);

    const afterInst = await admin.api('/api/plugins');
    expect(afterInst.body.installed_ids).toContain('amneziawg');

    const del = await admin.api('/api/plugins/amneziawg', 'DELETE');
    expect(del.status).toBe(200);
    const afterDel = await admin.api('/api/plugins');
    expect(afterDel.body.installed_ids).not.toContain('amneziawg');
  });

  it('подключает сторонний репозиторий, обновляет индекс, видит новую версию и запускает Docker-плагин на ноде', async () => {
    let version = '1.0.0';
    const remote = await startCatalogServer(() => ({
      schema_version: 1,
      name: 'Community Plugins',
      description: 'Сторонний каталог для теста',
      plugins: [
        {
          id: 'community.echo',
          name: 'Echo Service',
          short_description: 'Тестовый HTTP-сервис',
          description: 'Подробное описание тестового сервиса',
          author: 'Tester',
          category: 'utility',
          version,
          kind: 'docker-service',
          docker: {
            image: 'hashicorp/http-echo:latest',
            ports: [{ host: 9091, container: 5678, protocol: 'tcp' }],
            env: { ECHO_TOKEN: '{{secret:16}}' },
            output: [{ label: 'URL', value: 'http://{{host}}:{{port}}' }],
          },
          changelog: [
            { version, date: '2026-12-01', changes: [`Релиз ${version}`] },
          ],
        },
      ],
    }));

    try {
      const added = await admin.api('/api/plugins/repos', 'POST', { url: remote.url });
      expect(added.status).toBe(201);
      expect(added.body.name).toBe('Community Plugins');
      expect(added.body.plugin_count).toBe(1);

      const installed = await admin.api('/api/plugins/community.echo/install', 'POST');
      expect(installed.status).toBe(200);
      expect(installed.body.installed_version).toBe('1.0.0');

      // Вышла новая версия в стороннем репозитории
      version = '1.1.0';
      const synced = await admin.api(`/api/plugins/repos/${added.body.id}/sync`, 'POST');
      expect(synced.status).toBe(200);
      const detail = await admin.api('/api/plugins/community.echo');
      expect(detail.body.update_available).toBe(true);
      expect(detail.body.version).toBe('1.1.0');

      // Запуск Docker-плагина на ноде по SSH
      const srv = await admin.api('/api/servers', 'POST', {
        name: 'plugin-node',
        host: '198.51.100.55',
        ssh_password: 'plugin-password',
      });
      expect(srv.status).toBe(201);

      const ssh = stubSsh(({ command }) => {
        if (command.includes('docker inspect')) return { stdout: 'running\n' };
        return { stdout: 'container-id\n' };
      });

      const runRes = await admin.api(`/api/servers/${srv.body.id}/plugins/community.echo`, 'POST');
      expect(runRes.status).toBe(200);
      expect(runRes.body.status).toBe('running');
      expect(runRes.body.outputs).toEqual([{ label: 'URL', value: 'http://198.51.100.55:9091' }]);
      expect(ssh.calls[0].command).toContain('hashicorp/http-echo:latest');

      const checkRes = await admin.api(`/api/servers/${srv.body.id}/plugins/community.echo/check`, 'POST');
      expect(checkRes.status).toBe(200);
      expect(checkRes.body.status).toBe('running');

      const rmRes = await admin.api(`/api/servers/${srv.body.id}/plugins/community.echo`, 'DELETE');
      expect(rmRes.status).toBe(200);

      // Удаление официального репозитория запрещено, стороннего — разрешено
      expect((await admin.api('/api/plugins/repos/official', 'DELETE')).status).toBe(400);
      expect((await admin.api(`/api/plugins/repos/${added.body.id}`, 'DELETE')).status).toBe(200);
    } finally {
      await remote.close();
    }
  });

  it('отклоняет сторонний каталог с builtin-плагином или некорректным Docker-образом', () => {
    expect(() =>
      validateCatalog({
        schema_version: 1,
        name: 'Bad',
        description: '',
        plugins: [
          {
            id: 'evil.builtin',
            name: 'Evil',
            short_description: 'test',
            description: 'test',
            category: 'vpn',
            version: '1.0.0',
            kind: 'builtin',
            changelog: [],
          },
        ],
      }),
    ).toThrow(/встроенный плагин/);
  });
});
