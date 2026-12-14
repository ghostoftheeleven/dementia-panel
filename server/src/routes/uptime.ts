import { incidents, timeline } from '../services/incident.service.js';
import { Router } from 'express';
import { UptimeService } from '../services/uptime.service.js';
import { asyncHandler, parseId } from '../utils/http.js';

export const uptimeRouter = Router();

uptimeRouter.get('/', (_req, res) => {
  res.json({
    monitors: UptimeService.list(),
    settings: UptimeService.getSettings(),
  });
});

uptimeRouter.put('/settings', (req, res) => {
  const settings = UptimeService.saveSettings({
    status_page_enabled: req.body?.status_page_enabled,
    status_page_title: req.body?.status_page_title,
  });
  res.json(settings);
});

uptimeRouter.post('/', (req, res) => {
  const created = UptimeService.create(req.body ?? {});
  res.status(201).json(created);
});

uptimeRouter.put('/:id', (req, res) => {
  const id = parseId(req.params.id);
  const updated = UptimeService.update(id, req.body ?? {});
  res.json(updated);
});

uptimeRouter.delete('/:id', (req, res) => {
  const id = parseId(req.params.id);
  UptimeService.remove(id);
  res.json({ success: true });
});

uptimeRouter.post('/:id/check', asyncHandler(async (req, res) => {
  const id = parseId(req.params.id);
  const result = await UptimeService.checkOne(id, true);
  res.json(result);
}));

uptimeRouter.get('/:id/checks', (req, res) => {
  const id = parseId(req.params.id);
  const limit = Number(req.query.limit) || 100;
  res.json(UptimeService.getChecks(id, limit));
});

uptimeRouter.put('/:id/maintenance', (req, res) => {
  res.json(UptimeService.maintenance(parseId(req.params.id), req.body ?? {}));
});

uptimeRouter.delete('/:id/maintenance', (req, res) => {
  res.json(UptimeService.maintenance(parseId(req.params.id), null));
});

uptimeRouter.get('/incidents', (req, res) => {
  res.json(incidents(Number(req.query.offset ?? 0), req.query.open === '1'));
});

uptimeRouter.get('/incidents/:id', (req, res) => {
  res.json(timeline(parseId(req.params.id)));
});
