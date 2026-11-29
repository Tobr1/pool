// Panel "Agregar bebida": favoritas primero, búsqueda, cantidades y subtotal.
import * as api from '../api.js';
import { html, openSheet, toast, $ } from '../ui.js';
import { icons, productIcon } from '../icons.js';
import { money, norm, CATEGORY_LABEL, CATEGORIES } from '../format.js';
import { store, loadProducts } from '../store.js';
import { undoItems } from './shared.js';

export function openCatalog(account, { onSaved, onReview }) {
  const s = openSheet({ title: 'Agregar bebida', sub: account.table ? `${account.name} · Mesa ${account.table}` : account.name, page: true });
  const qty = new Map(); // productId -> cantidad
  let products = store.products;
  let filter = null;
  let query = '';
  let requestId = api.newRequestId();
  let loadErr = null;
  // Tras un envío sin confirmar, la selección queda fija: solo se puede reintentar lo mismo
  // (no se duplica) o salir a revisar la cuenta. Cambiarla podría cargar todo dos veces.
  let locked = false;

  s.setBody(html`
    <div class="search" role="search">${icons.search}
      <input class="input" id="cq" type="search" placeholder="Buscar bebida" autocomplete="off" enterkeyhint="search" aria-label="Buscar producto"></div>
    <div class="cat-chips" id="chips" role="group" aria-label="Categorías"></div>
    <div id="plist" class="prods"></div>`);
  s.setFoot(html`<div class="form-error" id="cerr" hidden></div>
    <div class="sel-summary empty-sel" id="csum" aria-live="polite"><span class="units">Sin productos elegidos</span><span class="tot">${money(0)}</span></div>
    <button class="btn btn-primary btn-lg btn-block" id="cadd" disabled>Elegí productos</button>
    <button class="btn btn-block" id="creview" hidden>Salir y revisar la cuenta</button>`);

  const plist = $('#plist', s.body);
  const chips = $('#chips', s.body);
  const addBtn = $('#cadd', s.foot);
  const errEl = $('#cerr', s.foot);
  const sumEl = $('#csum', s.foot);

  const hasFav = () => products?.some((p) => p.favorite && p.category !== 'ficha');

  function visible() {
    if (!products) return [];
    let list;
    if (query) list = products.filter((p) => norm(p.name).includes(query));
    else if (filter === 'fav') list = products.filter((p) => p.favorite && p.category !== 'ficha');
    else if (filter === 'all') list = products;
    else list = products.filter((p) => p.category === filter);
    // Favoritos primero en cualquier vista (orden estable).
    return [...list].sort((a, b) => Number(b.favorite) - Number(a.favorite));
  }

  function renderChips() {
    const opts = [];
    if (hasFav()) opts.push(['fav', 'Favoritas']);
    for (const c of CATEGORIES) if (products?.some((p) => p.category === c)) opts.push([c, CATEGORY_LABEL[c]]);
    opts.push(['all', 'Todo']);
    if (!filter || !opts.some(([k]) => k === filter)) filter = opts[0][0];
    chips.innerHTML = opts.map(([k, l]) => html`<button type="button" data-cat="${k}" aria-pressed="${!query && filter === k}">${l}</button>`).join('');
  }

  function renderList() {
    if (!products) {
      plist.innerHTML = loadErr
        ? html`<div class="empty">${icons.alert}<p class="big">No se pudo cargar el catálogo</p><p>${loadErr}</p>
            <button class="btn" data-reload>${icons.refresh} Reintentar</button></div>`.s
        : '<div class="loading"><div class="spinner"></div>Cargando productos…</div>';
      return;
    }
    const list = visible();
    if (!list.length) {
      plist.innerHTML = html`<div class="empty compact">${icons.search}<p class="big">Sin productos</p><p>${query ? 'No hay productos con ese nombre.' : 'No hay productos en esta categoría.'}</p></div>`.s;
      return;
    }
    plist.innerHTML = list.map((p) => {
      const q = qty.get(p.id) ?? 0;
      return html`<div class="prod ${q ? 'selected' : ''}">
        <span class="prod-ico">${productIcon(p)}</span>
        <button type="button" class="prod-main" data-inc="${p.id}" aria-label="Sumar uno de ${p.name}, ${money(p.priceCents)}" ${locked ? 'disabled' : ''}>
          <div class="name">${p.favorite ? html`<span class="star" aria-label="Favorito">★</span> ` : ''}${p.name}</div>
          <div class="price">${money(p.priceCents)}${q ? html` · <strong>${money(p.priceCents * q)}</strong>` : ''}</div>
        </button>
        <div class="stepper">
          <button type="button" data-dec="${p.id}" aria-label="Quitar uno de ${p.name}" ${q && !locked ? '' : 'disabled'}>−</button>
          <span class="q" aria-live="polite" aria-label="Cantidad de ${p.name}">${q}</span>
          <button type="button" class="plus" data-inc="${p.id}" aria-label="Sumar uno de ${p.name}" ${locked ? 'disabled' : ''}>+</button>
        </div></div>`.s;
    }).join('');
  }

  function renderFoot() {
    if (locked) return;
    let units = 0; let total = 0;
    for (const [id, q] of qty) {
      const p = products?.find((x) => x.id === id);
      if (p) { units += q; total += p.priceCents * q; }
    }
    addBtn.disabled = units === 0;
    sumEl.classList.toggle('empty-sel', units === 0);
    sumEl.innerHTML = html`<span class="units">${units ? `${units} ${units === 1 ? 'producto' : 'productos'}` : 'Sin productos elegidos'}</span><span class="tot">${money(total)}</span>`.s;
    addBtn.innerHTML = units ? html`Agregar <span class="amt">${money(total)}</span>`.s : 'Elegí productos';
  }

  function change(id, delta) {
    if (locked) return;
    const q = Math.max(0, Math.min(99, (qty.get(id) ?? 0) + delta));
    if (q) qty.set(id, q); else qty.delete(id);
    requestId = api.newRequestId(); // la selección cambió: es otra operación
    errEl.hidden = true;
    renderList(); renderFoot();
  }

  s.body.addEventListener('click', (e) => {
    const inc = e.target.closest('[data-inc]');
    const dec = e.target.closest('[data-dec]');
    const cat = e.target.closest('[data-cat]');
    if (inc) change(Number(inc.dataset.inc), +1);
    else if (dec) change(Number(dec.dataset.dec), -1);
    else if (cat) {
      filter = cat.dataset.cat;
      query = ''; $('#cq', s.body).value = '';
      renderChips(); renderList();
    } else if (e.target.closest('[data-reload]')) refresh();
  });
  $('#cq', s.body).addEventListener('input', (e) => { query = norm(e.target.value); renderChips(); renderList(); });

  let sending = false;
  addBtn.addEventListener('click', async () => {
    const lines = [...qty].map(([productId, quantity]) => ({ productId, quantity }));
    if (!lines.length || sending) return;
    sending = true;
    addBtn.setAttribute('aria-busy', 'true');
    errEl.hidden = true;
    try {
      const r = await api.post(`/accounts/${account.id}/items`, { requestId, lines });
      const names = lines.map((l) => `${l.quantity} ${products.find((p) => p.id === l.productId)?.name ?? ''}`).join(', ');
      await s.close();
      onSaved?.(r.detail);
      toast(`Agregado: ${names}`, { action: 'Deshacer', duration: 8000, onAction: () => undoItems(r.itemIds, { onSaved }) });
    } catch (e) {
      if (e.retryable) {
        locked = true;
        errEl.textContent = `No se confirmó. ${e.message} Tocá "Reintentar" (carga exactamente lo mismo, no se duplica) o salí a revisar la cuenta.`;
        renderList();
        addBtn.innerHTML = html`${icons.refresh} Reintentar`.s;
        $('#creview', s.foot).hidden = false;
      } else {
        errEl.textContent = e.message;
        if (e.code === 'product_inactive') refresh();
      }
      errEl.hidden = false;
    } finally {
      sending = false;
      addBtn.removeAttribute('aria-busy');
    }
  });
  $('#creview', s.foot).addEventListener('click', async () => {
    await s.close();
    onReview?.();
  });

  async function refresh() {
    try {
      products = await loadProducts();
      loadErr = null;
      if (!locked) for (const id of [...qty.keys()]) if (!products.some((p) => p.id === id)) qty.delete(id);
    } catch (e) {
      loadErr = e.message;
    }
    if (!s.closed) { renderChips(); renderList(); renderFoot(); }
  }

  if (products) { renderChips(); renderList(); }
  else renderList();
  refresh(); // siempre trae precios vigentes
}
