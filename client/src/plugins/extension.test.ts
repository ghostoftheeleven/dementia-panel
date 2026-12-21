import { expect, it } from 'vitest';
import type { Server } from '../types';
import { bridgeProvider, configProvider, protocolUpdate, providerFor } from '../extensions/vpn/providers';
import { getPluginMenu, pluginSectionCount } from './menu';

const node = { status: 'online', host: 'node.test', awg_port: 443, remote_panel_id: null,
  awg_version: 1, latest_awg_version: 3 } as Server;

it('вкладки и данные карты выбирает провайдер установленного протокола', () => {
  const awg = { ...node, protocol: 'awg' as const };
  const reality = { ...node, protocol: 'vless' as const };
  expect(bridgeProvider(['vless-reality']).id).toBe('vless-reality');
  expect(getPluginMenu({ id: 'vless-reality', category: 'vpn', kind: 'runtime' })[0].label).toBe('Ноды VLESS');
  expect(providerFor(reality.protocol).describe(reality, '2')[0]).toBe('node.test:443/tcp');
  expect(providerFor(awg.protocol).describe(awg, '2')[0]).toBe('node.test:443/udp');
  expect(protocolUpdate(reality)).toBeNull();
  expect(protocolUpdate(awg)?.version).toBe('3.x');
  expect(pluginSectionCount('nodes', 'amneziawg', [awg, reality], 0, 0)).toBe(1);
});

it('выбирает формат выгрузки клиента по конфигурации', () => {
  expect(configProvider('vless://example').extension).toBe('txt');
  expect(configProvider('[Interface]').extension).toBe('conf');
});
