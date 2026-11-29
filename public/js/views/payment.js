// Pantalla de cobro: saldo completo o parcial, efectivo, transferencia o mixto.
import * as api from '../api.js';
import { html, openSheet, toast, moneyField, $ } from '../ui.js';
import { icons } from '../icons.js';
import { money, moneyInput, parseMoney } from '../format.js';

const METHOD_TEXT = { efectivo: 'Pago en efectivo', transferencia: 'Pago por transferencia' };

export function openPayment(detail, { presetCents, onSaved, onCloseAccount }) {
  let d = detail;
  let balance = d.totals.balanceCents;
  let mode = 'efectivo';
  let requestId = api.newRequestId();
  let lastSplit = 'cash'; // en mixto, el campo que tocó el usuario (el otro se completa solo)
  const initial = presetCents && presetCents > 0 && presetCents < balance ? presetCents : balance;
  const a = d.account;

  const s = openSheet({ title: 'Cobrar cuenta', sub: a.table ? `${a.name} · Mesa ${a.table}` : a.name, page: true });
  s.setBody(html`<form id="pay-form" autocomplete="off" novalidate>
    <div class="form-error" id="perr" hidden></div>
    <div class="form-warn" id="pwarn" hidden></div>
    <section class="balance-panel compact" style="margin-bottom:16px">
      <div class="bp-label">Saldo pendiente</div>
      <div class="bp-amount" id="p-bal">${money(balance)}</div>
      <p class="hint" id="p-ctx" style="margin-top:4px">Consumido ${money(d.totals.consumedCents)} · pagado ${money(d.totals.paidCents)}</p>
    </section>
    <label class="field" style="margin-bottom:4px"><span class="label-serif">Importe a cobrar</span>
      <div class="input-wrap"><span class="prefix hero">$</span>
      <input class="input input-money input-hero" id="p-amount" inputmode="decimal" enterkeyhint="done" value="${moneyInput(initial)}" aria-describedby="p-amount-hint"></div></label>
    <p class="hint" id="p-amount-hint">Podés registrar un pago parcial.</p>
    <div class="quick-amounts" id="quick"></div>
    <div class="label-serif" style="margin-bottom:8px">Medio de pago</div>
    <div class="methods" id="modes" role="group" aria-label="Medio de pago">
      <button type="button" data-mode="efectivo" aria-pressed="true">${icons.bills}<span>Efectivo</span></button>
      <button type="button" data-mode="transferencia" aria-pressed="false">${icons.transfer}<span>Transferencia</span></button>
      <button type="button" data-mode="mixto" aria-pressed="false">${icons.split}<span>Mixto</span></button>
    </div>
    <div id="split" hidden>
      <div class="split-fields">
        <label class="field"><span>Efectivo</span>
          <div class="input-wrap"><span class="prefix">$</span>
          <input class="input input-money" id="p-cash" inputmode="decimal" enterkeyhint="next" placeholder="0"></div></label>
        <label class="field"><span>Transferencia</span>
          <div class="input-wrap"><span class="prefix">$</span>
          <input class="input input-money" id="p-transfer" inputmode="decimal" enterkeyhint="done" placeholder="0"></div></label>
      </div>
      <p class="hint" style="margin:-2px 0 14px">Completá uno: el otro se calcula con lo que falta.</p>
    </div>
    <div class="pay-summary" id="p-sum" aria-live="polite"></div>
    <label class="switch-row" id="p-close-row" style="margin-top:10px"><span>Cerrar cuenta al cobrar<small id="p-close-hint"></small></span>
      <input type="checkbox" id="p-close"></label>
    <button type="submit" hidden></button>
  </form>`);
  s.setFoot(html`<p class="foot-note">Revisá el importe antes de confirmar.</p>
    <button class="btn btn-primary btn-lg btn-block" id="p-ok">Confirmar cobro</button>`);

  const amountEl = $('#p-amount', s.body);
  const cashEl = $('#p-cash', s.body);
  const transferEl = $('#p-transfer', s.body);
  const closeEl = $('#p-close', s.body);
  const errEl = $('#perr', s.body);
  const warnEl = $('#pwarn', s.body);
  const okBtn = $('#p-ok', s.foot);

  function parts() {
    const total = parseMoney(amountEl.value);
    if (total === null || total <= 0) return { error: 'Ingresá un importe válido.' };
    if (total > balance) return { error: `El importe supera el saldo pendiente (${money(balance)}).`, total };
    if (mode !== 'mixto') return { total, parts: [{ method: mode, amountCents: total }] };
    const cash = parseMoney(cashEl.value || '0');
    const transfer = parseMoney(transferEl.value || '0');
    if (cash === null || transfer === null) return { error: 'Revisá los importes de efectivo y transferencia.', total };
    if (cash <= 0 || transfer <= 0) return { error: 'En un pago mixto, efectivo y transferencia tienen que ser mayores a $0.', total };
    if (cash + transfer !== total) return { error: `Efectivo + transferencia (${money(cash + transfer)}) tiene que dar ${money(total)}.`, total };
    return { total, parts: [{ method: 'efectivo', amountCents: cash }, { method: 'transferencia', amountCents: transfer }] };
  }

  /** En mixto, completa el campo que no tocó el usuario con lo que falta. */
  function fillSplit() {
    if (mode !== 'mixto') return;
    const total = parseMoney(amountEl.value);
    if (total === null || total <= 0) return;
    const [src, dst] = lastSplit === 'cash' ? [cashEl, transferEl] : [transferEl, cashEl];
    if (!src.value.trim()) return;
    const v = parseMoney(src.value);
    if (v === null || v > total) return;
    dst.value = moneyInput(total - v);
  }

  function update({ fromInput = true } = {}) {
    if (fromInput) requestId = api.newRequestId(); // datos distintos: operación distinta
    fillSplit();
    const r = parts();
    const sum = $('#p-sum', s.body);
    $('#quick', s.body).innerHTML = html`
      <button type="button" data-q="${balance}">Saldo completo ${money(balance)}</button>
      ${presetCents && presetCents < balance ? html`<button type="button" data-q="${presetCents}">Solo la ficha ${money(presetCents)}</button>` : ''}`.s;
    const settles = !r.error && r.total === balance;
    closeEl.disabled = !settles;
    if (!settles) closeEl.checked = false;
    $('#p-close-row', s.body).classList.toggle('off', !settles);
    $('#p-close-hint', s.body).textContent = settles ? 'La cuenta queda pagada y pasa al historial.' : 'Disponible solo si el pago cubre todo el saldo.';
    if (r.error) {
      sum.innerHTML = html`<div class="line"><span class="err">${r.error}</span></div>`.s;
      okBtn.disabled = true;
      okBtn.textContent = 'Confirmar cobro';
      return;
    }
    const remaining = balance - r.total;
    sum.innerHTML = html`
      ${r.parts.map((p) => html`<div class="line"><span>${r.parts.length > 1 ? (p.method === 'efectivo' ? 'Efectivo' : 'Transferencia') : METHOD_TEXT[p.method]}</span><strong>${money(p.amountCents)}</strong></div>`)}
      <div class="line strong"><span>Saldo restante</span>
        <span class="${remaining > 0 ? 'due-text' : 'ok-text'}">${remaining > 0 ? `${money(remaining)} (pago parcial)` : `${money(0)} · saldada`}</span></div>`.s;
    okBtn.disabled = false;
    okBtn.innerHTML = html`Confirmar cobro <span class="amt">${money(r.total)}</span>`.s;
  }

  function setMode(m) {
    mode = m;
    s.body.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    $('#split', s.body).hidden = m !== 'mixto';
    update();
    if (m === 'mixto') cashEl.focus();
  }

  moneyField(amountEl, update);
  moneyField(cashEl, () => { lastSplit = 'cash'; update(); });
  moneyField(transferEl, () => { lastSplit = 'transfer'; update(); });
  closeEl.addEventListener('change', () => { /* no cambia el cobro: mismo requestId */ });
  s.body.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]')?.dataset.mode;
    if (m) setMode(m);
    const q = e.target.closest('[data-q]')?.dataset.q;
    if (q) { amountEl.value = moneyInput(Number(q)); update(); }
  });
  cashEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); transferEl.focus(); } });

  let sending = false;
  async function submit() {
    if (sending) return; // Enter/"Listo" del teclado mientras ya se está enviando
    const r = parts();
    if (r.error) { errEl.textContent = r.error; errEl.hidden = false; return; }
    errEl.hidden = true;
    sending = true;
    okBtn.setAttribute('aria-busy', 'true');
    const wantsClose = closeEl.checked;
    try {
      const res = await api.post(`/accounts/${d.account.id}/payments`, { requestId, parts: r.parts, expectedBalanceCents: balance });
      onSaved?.(res.detail);
      const left = res.detail.totals.balanceCents;
      if (left === 0 && wantsClose) {
        await s.close();
        toast(`Cobro de ${money(r.total)} registrado`);
        onCloseAccount?.({ confirmed: true });
      } else if (left === 0) {
        showSettled(res.detail, r);
      } else {
        await s.close();
        toast(`Cobro de ${money(r.total)} registrado · queda ${money(left)}`);
      }
    } catch (e) {
      if (e.code === 'balance_changed' && e.data?.detail) {
        d = e.data.detail;
        onSaved?.(d);
        balance = d.totals.balanceCents;
        $('#p-bal', s.body).textContent = money(balance);
        $('#p-ctx', s.body).textContent = `Consumido ${money(d.totals.consumedCents)} · pagado ${money(d.totals.paidCents)}`;
        warnEl.textContent = e.message;
        warnEl.hidden = false;
        if (balance > 0) amountEl.value = moneyInput(balance);
        update();
        s.body.scrollTo({ top: 0, behavior: 'smooth' });
      } else {
        errEl.textContent = e.retryable ? `No se confirmó el cobro. ${e.message} Tocá "Reintentar cobro" sin cambiar nada: no se duplica.` : e.message;
        errEl.hidden = false;
        if (e.retryable) okBtn.textContent = 'Reintentar cobro';
        s.body.scrollTo({ top: 0, behavior: 'smooth' });
      }
    } finally {
      sending = false;
      okBtn.removeAttribute('aria-busy');
    }
  }

  function showSettled(det, r) {
    s.setTitle('Cobro registrado', det.account.name);
    s.setBody(html`<div class="settled">
      <div class="seal">${icons.check}</div>
      <p class="big">Cobraste ${money(r.total)}</p>
      <p class="muted">${r.parts.map((p) => `${p.method === 'efectivo' ? 'Efectivo' : 'Transferencia'} ${money(p.amountCents)}`).join(' + ')}</p>
      <p style="margin-top:12px"><strong>La cuenta quedó saldada.</strong> ¿La cerrás o la dejás abierta para más consumos?</p></div>`);
    s.setFoot(html`<button class="btn btn-primary btn-lg btn-block" data-x="close">${icons.lock} Cerrar cuenta</button>
      <button class="btn btn-block" data-x="keep">Dejar abierta</button>`);
    s.foot.addEventListener('click', async (e) => {
      const x = e.target.closest('[data-x]')?.dataset.x;
      if (!x) return;
      await s.close();
      if (x === 'close') onCloseAccount?.();
    });
  }

  $('#pay-form', s.body).addEventListener('submit', (e) => { e.preventDefault(); submit(); });
  okBtn.addEventListener('click', submit);
  update({ fromInput: false });
}
