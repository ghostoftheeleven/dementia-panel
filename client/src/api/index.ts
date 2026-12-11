import { adminApi } from './admin';
import { bridgesApi } from './bridges';
import { pluginsApi } from './plugins';
import { serversApi } from './servers';
import { subscribersApi } from './subscribers';
import { uptimeApi } from './uptime';

export { clearToken, getToken, setToken } from './client';

export const api = {
  ...serversApi,
  ...subscribersApi,
  ...bridgesApi,
  ...adminApi,
  ...pluginsApi,
  ...uptimeApi,
};
