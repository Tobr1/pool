// Función de Vercel: atiende /api/* y /manifest.webmanifest (ver vercel.json).
// Las pantallas (public/) las sirve Vercel como archivos estáticos.
// Variables de entorno: DATABASE_URL (obligatoria) y SETUP_CODE (solo para el primer acceso con la base vacía).
import { createApp } from '../server/app.js';

process.env.PG_POOL_MAX ??= '2';

const app = process.env.DATABASE_URL
  ? createApp({
    db: { url: process.env.DATABASE_URL },
    trustProxy: true,
    serverless: true,
    setupCode: process.env.SETUP_CODE,
  })
  : null;

export default async function handler(req, res) {
  if (!app) {
    res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ code: 'not_configured', message: 'Falta configurar DATABASE_URL en Vercel.' }));
    return;
  }
  await app.handle(req, res);
}
