import { Router } from 'express';
import { PluginService } from '../services/plugin.service.js';
import { PluginRuntime } from '../services/plugin-runtime.service.js';
import { asyncHandler } from '../utils/http.js';
import type { AuthenticatedRequest } from '../middleware/auth.middleware.js';

export const pluginsRouter = Router();

pluginsRouter.get('/compatibility', (req, res) => {
  res.json(PluginService.checkRequirements(String(req.query.target ?? '')));
});

// Каталог плагинов, список репозиториев и активные ID (доступен и гостю — секретов нет;
// адреса сторонних репозиториев гостю скрываются: в них могут быть токены доступа)
pluginsRouter.get('/', (req: AuthenticatedRequest, res) => {
  const repos = PluginService.listRepos();
  res.json({
    catalog: PluginService.getCatalog(),
    repos: req.user?.role !== 'admin' ? repos.map((r) => ({ ...r, url: null })) : repos,
    installed_ids: PluginService.getInstalledIds(),
  });
});

pluginsRouter.get('/widgets', asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Виджеты плагинов доступны только администратору' });
  }
  res.json({ widgets: await PluginRuntime.getDashboardWidgets() });
}));

// Страничка одного плагина с полной историей версий
pluginsRouter.get('/:id', (req, res) => {
  res.json(PluginService.getPlugin(String(req.params.id)));
});

// Установить или обновить плагин из каталога
pluginsRouter.post('/:id/install', asyncHandler(async (req, res) => {
  res.json(await PluginService.installPlugin(String(req.params.id)));
}));

// Отключить/удалить плагин из панели
pluginsRouter.delete('/:id', asyncHandler(async (req, res) => {
  await PluginService.uninstallPlugin(String(req.params.id));
  res.json({ success: true });
}));

// Сторонние репозитории плагинов
pluginsRouter.post('/repos', asyncHandler(async (req, res) => {
  const repo = await PluginService.addRepo(req.body?.url);
  res.status(201).json(repo);
}));

pluginsRouter.post('/repos/:repoId/sync', asyncHandler(async (req, res) => {
  res.json(await PluginService.syncRepo(String(req.params.repoId)));
}));

pluginsRouter.delete('/repos/:repoId', (req, res) => {
  PluginService.deleteRepo(String(req.params.repoId));
  res.json({ success: true });
});
