import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, getMeta } from './db.js';
import { COOKIE, userFromToken } from './auth.js';
import { registerRoutes } from './routes.js';
import { HttpError } from './util.js';
import { BRAND } from '../public/js/brand.js';
import { TRIAL_ENDED_MESSAGE, isTrialEnded, trialEndedFixed } from './trial.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.json': 'application/json',
};

export const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
};

function createRouter() {
  const routes = [];
  const add = (method) => (pattern, opts, handler) => {
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
    routes.push({ method, re, keys, opts, handler });
  };
  return {
    get: add('GET'), post: add('POST'), patch: add('PATCH'),
    match(method, pathname) {
      let pathMatched = false;
      for (const r of routes) {
        const m = r.re.exec(pathname);
        if (!m) continue;
        pathMatched = true;
        if (r.method !== method) continue;
        let params;
        try {
          params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        } catch {
          throw new HttpError(400, 'Ruta inválida', 'bad_path');
        }
        return { route: r, params };
      }
      return pathMatched ? { methodNotAllowed: true } : null;
    },
  };
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

function readBody(req, limit = 64 * 1024) {
  // En Vercel el cuerpo puede venir ya leído por la plataforma.
  if (req.readableEnded || req.complete) {
    const b = req.body;
    if (b == null) return Promise.resolve('');
    return Promise.resolve(typeof b === 'string' ? b : Buffer.isBuffer(b) ? b.toString('utf8') : JSON.stringify(b));
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new HttpError(413, 'Solicitud demasiado grande', 'too_large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS });
  res.end(text);
}

function serveStatic(req, res, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { sendText(res, 400, 'Ruta inválida'); return; }
  if (rel.includes('\0')) { sendText(res, 400, 'Ruta inválida'); return; }
  if (rel === '/' || !path.extname(rel)) rel = '/index.html'; // rutas de la SPA
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { sendText(res, 403, 'Prohibido'); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('No encontrado'); return; }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream',
      // Siempre revalidar: así una actualización llega sin limpiar caché.
      'Cache-Control': 'no-cache',
      ...SECURITY_HEADERS,
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/**
 * Crea la aplicación.
 * @param {{
 *   db: object | {url?: string, dataDir?: string, memory?: boolean},
 *   demo?: boolean, log?: (msg: string) => void, trustProxy?: boolean,
 *   serverless?: boolean, setupCode?: string, onReady?: (app) => Promise<void>,
 * }} opts
 * - trustProxy: detrás de un proxy (Vercel u otro) se usan sus encabezados para IP y HTTPS.
 * - serverless: sin consola visible; el código de primer acceso sale de `setupCode` (SETUP_CODE).
 */
export function createApp({ db: dbOpts, demo = false, log = console.log, trustProxy = false, serverless = false, setupCode, onReady }) {
  const ctx = {
    db: null, demo, log, serverless,
    setupCode: setupCode ? String(setupCode).replace(/\s+/g, '') : null,
    setupCodeFixed: !!setupCode,
    setupFailures: 0,
    /** Genera (o regenera) el código de configuración inicial y lo muestra en la consola. */
    newSetupCode() {
      ctx.setupCode = String(crypto.randomInt(10_000_000, 100_000_000));
      ctx.setupFailures = 0;
      return ctx.setupCode;
    },
  };
  const router = createRouter();
  registerRoutes(router, ctx); // las rutas leen ctx.db cuando ya está abierta

  const app = { ctx, server: null, db: null, ready: null, handle };

  // Apertura de la base y migraciones. Si falla (p. ej. sin conexión), se reintenta en la próxima solicitud.
  const init = async () => {
    const db = typeof dbOpts?.q === 'function' ? dbOpts : await openDb(dbOpts);
    ctx.db = db;
    app.db = db;
    if (!ctx.setupCodeFixed && !serverless && (await db.q('SELECT COUNT(*) AS n FROM users').get()).n === 0) ctx.newSetupCode();
    await onReady?.(app);
    return app;
  };
  app.ready = init();
  app.ready.catch(() => {});
  const ensureReady = () => app.ready.catch((e) => {
    log(`[error] No se pudo abrir la base: ${e?.message || e}`);
    app.ready = init();
    return app.ready;
  });

  /** Manifiesto de la app instalable, con el nombre del local y los colores de marca. */
  async function sendManifest(req, res, fixedName = null) {
    const name = fixedName ?? await getMeta(ctx.db, 'business_name', BRAND.name);
    const body = JSON.stringify({
      name: `${name} · ${BRAND.appName}`,
      short_name: name.slice(0, 12),
      start_url: '/',
      display: 'standalone',
      orientation: 'portrait',
      background_color: BRAND.colors.cream,
      theme_color: BRAND.colors.cream,
      lang: 'es-AR',
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
    });
    res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    try {
      await route(req, res);
    } catch (e) {
      // Red de seguridad: ningún error de una solicitud puede tirar el proceso.
      log(`[error] ${req.method} ${req.url}: ${e?.stack || e}`);
      try {
        if (!res.headersSent) sendJson(res, 503, { code: 'unavailable', message: 'El servidor no pudo conectarse con la base de datos. Probá de nuevo en unos segundos.' });
        else res.destroy();
      } catch { /* conexión ya cerrada */ }
    }
  }

  async function route(req, res) {
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { sendText(res, 400, 'Ruta inválida'); return; }
    let { pathname } = url;
    // Vercel: las reglas de reescritura mandan todo a una sola función con ?__path=...
    const viaRewrite = url.searchParams.get('__path');
    if (viaRewrite !== null) {
      pathname = viaRewrite === 'manifest' ? '/manifest.webmanifest' : `/api/${viaRewrite.replace(/^\/+/, '')}`;
      url.searchParams.delete('__path');
    }
    // Prueba gratuita finalizada por código o variable: se responde sin tocar la base (puede no estar disponible).
    const blocked = !demo && trialEndedFixed();
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') { sendText(res, 405, 'Método no permitido'); return; }
      if (pathname === '/manifest.webmanifest') {
        if (!blocked) await ensureReady();
        await sendManifest(req, res, blocked ? BRAND.name : null);
        return;
      }
      serveStatic(req, res, pathname);
      return;
    }
    try {
      if (blocked) {
        if (pathname === '/api/bootstrap') {
          sendJson(res, 200, { trialEnded: true, message: TRIAL_ENDED_MESSAGE, needsSetup: false, demo, user: null, settings: { businessName: BRAND.name } });
          return;
        }
        throw new HttpError(403, TRIAL_ENDED_MESSAGE, 'trial_ended');
      }
      const found = router.match(req.method, pathname);
      if (!found) throw new HttpError(404, 'Ruta inexistente', 'not_found');
      if (found.methodNotAllowed) throw new HttpError(405, 'Método no permitido', 'method');
      const { route: r, params } = found;

      let body = {};
      if (req.method !== 'GET') {
        // Defensa CSRF: solo aceptamos JSON con un encabezado propio de la app.
        if (req.headers['x-requested-with'] !== 'pool-app' || !String(req.headers['content-type'] || '').startsWith('application/json')) {
          throw new HttpError(403, 'Solicitud no permitida', 'csrf');
        }
        const raw = await readBody(req);
        if (raw) {
          try { body = JSON.parse(raw); } catch { throw new HttpError(400, 'JSON inválido', 'bad_json'); }
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'JSON inválido', 'bad_json');
        }
      }

      await ensureReady();
      // Prueba gratuita finalizada: no se puede ingresar ni operar (los datos quedan guardados).
      if (!demo && pathname !== '/api/bootstrap' && await isTrialEnded(ctx.db)) {
        throw new HttpError(403, TRIAL_ENDED_MESSAGE, 'trial_ended');
      }
      const token = parseCookies(req.headers.cookie)[COOKIE];
      const user = await userFromToken(ctx.db, token);
      if (r.opts.auth !== 'none' && !user) throw new HttpError(401, 'Tu sesión terminó. Volvé a ingresar.', 'unauthenticated');
      if (r.opts.auth === 'admin' && user.role !== 'admin') {
        throw new HttpError(403, 'Esta acción es solo para la administradora', 'forbidden');
      }
      const forwardedProto = trustProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() : undefined;
      // Detrás de un proxy de confianza: Vercel informa la IP del cliente en x-real-ip; otros proxies,
      // en el último valor de x-forwarded-for (el que agregó el proxy, que el cliente no controla).
      const proxiedIp = trustProxy
        ? (req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',').pop().trim())
        : '';
      const result = await r.handler({
        req, res, params, body, user, token,
        query: url.searchParams,
        ip: proxiedIp || req.socket?.remoteAddress || '',
        secure: forwardedProto === 'https' || !!req.socket?.encrypted,
      });
      sendJson(res, 200, result ?? { ok: true });
    } catch (e) {
      if (e instanceof HttpError) {
        sendJson(res, e.status, { code: e.code, message: e.message, ...(e.extra ?? {}) });
      } else {
        log(`[error] ${req.method} ${pathname}: ${e?.stack || e}`);
        sendJson(res, 500, { code: 'internal', message: 'Error interno del servidor.' });
      }
    }
  }

  /** Servidor HTTP propio (uso local y pruebas). */
  app.listen = (...args) => {
    app.server = http.createServer((req, res) => { handle(req, res); });
    return app.server.listen(...args);
  };
  /** Cierra el servidor (si hay) y la base. */
  app.close = async () => {
    if (app.server) await new Promise((r) => app.server.close(() => r()));
    await app.ready.then((a) => a.db?.close()).catch(() => {});
  };
  return app;
}
