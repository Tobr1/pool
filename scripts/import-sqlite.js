// Copia los datos de la base vieja (SQLite, data/pool.sqlite) a la base Postgres actual.
// Uso:  npm run import-sqlite                 → usa DATABASE_URL de .env.local (Supabase) o la base local
//       SQLITE_FILE=otra.sqlite npm run import-sqlite
// Solo copia si la base de destino está vacía (sin usuarios ni productos). Conserva ids, fechas y precios.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TABLES = ['meta', 'users', 'products', 'shifts', 'accounts', 'items', 'payments', 'audit_log', 'sessions'];

/** Copia las tablas de `sqlitePath` a `db` (abierta con openDb). Devuelve cuántas filas copió por tabla. */
export async function importSqlite(sqlitePath, db) {
  const { DatabaseSync } = await import('node:sqlite');
  const src = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const existing = await db.q('SELECT (SELECT COUNT(*) FROM users) + (SELECT COUNT(*) FROM products) AS n').get();
    if (existing.n > 0) throw new Error('La base de destino ya tiene datos: no se copia nada para no mezclar.');
    const srcTables = new Set(src.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name));
    const counts = {};
    await db.tx(async () => {
      for (const table of TABLES) {
        if (!srcTables.has(table)) continue;
        const destCols = new Set((await db.q(`SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?`).all(table)).map((r) => r.column_name));
        const rows = src.prepare(`SELECT * FROM ${table}${table === 'meta' || table === 'sessions' ? '' : ' ORDER BY id'}`).all();
        for (const row of rows) {
          const cols = Object.keys(row).filter((c) => destCols.has(c));
          const sql = `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})${destCols.has('id') ? ' RETURNING id' : ''}`;
          await db.q(sql).run(...cols.map((c) => row[c]));
        }
        counts[table] = rows.length;
        // Las próximas altas siguen después del último id copiado.
        if (destCols.has('id') && rows.length) {
          await db.q(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), (SELECT MAX(id) FROM ${table}))`).get();
        }
      }
    });
    return counts;
  } finally {
    src.close();
  }
}

// Uso desde la línea de comandos
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const { openDb } = await import('../server/db.js');
  const sqlitePath = process.env.SQLITE_FILE || path.join(ROOT, 'data', 'pool.sqlite');
  if (!fs.existsSync(sqlitePath)) { console.error(`No existe ${sqlitePath}`); process.exit(1); }
  const db = await openDb(process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : { dataDir: path.join(ROOT, 'data', 'pgdata') });
  try {
    const counts = await importSqlite(sqlitePath, db);
    console.log(`Datos copiados a ${db.describe}:`, counts);
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  } finally {
    await db.close();
  }
}
