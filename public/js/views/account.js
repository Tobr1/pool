// Pantalla 2: detalle de una cuenta.
import * as api from '../api.js';
import { html, openSheet, toast, confirmSheet, runOp, $ } from '../ui.js';
import { icons, productIcon } from '../icons.js';
import { money, time, when, plural, METHOD_LABEL, dateShort } from '../format.js';
import { appbar, poll, isAdmin, goBack } from '../store.js';
import { balanceInfo, addFicha, openVoidSheet } from './shared.js';
import { openCatalog } from './catalog.js';
import { openPayment } from './payment.js';

const tabByAccount = new Map();

export function mount(root, { params, navigate }) {
  const id = Number(params[0]);
  let d = null;
  let tab = tabByAccount.get(id) ?? 'resumen';
  let loadError = null;

  root.innerHTML = html`<div id="bar">${appbar({ title: 'Cuenta', back: '#/' })}</div>
    <main class="view no-nav" id="content"><div class="empty"><div class="spinner" style="margin:auto"></div></div></main>
    <div id="dock"></div>`.s;

  const content = $('#content', root);

  function set(detail) {
    if (!detail || detail.account.id !== id) return;
    if (d && detail.account.version < d.account.version) return; // respuesta vieja
    // Sin cambios: no redibujar (evita perder un toque a mitad de la pulsación).
    if (d && detail.account.version === d.account.version && detail.account.status === d.account.status) return;
    d = detail;
    render();
  }

  async function load() {
    try {
      set(await api.get(`/accounts/${id}`));
      loadError = null;
    } catch (e) {
      loadError = e;
      if (!d) render();
    }
  }

  function render() {
    if (!d) {
        content.innerHTML = loadError ? html`<div class="empty">${icons.alert}<p class="big">${loadError.status === 404 ? 'La cuenta no existe' : 'No se pudo cargar la cuenta'}</p>
        <p>${loadError.message ?? ''}</p><button class="btn" data-a="reload">${icons.refresh} Reintentar</button></div>`.s
        : html`<div class="loading"><div class="spinner"></div>Cargando cuenta…</div>`.s;
      return;
    }
    const { account: a, totals: t } = d;
    const open = a.status === 'open';
    const b = balanceInfo(t.balanceCents, t.consumedCents);

    $('#bar', root).innerHTML = appbar({
      title: `Cuenta de ${a.name}`,
      back: open ? '#/' : '#/historial',
      right: html`<button class="icon-btn" data-a="more" aria-label="Acciones de la cuenta">${icons.kebab}</button>`,
    }).s;

    const tableCtl = open
      ? html`<button class="badge-table ${a.table ? '' : 'no-table'}" data-a="edit-table" aria-label="${a.table ? `Mesa ${a.table}. Cambiar mesa` : 'Asignar mesa'}">${a.table ? `Mesa ${a.table}` : html`${icons.plus} Mesa`}</button>`
      : (a.table ? html`<span class="badge-table">Mesa ${a.table}</span>` : '');

    content.innerHTML = html`
      <div class="acc-hero">
        <div class="grow"><h1>${a.name}</h1>
          <p class="sub">${open ? `Abierta · ${when(a.openedAt)} · ${a.openedByName}` : `Cerrada · ${dateShort(a.closedAt)} ${time(a.closedAt)}`} · ${plural(t.fichas, 'ficha', 'fichas')}</p></div>
        ${tableCtl}
      </div>
      ${!open ? html`<div class="closed-banner">${icons.lock}<div>Cuenta cerrada por ${a.closedByName}. Solo consulta${isAdmin() ? ': podés reabrirla desde ⋮ si hay que corregir algo' : ''}.</div></div>` : ''}
      <section class="balance-panel ${b.cls}" aria-label="Totales de la cuenta">
        <div class="bp-label">${b.label}</div>
        <div class="bp-amount" aria-live="polite">${b.amount}</div>
        <div class="bp-split">
          <div><span>Consumido</span><strong>${money(t.consumedCents)}</strong></div>
          <div><span>Pagado</span><strong>${money(t.paidCents)}</strong></div>
        </div>
      </section>
      ${open ? html`<div class="action-pair">
          <button class="btn btn-primary btn-xl" data-a="ficha"><span class="ico-ring">${icons.ball8}</span>+ Ficha</button>
          <button class="btn btn-primary btn-xl" data-a="drink"><span class="ico-ring">${icons.beer}</span>+ Bebida</button>
        </div>` : ''}
      ${open && t.balanceCents === 0 && t.consumedCents > 0 ? html`<div class="banner ok" style="margin-top:12px">
          ${icons.check}<div class="grow">Cuenta saldada. Puede seguir abierta para nuevos consumos.</div></div>` : ''}
      ${t.balanceCents < 0 ? html`<div class="form-error" style="margin-top:12px">${icons.alert} Se cobró ${money(-t.balanceCents)} de más (por una anulación posterior al pago). La administradora debe corregir el pago para poder cerrar.</div>` : ''}
      <div class="tabs" role="tablist" aria-label="Detalle de la cuenta">
        ${tabBtn('resumen', 'Consumos')}${tabBtn('movimientos', 'Movimientos')}${tabBtn('pagos', `Pagos${d.payments.length ? ` (${d.payments.filter((p) => !p.voided).length})` : ''}`)}
      </div>
      <section class="tab-panel" role="tabpanel">${tab === 'resumen' ? summaryPanel() : tab === 'movimientos' ? itemsPanel() : paymentsPanel()}</section>
      ${!open ? html`<p style="margin-top:14px"><a class="btn btn-block" href="#/cuenta/${a.id}/resumen">${icons.receipt} Resumen para el cliente</a></p>` : ''}`.s;

    let dockBtn;
    if (!open) dockBtn = html`<a class="btn btn-primary btn-lg btn-block" href="#/cuenta/${a.id}/resumen">${icons.share} Compartir resumen</a>`;
    else if (t.balanceCents > 0) dockBtn = html`<button class="btn btn-primary btn-lg btn-block" data-a="pay">Cobrar <span class="amt">${money(t.balanceCents)}</span></button>`;
    else if (t.balanceCents === 0 && t.consumedCents > 0) dockBtn = html`<button class="btn btn-lg btn-block" data-a="close">${icons.lock} Cerrar cuenta</button>`;
    else dockBtn = html`<button class="btn btn-primary btn-lg btn-block" data-a="pay" aria-disabled="true">Cobrar · sin saldo pendiente</button>`;
    $('#dock', root).innerHTML = html`<div class="dock"><div class="dock-inner">${dockBtn}</div></div>`.s;
  }

  const tabBtn = (key, label) => html`<button role="tab" aria-selected="${tab === key}" data-tab="${key}">${label}</button>`;

  function summaryPanel() {
    if (!d.summary.length) {
      return html`<div class="empty compact">${icons.receipt}<p class="big">Sin consumos todavía</p>
        <p>${d.account.status === 'open' ? 'Tocá + Ficha o + Bebida para empezar.' : ''}</p></div>`;
    }
    const open = d.account.status === 'open';
    return html`<div class="rows">${d.summary.map((g) => html`<div class="row line-item">
        <span class="li-ico">${productIcon(g)}</span>
        <div class="grow"><div class="title">${g.productName}</div><div class="sub">${g.quantity} × ${money(g.unitPriceCents)}</div></div>
        <div class="amount">${money(g.subtotalCents)}</div>
        ${open ? html`<button class="icon-btn" data-group="${g.key}" aria-label="Ver o anular cargas de ${g.productName}">${icons.kebab}</button>` : ''}</div>`)}
      </div><div class="total-line"><span>Total consumido</span><span class="num">${money(d.totals.consumedCents)}</span></div>
      ${open ? html`<p class="hint list-hint">Para corregir una carga, tocá ⋮ o entrá en Movimientos.</p>` : ''}`;
  }

  function itemsPanel() {
    if (!d.items.length) return html`<div class="empty compact">${icons.list}<p class="big">Sin movimientos</p></div>`;
    const open = d.account.status === 'open';
    return html`<div class="rows">${[...d.items].reverse().map((i) => html`
      <button class="row row-btn ${i.voided ? 'voided' : ''}" data-item="${i.id}" ${open && !i.voided ? '' : 'aria-disabled="true"'}>
        <span class="qty-badge">${i.quantity}×</span>
        <div class="grow"><div class="title">${i.productName}</div>
          <div class="sub">${when(i.createdAt)} · ${money(i.unitPriceCents)} c/u · ${i.createdByName}</div>
          ${i.voided ? html`<div class="sub void">Anulado ${when(i.voidedAt)} por ${i.voidedByName}: ${i.voidReason}</div>` : ''}
        </div>
        <div class="amount">${money(i.subtotalCents)}</div>
      </button>`)}</div>
      ${open ? html`<p class="hint list-hint">Tocá un movimiento para anularlo.</p>` : ''}`;
  }

  function paymentsPanel() {
    if (!d.payments.length) return html`<div class="empty compact">${icons.pay}<p class="big">Sin pagos</p><p>Todavía no se registraron pagos.</p></div>`;
    const groups = new Map();
    d.payments.forEach((p) => groups.set(p.groupKey, (groups.get(p.groupKey) ?? 0) + 1));
    const canFix = isAdmin() && d.account.status === 'open';
    return html`<div class="rows">${[...d.payments].reverse().map((p) => html`
      <button class="row row-btn ${p.voided ? 'voided' : ''}" data-payment="${p.id}" ${canFix && !p.voided ? '' : 'aria-disabled="true"'}>
        <span class="li-ico">${p.method === 'efectivo' ? icons.bills : icons.transfer}</span>
        <div class="grow"><div class="title">${METHOD_LABEL[p.method]}</div>
          <div class="sub">${when(p.createdAt)} · ${p.createdByName}${groups.get(p.groupKey) > 1 ? ' · cobro mixto' : ''}</div>
          ${p.voided ? html`<div class="sub void">Anulado ${when(p.voidedAt)} por ${p.voidedByName}: ${p.voidReason}</div>` : ''}
        </div>
        <div class="amount">${money(p.amountCents)}</div>
      </button>`)}</div>
      <div class="total-line"><span>Total pagado</span><span class="num">${money(d.totals.paidCents)}</span></div>
      ${canFix ? html`<p class="hint list-hint">Para corregir un pago, tocalo y anulalo con un motivo; después registrá el cobro correcto.</p>`
        : (isAdmin() ? '' : html`<p class="hint list-hint">Las correcciones de pagos las hace la administradora.</p>`)}`;
  }

  /** Cargas que forman una línea del resumen (mismo producto y precio), para anular una. */
  function openGroup(key) {
    const g = d.summary.find((x) => x.key === key);
    if (!g || d.account.status !== 'open') return;
    const list = d.items.filter((i) => !i.voided && `${i.productId ?? i.productName}|${i.unitPriceCents}` === key).reverse();
    if (list.length === 1) { openItem(list[0].id); return; }
    const s = openSheet({ title: g.productName, sub: `${g.quantity} × ${money(g.unitPriceCents)} · elegí la carga a anular` });
    s.setBody(html`<div class="card"><div class="rows">${list.map((i) => html`
      <button class="row row-btn" data-pick="${i.id}">
        <span class="qty-badge">${i.quantity}×</span>
        <div class="grow"><div class="title">${when(i.createdAt)}</div><div class="sub">Cargó ${i.createdByName}</div></div>
        <div class="amount">${money(i.subtotalCents)}</div>
      </button>`)}</div></div>`);
    s.body.addEventListener('click', async (e) => {
      const id2 = Number(e.target.closest('[data-pick]')?.dataset.pick);
      if (!id2) return;
      await s.close();
      openItem(id2);
    });
  }

  // ---------- Acciones ----------

  function openItem(itemId) {
    const it = d.items.find((i) => i.id === itemId);
    if (!it || it.voided || d.account.status !== 'open') return;
    openVoidSheet({
      title: 'Anular consumo',
      description: html`<div class="card" style="padding:12px 14px"><strong>${it.quantity}× ${it.productName}</strong>
        <div class="muted small">${money(it.unitPriceCents)} c/u · ${money(it.subtotalCents)} · cargado ${when(it.createdAt)} por ${it.createdByName}</div></div>`,
      confirmLabel: 'Anular consumo',
      path: `/items/${it.id}/void`,
      accountId: id,
      onSaved: set,
    });
  }

  function openPaymentFix(paymentId) {
    const p = d.payments.find((x) => x.id === paymentId);
    if (!p || p.voided || !isAdmin() || d.account.status !== 'open') return;
    openVoidSheet({
      title: 'Corregir pago',
      description: html`<div class="card" style="padding:12px 14px"><strong>${money(p.amountCents)} · ${METHOD_LABEL[p.method]}</strong>
        <div class="muted small">Registrado ${when(p.createdAt)} por ${p.createdByName}</div></div>
        <p class="hint" style="margin-top:10px">El pago queda anulado (no se borra) y el saldo vuelve a quedar pendiente. Si correspondía otro importe o medio, registrá el cobro correcto después.</p>`,
      confirmLabel: 'Anular pago',
      path: `/payments/${p.id}/void`,
      accountId: id,
      reasons: ['Importe equivocado', 'Medio de pago equivocado', 'Cuenta equivocada', 'Devolución al cliente'],
      onSaved: set,
    });
  }

  function openEdit(focus = 'name') {
    const a = d.account;
    let version = a.version; // lo que el usuario está viendo; si otro dispositivo cambia la cuenta, el servidor avisa
    const s = openSheet({ title: 'Editar cuenta' });
    s.setBody(html`<form id="ed-form" autocomplete="off">
      <div class="form-error" hidden></div>
      <label class="field"><span>Nombre o referencia</span><input class="input" name="name" maxlength="40" value="${a.name}" required ${focus === 'name' ? 'autofocus' : ''}></label>
      <label class="field"><span>Mesa <span class="muted">(opcional; podés cambiarla sin perder consumos)</span></span>
        <input class="input" name="table" maxlength="20" value="${a.table}" placeholder="Sin mesa" enterkeyhint="done" ${focus === 'table' ? 'autofocus' : ''}></label>
      ${a.table ? html`<button type="button" class="btn btn-ghost" data-clear>Quitar mesa</button>` : ''}
      <button type="submit" hidden></button></form>`);
    s.setFoot(html`<button class="btn btn-primary btn-lg btn-block" data-save>Guardar</button>`);
    const form = $('#ed-form', s.body);
    const err = $('.form-error', s.body);
    $('[data-clear]', s.body)?.addEventListener('click', () => { form.table.value = ''; form.table.focus(); });
    const save = async () => {
      const btn = $('[data-save]', s.foot);
      btn.setAttribute('aria-busy', 'true');
      err.hidden = true;
      try {
        const r = await api.patch(`/accounts/${a.id}`, { name: form.name.value, table: form.table.value, version });
        set(r.detail);
        await s.close();
        toast('Cuenta actualizada');
      } catch (e) {
        if (e.data?.detail) {
          set(e.data.detail);
          version = e.data.detail.account.version;
          form.name.value = e.data.detail.account.name;
          form.table.value = e.data.detail.account.table;
        }
        err.textContent = e.message;
        err.hidden = false;
      } finally { btn.removeAttribute('aria-busy'); }
    };
    form.addEventListener('submit', (e) => { e.preventDefault(); save(); });
    $('[data-save]', s.foot).addEventListener('click', save);
  }

  function openMore() {
    const a = d.account;
    const open = a.status === 'open';
    const s = openSheet({ title: a.name, sub: 'Acciones de la cuenta' });
    s.setBody(html`<div class="menu-list">
      ${open ? html`<button data-m="edit">${icons.edit} Editar nombre o mesa</button>` : ''}
      <a href="#/cuenta/${a.id}/resumen">${icons.receipt} Resumen para el cliente</a>
      ${open ? html`<button data-m="moves">${icons.list} Ver movimientos y correcciones</button>` : ''}
      ${open ? html`<button data-m="close">${icons.lock} Cerrar cuenta</button>` : ''}
      ${!open && isAdmin() ? html`<button data-m="reopen">${icons.undo} Reabrir cuenta (administradora)</button>` : ''}
    </div>`);
    s.body.addEventListener('click', async (e) => {
      const m = e.target.closest('[data-m]')?.dataset.m;
      if (!m) return;
      await s.close();
      if (m === 'edit') openEdit();
      if (m === 'moves') { tab = 'movimientos'; tabByAccount.set(id, tab); render(); $('.tabs', root)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); }
      if (m === 'close') closeAccount();
      if (m === 'reopen') reopen();
    });
  }

  /** `confirmed`: ya se confirmó en otro lado (interruptor "Cerrar cuenta al cobrar"). */
  async function closeAccount({ confirmed = false } = {}) {
    const { totals: t, account: a } = d;
    if (t.balanceCents > 0) {
      toast(`No se puede cerrar: queda ${money(t.balanceCents)} pendiente. Cobrá primero.`, { type: 'error', action: 'Cobrar', onAction: pay, duration: 7000 });
      return;
    }
    if (t.balanceCents < 0) {
      toast('Hay un pago de más: la administradora debe corregirlo antes de cerrar.', { type: 'error', duration: 7000 });
      return;
    }
    const version = a.version;
    const ok = confirmed || await confirmSheet({
      title: `Cerrar la cuenta de ${a.name}`,
      message: html`<div class="pay-summary">
        <div class="line"><span>Total consumido</span><strong>${money(t.consumedCents)}</strong></div>
        <div class="line"><span>Pagado</span><strong>${money(t.paidCents)}</strong></div>
        <div class="line strong"><span>Saldo</span><span>${money(0)}</span></div></div>
        <p class="hint" style="margin-top:12px">La cuenta pasa al historial y ya no se le pueden cargar consumos.</p>`,
      confirmLabel: 'Cerrar cuenta',
    });
    if (!ok) return;
    const requestId = api.newRequestId();
    await runOp({
      failMsg: 'No se pudo cerrar la cuenta',
      exec: () => api.post(`/accounts/${a.id}/close`, { requestId, version }),
      onSuccess: () => {
        goBack('#/');
        toast(`Cuenta de ${a.name} cerrada`, { action: 'Ver resumen', onAction: () => navigate(`#/cuenta/${a.id}/resumen`), duration: 6000 });
      },
    }).then(() => load());
  }

  function reopen() {
    openVoidSheet({
      title: 'Reabrir cuenta',
      description: html`<p>La cuenta vuelve a “Cuentas abiertas” y se podrán corregir consumos o pagos. Queda registrado quién la reabrió y por qué.</p>`,
      confirmLabel: 'Reabrir',
      path: `/accounts/${d.account.id}/reopen`,
      accountId: id,
      alreadyCode: 'already_open',
      reasons: ['Corregir un pago', 'Corregir un consumo', 'Se cerró por error'],
      onSaved: set,
    });
  }

  function pay(presetCents) {
    if (d.totals.balanceCents <= 0) { toast('Esta cuenta no tiene saldo pendiente.'); return; }
    openPayment(d, {
      presetCents,
      onSaved: set,
      onCloseAccount: (opts) => closeAccount(opts),
    });
  }

  root.addEventListener('click', (e) => {
    const t = e.target.closest('[data-a], [data-tab], [data-item], [data-payment], [data-group]');
    if (!t || !d && t.dataset.a !== 'reload') return;
    if (t.dataset.tab) { tab = t.dataset.tab; tabByAccount.set(id, tab); render(); return; }
    if (t.dataset.group) { openGroup(t.dataset.group); return; }
    if (t.dataset.item) { openItem(Number(t.dataset.item)); return; }
    if (t.dataset.payment) { openPaymentFix(Number(t.dataset.payment)); return; }
    switch (t.dataset.a) {
      case 'reload': load(); break;
      case 'ficha':
        addFicha(d.account, {
          button: t,
          onSaved: set,
          // Ofrece cobrar la ficha al momento, sin frenar la carga.
          onCharge: (cents) => pay(cents),
        });
        break;
      case 'drink': openCatalog(d.account, { onSaved: set, onReview: () => load() }); break;
      case 'pay': pay(); break;
      case 'close': closeAccount(); break;
      case 'edit-table': openEdit('table'); break;
      case 'more': openMore(); break;
      default:
    }
  });

  const onChanged = () => load();
  window.addEventListener('account-changed', onChanged);
  load();
  const stop = poll(load, 8000);
  return () => { stop(); window.removeEventListener('account-changed', onChanged); };
}
