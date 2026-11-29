// Servidor local: `npm start` (datos reales) o `npm run demo` (datos de prueba).
// - Con DATABASE_URL (por ejemplo en .env.local): usa esa base Postgres (Supabase), la misma que la versión publicada.
// - Sin DATABASE_URL: usa una base Postgres embebida en data/pgdata (funciona sin internet).
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { seedDemo } from './seed-demo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEMO = process.env.DEMO === '1' || process.argv.includes('--demo');
const PORT = Number(process.env.PORT || (DEMO ? 3001 : 3000));
const HOST = process.env.HOST || '0.0.0.0';
// Los datos de demostración viven en una base aparte: nunca se mezclan con los reales.
const dbOpts = DEMO
  ? { dataDir: path.join(ROOT, 'data', 'demo-pg') }
  : process.env.DATABASE_URL
    ? { url: process.env.DATABASE_URL }
    : { dataDir: process.env.DATA_DIR || path.join(ROOT, 'data', 'pgdata') };

const app = createApp({
  db: dbOpts,
  demo: DEMO,
  trustProxy: process.env.TRUST_PROXY === '1',
  setupCode: process.env.SETUP_CODE,
  onReady: async (a) => {
    if (DEMO && await seedDemo(a.db)) a.ctx.setupCode = null;
  },
});

try {
  await app.ready;
} catch (e) {
  console.error(`\n  No se pudo abrir la base de datos: ${e.message}\n`);
  process.exit(1);
}

app.listen(PORT, HOST, () => {
  console.log(`\n  Pool · cuentas del local ${DEMO ? '— MODO DEMO (datos de prueba)' : ''}`);
  console.log(`  Base de datos: ${app.db.describe}`);
  console.log(`  Local:      http://localhost:${PORT}`);
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const a of addrs ?? []) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  En la red:  http://${a.address}:${PORT}`);
    }
  }
  if (app.ctx.setupCode && !app.ctx.setupCodeFixed) {
    console.log(`\n  Primer acceso: abrí la app y usá este código de configuración: ${app.ctx.setupCode}`);
  }
  if (DEMO) console.log('\n  Usuarios demo: rocio / demo1234 (administradora) · empleado / demo1234 (empleado)');
  console.log('');
});

function shutdown() {
  app.close().finally(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
