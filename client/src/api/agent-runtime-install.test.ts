import { afterEach, expect, it, vi } from 'vitest';
import { installRuntime } from './agent-runtime-install';

afterEach(() => vi.unstubAllGlobals());

function mockApi(list: unknown, result: unknown, status = 200) {
  const mock = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(list))
    .mockResolvedValueOnce(Response.json(result, {status}));
  vi.stubGlobal('fetch', mock);
  return mock;
}

const available = { servers: [{id: 10, installed: true}, {id: 14, installed: false}] };

for (const id of ['rustdesk', 'adguard-home', 'stalwart-mail', 'midnight-protocol', 'caddy-manager']) {
  it('передаёт только параметры первичной установки '+id, async () => {
    const mock = mockApi(available, { status: 'running', created_password: 'secret' });
    const text = await installRuntime(id, 14, { mail_domain: ' example.org ', address: 'example.org', web_bind_local: 'false' });
    expect(text).toContain('Установка завершена');
    expect(text).not.toContain('secret');
    expect(mock.mock.calls[0][0]).toBe('/api/p/'+id+'/servers');
    expect(mock.mock.calls[1][0]).toBe('/api/p/'+id+'/servers/14');
    expect(mock.mock.calls[1][1]).toMatchObject({
      method: 'POST',
      body: JSON.stringify(id === 'stalwart-mail' ? {mail_domain: 'example.org'} : {}),
    });
  });
}

it('устанавливает коллектор Сирены с модулями по умолчанию', async () => {
  const mock = mockApi({nodes:[{server_id:14, installed:false}]},
    {ok:true, node:{server_id:14, installed:true, status:'running'}});
  await installRuntime('sirena',14,{});
  expect(mock.mock.calls[0][0]).toBe('/api/p/sirena/nodes');
  expect(mock.mock.calls[1][0]).toBe('/api/p/sirena/nodes/14/install');
  expect(mock.mock.calls[1][1]).toMatchObject({method:'POST',body:'{}'});
});

it('не перезаписывает существующую установку', async () => {
  const mock = mockApi(available, {});
  await expect(installRuntime('rustdesk',10,{})).resolves.toContain('Уже установлен');
  expect(mock).toHaveBeenCalledTimes(1);
});

it('отклоняет чужой маршрут, неизвестную ноду и пустой домен почты', async () => {
  const mock = mockApi(available, available);
  await expect(installRuntime('../x',14,{})).rejects.toThrow();
  await expect(installRuntime('rustdesk',0,{})).rejects.toThrow();
  await expect(installRuntime('adguard-home',47,{})).rejects.toThrow();
  await expect(installRuntime('stalwart-mail',14,{})).rejects.toThrow(/домен/);
  expect(mock).toHaveBeenCalledTimes(2);
  for (const [, init] of mock.mock.calls) expect(init?.method).not.toBe('POST');
});

it('сохраняет ошибку плагина и проверяет запуск службы', async () => {
  mockApi(available,{error:'Порт занят'},409);
  await expect(installRuntime('caddy-manager',14,{})).rejects.toThrow('Порт занят');
  mockApi({nodes:[{server_id:14, installed:false}]},{ok:true,node:{server_id:14,installed:true,status:'stopped'}});
  await expect(installRuntime('sirena',14,{})).rejects.toThrow(/Запуск службы/);
});
