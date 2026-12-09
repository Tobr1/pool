// Fin de la prueba gratuita: con el interruptor activado nadie puede ingresar ni operar
// y la app solo muestra el aviso. Los datos no se tocan.
//
// Tres formas de activarlo (cualquiera alcanza):
//  1. TRIAL_ENDED_IN_CODE = true acá abajo (no depende de la base ni de Vercel). Para reactivar: false.
//  2. Variable de entorno TRIAL_ENDED=1 (TRIAL_ENDED=0 la desactiva y anula también el punto 1).
//  3. Ajuste en la base: npm run trial -- end   (revertir: npm run trial -- resume)
// El modo demo nunca se bloquea.
import { getMeta } from './db.js';

export const TRIAL_ENDED_IN_CODE = true;

export const TRIAL_ENDED_MESSAGE = 'Finalizó la prueba gratuita.';

/** Bloqueo que no necesita la base (código o variable de entorno). */
export function trialEndedFixed() {
  if (process.env.TRIAL_ENDED === '1') return true;
  if (process.env.TRIAL_ENDED === '0') return false;
  return TRIAL_ENDED_IN_CODE;
}

export async function isTrialEnded(db) {
  if (trialEndedFixed()) return true;
  return (await getMeta(db, 'trial_ended', '')) === '1';
}
