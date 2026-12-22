// @vitest-environment-options {"url":"https://panel.example/"}
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { clearToken, setToken } from './client';
import { installStandard } from './agent-standard-install';

class TestSocket {
  static current?: TestSocket;
  readonly url: string;
  constructor(url: string) { this.url = url; TestSocket.current = this; }
  send = vi.fn();
  close = vi.fn();
  onopen?: () => void;
  onmessage?: (event: {data:string}) => void;
  onclose?: () => void;
  emit(message: object) { this.onmessage?.({data:JSON.stringify(message)}); }
}

const http = vi.fn<typeof fetch>();
beforeEach(() => {
  http.mockReset();
  TestSocket.current = undefined;
  vi.stubGlobal('WebSocket',TestSocket);
  vi.stubGlobal('fetch',http);
  setToken('admin-session');
});
afterEach(() => { clearToken(); vi.unstubAllGlobals(); });

for (const [id, protocol] of [['amneziawg','awg'],['vless-reality','vless']]) {
  it('передаёт задание '+id+' один раз после авторизации и ждёт результат', async () => {
    http.mockResolvedValueOnce(Response.json({protocol,status:'uninstalled',agent_managed:true}));
    const result = installStandard(id,5,{});
    await vi.waitFor(() => expect(TestSocket.current).toBeDefined());
    const ws = TestSocket.current!;
    expect(ws.url).toBe('wss://panel.example/ws');
    ws.onopen?.();
    expect(ws.send).toHaveBeenCalledWith(JSON.stringify({type:'auth',token:'admin-session'}));
    ws.emit({type:'auth_ok'});
    ws.emit({type:'auth_ok'});
    expect(ws.send).toHaveBeenCalledTimes(2);
    expect(ws.send).toHaveBeenLastCalledWith(JSON.stringify({type:'start_install',serverId:5}));
    ws.emit({type:'install_finished',result:{success:true}});
    await expect(result).resolves.toContain('установлен');
    expect(ws.close).toHaveBeenCalledOnce();
  });
}

it('не переустанавливает развёрнутую VPN-ноду и не берёт неподходящий протокол', async () => {
  for (const fields of [{protocol:'vless'}, {agent_managed:false}, {deployed_port:51820}]) {
    http.mockResolvedValueOnce(Response.json({protocol:'awg',status:'uninstalled',agent_managed:true,...fields}));
    await expect(installStandard('amneziawg',2,{})).rejects.toThrow();
    expect(TestSocket.current).toBeUndefined();
  }
});

it('не повторяет запуск после разрыва связи',async () => {
  http.mockResolvedValueOnce(Response.json({protocol:'awg',status:'uninstalled',agent_managed:true}));
  const result = installStandard('amneziawg',5,{});
  await vi.waitFor(() => expect(TestSocket.current).toBeDefined());
  const ws = TestSocket.current!;
  ws.emit({type:'auth_ok'});
  ws.onclose?.();
  await expect(result).rejects.toThrow('неизвестен');
  expect(ws.send).toHaveBeenCalledOnce();
});

for (const id of ['privatebin','librespeed']) {
  it('использует штатную установку '+id+' и передаёт только порт', async () => {
    http.mockResolvedValueOnce(Response.json([{plugin_id:id,status:'not_installed'}]))
      .mockResolvedValueOnce(Response.json({plugin_id:id,name:id,status:'running',published_port:9088}));
    await expect(installStandard(id,9,{port:'9088',other:'extra'})).resolves.toContain('9088');
    expect(http).toHaveBeenLastCalledWith('/api/servers/9/plugins/'+id,expect.objectContaining({
      method:'POST', body:JSON.stringify({inputs:{HOST_PORT:'9088'}}),
    }));
  });
}
it('сохраняет работающий контейнер без повторного запуска',async () => {
  http.mockResolvedValueOnce(Response.json([{plugin_id:'privatebin',status:'running'}]));
  await expect(installStandard('privatebin',9,{})).rejects.toThrow('уже установлен');
  expect(http).toHaveBeenCalledOnce();
});
