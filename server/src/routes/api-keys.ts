import { Router } from 'express';
import { requireAuth, type AuthenticatedRequest } from '../middleware/auth.middleware.js';
import { ApiKeyService, API_KEY_SCOPES } from '../services/api-key.service.js';
import { EventService } from '../services/event.service.js';
import { parseId } from '../utils/http.js';

export const apiKeysRouter = Router();
apiKeysRouter.use(requireAuth);

apiKeysRouter.get('/', (_req, res) => {
  res.json({ keys: ApiKeyService.list(), available_scopes: API_KEY_SCOPES });
});

apiKeysRouter.post('/', (req: AuthenticatedRequest, res) => {
  const body = req.body ?? {};
  const { key, record } = ApiKeyService.create({
    name: body.name,
    scopes: body.scopes,
    expires_at: body.expires_at,
    created_by: req.user?.id ?? null,
  });
  EventService.log('info', 'apikey.created', `Создан API-ключ «${record.name}» (${record.scopes.join(', ')})`);
  res.status(201).json({ key, record });
});

apiKeysRouter.delete('/:id', (req, res) => {
  const id = parseId(req.params.id);
  ApiKeyService.revoke(id);
  EventService.log('info', 'apikey.revoked', `Отозван API-ключ #${id}`);
  res.json({ success: true });
});
