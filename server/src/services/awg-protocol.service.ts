import { HttpError } from '../utils/http.js';
import { PluginRuntime, type ProtocolProvider } from './plugin-runtime.service.js';

export const AWG_PLUGIN_REQUIRED_MESSAGE = 'Установите плагин «AmneziaWG» в каталоге плагинов';

/** Protocol Provider awg обязателен для установки AmneziaWG: скрипт поставляет внешний плагин, а не ядро */
export function requireAwgProtocolProvider(): ProtocolProvider {
  const provider = PluginRuntime.getProtocolProvider('awg');
  if (!provider) throw new HttpError(409, AWG_PLUGIN_REQUIRED_MESSAGE);
  return provider;
}

/** Установочный shell-скрипт AmneziaWG поставляется внешним плагином, а не ядром панели */
export function awgDeployScript(): string {
  const script = requireAwgProtocolProvider().getDeployScript();
  if (typeof script !== 'string' || !script.trim()) {
    throw new HttpError(502, 'Плагин «AmneziaWG» вернул пустой скрипт установки');
  }
  return script;
}
