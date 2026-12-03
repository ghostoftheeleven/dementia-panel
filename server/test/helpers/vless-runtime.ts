import { OFFICIAL_CATALOG_URL, type PluginCatalogDocument } from '../../src/plugins/official-catalog.js';
import { PluginRuntime } from '../../src/services/plugin-runtime.service.js';

/**
 * Загружает настоящий серверный бандл vless-reality из официального репозитория для Docker-e2e.
 * Unit-тесты используют registerTestProtocolProvider, а здесь намеренно проверяется production-путь:
 * внешний проверенный плагин регистрирует protocol provider, которым пользуется ядро.
 */
export async function installOfficialVlessRuntime(): Promise<void> {
  const url = process.env.DEMENTIA_OFFICIAL_PLUGINS_URL?.trim() || OFFICIAL_CATALOG_URL;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`Не удалось загрузить официальный каталог плагинов: HTTP ${response.status}`);
  const catalog = await response.json() as PluginCatalogDocument;
  const plugin = catalog.plugins.find((item) => item.id === 'vless-reality');
  if (!plugin?.runtime?.server_url || !plugin.runtime.server_sha256) {
    throw new Error('В официальном каталоге нет runtime-бандла vless-reality');
  }
  await PluginRuntime.installBundles(plugin.id, plugin.version, plugin.runtime);
  if (!PluginRuntime.hasProtocolProvider('vless')) {
    throw new Error('Плагин vless-reality не зарегистрировал protocol provider vless');
  }
}

export async function removeOfficialVlessRuntime(): Promise<void> {
  await PluginRuntime.removeBundles('vless-reality').catch(() => {});
}
