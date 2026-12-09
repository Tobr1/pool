// Activa o revierte el fin de la prueba gratuita (afecta a Vercel y al servidor local: usan la misma base).
// Uso: npm run trial -- end      → nadie puede ingresar; la app muestra "Finalizó la prueba gratuita"
//      npm run trial -- resume   → vuelve a funcionar normalmente
//      npm run trial -- status   → muestra el estado
// Los datos no se tocan en ningún caso.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, setMeta, audit, tx } from '../server/db.js';
import { isTrialEnded } from '../server/trial.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cmd = process.argv[2];
if (!['end', 'resume', 'status'].includes(cmd)) {
  console.error('Uso: npm run trial -- end | resume | status');
  process.exit(1);
}
const db = await openDb(process.env.DATABASE_URL ? { url: process.env.DATABASE_URL } : { dataDir: process.env.DATA_DIR || path.join(ROOT, 'data', 'pgdata') });
try {
  if (cmd !== 'status') {
    await tx(db, async () => {
      await setMeta(db, 'trial_ended', cmd === 'end' ? '1' : '0');
      if (cmd === 'end') await db.q('DELETE FROM sessions').run(); // cierra las sesiones abiertas
      await audit(db, null, cmd === 'end' ? 'trial.end' : 'trial.resume', 'settings', null,
        cmd === 'end' ? 'Finalizó la prueba gratuita: acceso pausado' : 'Se reactivó el acceso');
    });
  }
  const ended = await isTrialEnded(db);
  console.log(`${db.describe}: ${ended ? 'prueba FINALIZADA (acceso pausado)' : 'acceso ACTIVO'}`);
} finally {
  await db.close();
}
