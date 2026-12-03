import { HttpError } from '../utils/http.js';
import { generateVlessParams, isValidDnsDomain, type VlessParams } from '../utils/vless-params.js';
import { PluginRuntime, type ProtocolProvider } from './plugin-runtime.service.js';

export const VLESS_PLUGIN_REQUIRED_MESSAGE = 'Установите плагин «VLESS Reality» в каталоге плагинов';

/** Protocol Provider vless обязателен для операций, которые ядро делегирует внешнему плагину VLESS Reality */
export function requireVlessProtocolProvider(): ProtocolProvider {
  const provider = PluginRuntime.getProtocolProvider('vless');
  if (!provider) throw new HttpError(409, VLESS_PLUGIN_REQUIRED_MESSAGE);
  return provider;
}

/** Установочный shell-скрипт Xray поставляется внешним плагином, а не ядром панели */
export function vlessDeployScript(): string {
  const script = requireVlessProtocolProvider().getDeployScript();
  if (typeof script !== 'string' || !script.trim()) {
    throw new HttpError(502, 'Плагин «VLESS Reality» вернул пустой скрипт установки');
  }
  return script;
}

function defaultRealityTargetsFromProvider(): string[] {
  const provider = PluginRuntime.getProtocolProvider('vless');
  if (!provider?.getDefaultRealityTargets) return [];
  let raw: unknown[];
  try {
    raw = provider.getDefaultRealityTargets();
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const domain = item.trim().toLowerCase();
    if (!isValidDnsDomain(domain) || seen.has(domain)) continue;
    seen.add(domain);
    result.push(domain);
    if (result.length >= 32) break;
  }
  return result;
}

/**
 * Генерация параметров новой/переустанавливаемой ноды. Список сайтов маскировки берётся у внешнего
 * protocol provider; встроенный короткий список остаётся только запасным для старых строк и работы без плагина.
 */
export function generateVlessParamsWithProvider(): VlessParams {
  const targets = defaultRealityTargetsFromProvider();
  return generateVlessParams(targets.length > 0 ? targets : undefined);
}

/** Делегирует подбор/проверку сайтов маскировки Reality внешнему плагину */
export async function pickVlessRealityTargets(serverId: number, domain?: string): Promise<unknown> {
  const provider = requireVlessProtocolProvider();
  if (typeof provider.pickRealityTargets !== 'function') {
    throw new HttpError(409, VLESS_PLUGIN_REQUIRED_MESSAGE);
  }
  return provider.pickRealityTargets({ serverId, domain });
}
