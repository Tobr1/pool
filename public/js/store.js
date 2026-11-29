// Estado compartido mínimo (la fuente de verdad es siempre el servidor).
import * as api from './api.js';
import { html } from './html.js';
import { icons, brandMark } from './icons.js';
import { BRAND } from './brand.js';

export const store = {
  user: null,
  demo: false,
  settings: { businessName: BRAND.name },
  ficha: null,
  products: null,
};

export const isAdmin = () => store.user?.role === 'admin';

/** Nombre del local que se muestra (el guardado por la administradora o el de brand.js). */
export const brandName = () => store.settings?.businessName || BRAND.name;

export async function loadProducts() {
  const r = await api.get('/products');
  store.products = r.products;
  store.ficha = r.products.find((p) => p.category === 'ficha' && p.isDefaultFicha) ?? r.products.find((p) => p.category === 'ficha') ?? null;
  return r.products;
}

/** Vuelve a la pantalla anterior de la app; si no hay, reemplaza la actual por `fallback`. */
export function goBack(fallback = '#/') {
  if ((history.state?.idx ?? 1) > 1) history.back();
  else location.replace(fallback);
}

/** Marca del local: bola 8 y nombre entre filetes dorados. */
export function brandLockup(cls = '') {
  return html`<div class="brand ${cls}"><span class="brand-rule" aria-hidden="true"></span>${brandMark}<span class="brand-name">${brandName()}</span><span class="brand-rule" aria-hidden="true"></span></div>`;
}

/**
 * Barra superior compacta con la marca al centro.
 * `back`: hash al que vuelve; `right`: acción propia (reemplaza al menú); `title`: nombre de la
 * pantalla para lectores de pantalla (el título visible va en pageHead).
 */
export function appbar({ title = '', back = null, right = '', menu = true }) {
  return html`<header class="appbar">
    ${back ? html`<button class="icon-btn" data-back="${back}" aria-label="Volver">${icons.back}</button>` : html`<span class="slot" aria-hidden="true"></span>`}
    ${brandLockup()}
    ${right || (menu ? html`<button class="icon-btn" data-global="menu" aria-label="Menú">${icons.menu}</button>` : html`<span class="slot" aria-hidden="true"></span>`)}
    ${title ? html`<span class="sr-only">${title}</span>` : ''}
  </header>`;
}

/** Encabezado de pantalla: saludo o contexto, título en serif y bajada. */
export function pageHead({ kicker = '', title, sub = '', right = '', id = '' }) {
  return html`<div class="page-head">
    <div class="grow">
      ${kicker ? html`<p class="kicker">${kicker}</p>` : ''}
      <h1>${title}</h1>
      ${sub || id ? html`<p class="sub" ${id ? html`id="${id}"` : ''}>${sub}</p>` : ''}
    </div>${right}
  </div>`;
}

/** Ejecuta fn cada `ms` mientras la pestaña esté visible. Devuelve la función para detener. */
export function poll(fn, ms) {
  let stopped = false;
  let running = false;
  const tick = async () => {
    if (stopped || running || document.visibilityState !== 'visible') return;
    running = true;
    try { await fn(); } catch { /* el aviso de conexión ya lo muestra */ } finally { running = false; }
  };
  const id = setInterval(tick, ms);
  const onVis = () => { if (document.visibilityState === 'visible') tick(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { stopped = true; clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
}
