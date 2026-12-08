import express, { type RequestHandler } from 'express';

// Express 5 оставляет req.body undefined, если тело не разобрано.
export const jsonBody: RequestHandler[] = [
  // rawBody нужен для проверки HMAC-подписи запросов переноса: подписываются точные байты тела
  express.json({
    limit: '1mb',
    verify: (req, _res, buf) => {
      (req as unknown as { rawBody?: Buffer }).rawBody = buf;
    },
  }),
  (req, _res, next) => {
    req.body ??= {};
    next();
  },
];
