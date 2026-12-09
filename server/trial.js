// Fin de la prueba gratuita: con el ajuste activado nadie puede ingresar ni operar.
// Los datos quedan guardados; se activa o revierte con scripts/trial.js (o TRIAL_ENDED=1).
import { getMeta } from './db.js';

export const TRIAL_ENDED_MESSAGE = 'Finalizó la prueba gratuita.';

export async function isTrialEnded(db) {
  if (process.env.TRIAL_ENDED === '1') return true;
  return (await getMeta(db, 'trial_ended', '')) === '1';
}
