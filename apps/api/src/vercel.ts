import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildApp } from './app.js';
import { createBackend, loadConfig } from './config.js';

// Función serverless de Vercel: sirve /api/* en el mismo dominio que la web.
let ready: ReturnType<typeof buildApp> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  try {
    const config = loadConfig();
    ready ??= buildApp({ store: createBackend(config), config });
    const { app } = await ready;
    await app.ready();
    app.server.emit('request', req, res);
  } catch (e) {
    ready = undefined;
    const origin = req.headers.origin;
    if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Content-Type', 'application/json');
    res.writeHead(503);
    res.end(JSON.stringify({ code: 'SERVICE_UNAVAILABLE', message: 'El servidor no pudo arrancar. Intente de nuevo en unos segundos.' }));
  }
}
