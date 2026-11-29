// Productos y precios. Todos ven la lista; solo la administradora agrega o modifica.
import * as api from '../api.js';
import { html, openSheet, toast, moneyField, $ } from '../ui.js';
import { icons, productIcon } from '../icons.js';
import { money, moneyInput, parseMoney, CATEGORIES, CATEGORY_LABEL, CATEGORY_ONE } from '../format.js';
import { appbar, pageHead, store, isAdmin } from '../store.js';

export function mount(root) {
  let products = null;
  const admin = isAdmin();

  root.innerHTML = html`${appbar({ title: 'Productos y precios' })}
    <main class="view ${admin ? '' : 'plain'}">
      ${pageHead({ title: 'Productos', sub: admin ? 'Cambiar un precio no modifica lo que ya está cargado en las cuentas.' :'Precios vigentes. Los cambia la administradora.' })}
      <div id="content"><div class="loading"><div class="spinner"></div>Cargando productos…</div></div></main>
    ${admin ? html`<div class="dock"><div class="dock-inner"><button class="btn btn-primary btn-lg btn-block" id="newp">${icons.plus} Nuevo producto</button></div></div>` : ''}`.s;
  const content = $('#content', root);

  async function load() {
    try {
      products = (await api.get(`/products${admin ? '?all=1' : ''}`)).products;
      render();
    } catch (e) {
      content.innerHTML = html`<div class="empty">${icons.alert}<p class="big">No se pudieron cargar los productos</p><p>${e.message}</p>
        <button class="btn" data-reload>${icons.refresh} Reintentar</button></div>`.s;
    }
  }

  function render() {
    if (!products.length) {
      content.innerHTML = html`<div class="empty">${icons.box}<p class="big">Todavía no hay productos</p>
        <p>${admin ? 'Tocá Nuevo producto y cargá nombre, categoría y precio.' : 'Pedile a la administradora que los cargue.'}</p></div>`.s;
      return;
    }
    const groups = CATEGORIES.map((c) => [c, products.filter((p) => p.category === c)]).filter(([, list]) => list.length);
    content.innerHTML = html`
      ${groups.map(([c, list]) => html`<div class="section-head"><h2>${CATEGORY_LABEL[c]}</h2><span class="aside">${list.length}</span></div>
        <div class="card"><div class="rows">${list.map((p) => {
          const inner = html`<span class="li-ico">${productIcon(p)}</span>
            <div class="grow"><div class="title">${p.favorite ? html`<span class="star" aria-label="Favorito">★</span> ` : ''}${p.name}</div>
              ${!p.active ? html`<div class="sub">Pausado · no aparece al cargar</div>` : p.isDefaultFicha ? html`<div class="sub">Botón “+ Ficha”</div>` : ''}</div>
            <div class="amount">${money(p.priceCents)}</div>`;
          return admin
            ? html`<button class="row row-btn ${p.active ? '' : 'voided-soft'}" data-p="${p.id}" aria-label="Editar ${p.name}, ${money(p.priceCents)}">${inner}</button>`
            : html`<div class="row">${inner}</div>`;
        })}</div></div>`)}`.s;
  }

  function edit(p) {
    const isNew = !p;
    let cur = p ?? { name: '', category: 'bebida', priceCents: 0, active: true, favorite: false, isDefaultFicha: false };
    let category = cur.category;
    const requestId = api.newRequestId(); // alta: un reintento no crea otro producto
    let zeroConfirmed = false;
    const s = openSheet({ title: isNew ? 'Nuevo producto' : 'Editar producto', sub: isNew ? '' : cur.name });
    s.setBody(html`<form id="pf" autocomplete="off" novalidate>
      <div class="form-error" hidden></div>
      <label class="field"><span>Nombre del producto</span>
        <input class="input" name="name" maxlength="40" value="${cur.name}" placeholder="Ej.: Cerveza 1 L" autocapitalize="sentences" enterkeyhint="next" required ${isNew ? 'autofocus' : ''}></label>
      <div class="label" style="margin-bottom:6px">Categoría</div>
      <div class="seg seg-2x2" id="cats" role="group" aria-label="Categoría" style="margin-bottom:16px">
        ${CATEGORIES.map((c) => html`<button type="button" data-c="${c}" aria-pressed="${c === category}">${CATEGORY_ONE[c]}</button>`)}
      </div>
      <label class="field"><span>Precio</span>
        <div class="input-wrap"><span class="prefix">$</span><input class="input input-money" name="price" inputmode="decimal" value="${isNew ? '' : moneyInput(cur.priceCents)}" placeholder="0" enterkeyhint="done"></div></label>
      ${!isNew ? html`<p class="hint" style="margin:-8px 0 14px">Precio actual: ${money(cur.priceCents)}. Lo ya cargado en cuentas no cambia.</p>` : ''}
      <label class="switch-row"><span>★ Favorito<small>Aparece primero al cargar.</small></span><input type="checkbox" name="favorite" ${cur.favorite ? 'checked' : ''}></label>
      ${!isNew ? html`<label class="switch-row"><span>Disponible<small>Si lo apagás, deja de aparecer al cargar (no se borra).</small></span><input type="checkbox" name="active" ${cur.active ? 'checked' : ''}></label>` : ''}
      <label class="switch-row" id="deff" ${category === 'ficha' ? '' : 'hidden'}><span>Usar en el botón “+ Ficha”</span><input type="checkbox" name="isDefaultFicha" ${cur.isDefaultFicha ? 'checked' : ''}></label>
      <button type="submit" hidden></button></form>`);
    s.setFoot(html`<button class="btn btn-primary btn-lg btn-block" data-ok>${isNew ? 'Guardar producto' : 'Guardar cambios'}</button>`);
    const form = $('#pf', s.body);
    const errEl = $('.form-error', s.body);
    moneyField(form.price);
    form.name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); form.price.focus(); } });
    $('#cats', s.body).addEventListener('click', (e) => {
      const c = e.target.closest('[data-c]')?.dataset.c;
      if (!c) return;
      category = c;
      s.body.querySelectorAll('[data-c]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === c)));
      $('#deff', s.body).hidden = c !== 'ficha';
    });
    const showErr = (msg) => { errEl.textContent = msg; errEl.hidden = false; s.body.scrollTo({ top: 0, behavior: 'smooth' }); };
    const submit = async () => {
      const name = form.name.value.trim();
      const priceCents = form.price.value.trim() ? parseMoney(form.price.value) : null;
      if (!name) { showErr('Escribí el nombre del producto.'); form.name.focus(); return; }
      if (priceCents === null) { showErr('Escribí el precio (por ejemplo 2.500).'); form.price.focus(); return; }
      const active = isNew ? true : form.active.checked;
      if (priceCents === 0 && active && !zeroConfirmed) {
        zeroConfirmed = true;
        showErr('El precio es $0: se va a cargar gratis. Si es correcto, tocá el botón de nuevo para confirmar.');
        return;
      }
      const body = {
        name, category, priceCents, active,
        favorite: form.favorite.checked,
        isDefaultFicha: category === 'ficha' && form.isDefaultFicha.checked,
      };
      const btn = $('[data-ok]', s.foot);
      if (btn.hasAttribute('aria-busy')) return;
      btn.setAttribute('aria-busy', 'true');
      errEl.hidden = true;
      try {
        const r = isNew
          ? await api.post('/products', { ...body, requestId })
          : await api.patch(`/products/${cur.id}`, { ...body, version: cur.version });
        await s.close();
        const priceChanged = !isNew && r.product.priceCents !== cur.priceCents;
        toast(isNew ? `${r.product.name} agregado · ${money(r.product.priceCents)}`
          : priceChanged ? `Precio actualizado: ${money(cur.priceCents)} → ${money(r.product.priceCents)}` : 'Producto guardado');
        store.products = null; // el catálogo vuelve a pedir precios vigentes
        load();
      } catch (e) {
        if (e.code === 'version_conflict' && e.data?.product) {
          // Otro dispositivo cambió el producto: mostrar lo actual para no pisarlo.
          cur = e.data.product;
          category = cur.category;
          form.name.value = cur.name;
          form.price.value = moneyInput(cur.priceCents);
          form.favorite.checked = cur.favorite;
          if (form.active) form.active.checked = cur.active;
          form.isDefaultFicha.checked = cur.isDefaultFicha;
          s.body.querySelectorAll('[data-c]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === category)));
          $('#deff', s.body).hidden = category !== 'ficha';
          showErr(`${e.message} Si querés, volvé a hacer tu cambio y guardá.`);
        } else if (e.retryable) {
          showErr(isNew
            ? `No se confirmó. ${e.message} Tocá "Guardar producto" de nuevo: no se duplica.`
            : `No se confirmó. ${e.message} Si al reintentar aparece un aviso de cambio, revisá los datos.`);
        } else if (e.code === 'idempotency_mismatch') {
          showErr('Puede que el producto ya se haya guardado. Cerrá este panel y revisá la lista.');
        } else {
          showErr(e.message);
        }
      } finally { btn.removeAttribute('aria-busy'); }
    };
    form.addEventListener('input', () => { if (parseMoney(form.price.value || '0') !== 0) zeroConfirmed = false; });
    form.addEventListener('submit', (e) => { e.preventDefault(); submit(); });
    $('[data-ok]', s.foot).addEventListener('click', submit);
  }

  content.addEventListener('click', (e) => {
    if (e.target.closest('[data-reload]')) { load(); return; }
    const id = e.target.closest('[data-p]')?.dataset.p;
    if (id && admin) edit(products.find((p) => p.id === Number(id)));
  });
  $('#newp', root)?.addEventListener('click', () => edit(null));
  load();
}
