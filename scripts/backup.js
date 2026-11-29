// Copia de seguridad: guarda todas las tablas en un archivo JSON (funciona con la app en marcha).
// Uso: npm run backup   → backups/pool-AAAA-MM-DD_HHMM.json
// Toma la base de DATABASE_URL (.env.local) o, si no hay, la base local de data/pgdata.
// Supabase además hace sus propias copias diarias.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../server/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TABLES = ['meta', 'users', 'products', 'shifts', 'accounts', 'items', 'payments', 'audit_log'];

const db = await openDb(process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : { dataDir: process.env.DATA_DIR || path.join(ROOT, 'data', 'pgdata') });
try {
  const out = { exportedAt: new Date().toISOString(), source: db.describe, tables: {} };
  for (const t of TABLES) out.tables[t] = await db.q(`SELECT * FROM ${t}${t === 'meta' ? '' : ' ORDER BY id'}`).all();
  const dir = path.join(ROOT, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'America/Argentina/Tucuman', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).format(new Date()).replace(' ', '_').replace(':', '');
  const dest = path.join(dir, `pool-${stamp}.json`);
  fs.writeFileSync(dest, JSON.stringify(out, null, 1));
  console.log(`Copia guardada en ${dest} (${Object.entries(out.tables).map(([t, r]) => `${t}: ${r.length}`).join(', ')})`);
} finally {
  await db.close();
}
