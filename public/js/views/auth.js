// Ingreso y configuración inicial.
import * as api from '../api.js';
import { html, $ } from '../ui.js';
import { store, brandLockup } from '../store.js';
import { BRAND } from '../brand.js';
import { parseMoney } from '../format.js';

const brandBlock = (tagline) => html`<div class="auth-brand">${brandLockup()}<p class="tagline">${tagline}</p></div>`;

/** Prueba gratuita finalizada: solo el aviso, sin formulario de ingreso. */
export function renderTrialEnded(app) {
  app.innerHTML = html`<main class="auth">
      ${brandBlock('Cuentas del local')}
      <section class="card auth-card trial-ended" role="alert">
        <h1>Finalizó la prueba gratuita</h1>
        <p class="lead">El acceso a la app está pausado. Los datos del local quedan guardados.</p>
        <p class="hint">Para seguir usándola, comunicate con nosotros.</p>
      </section>
    </main>`.s;
}

export function renderLogin(app, onDone) {
  app.innerHTML = html`${store.demo ? html`<div class="demo-ribbon">MODO DEMO · usuarios: rocio / demo1234 · empleado / demo1234</div>` : ''}
    <main class="auth">
      ${brandBlock('Cuentas del local')}
      <section class="card auth-card">
        <h1>Ingresar</h1>
        <p class="lead">Entrá con tu usuario para ver las cuentas.</p>
        <form id="login" novalidate>
          <div class="form-error" hidden></div>
          <label class="field"><span>Usuario</span><input class="input" name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" enterkeyhint="next" required></label>
          <label class="field"><span>Contraseña</span><input class="input" name="password" type="password" autocomplete="current-password" enterkeyhint="go" required></label>
          <button class="btn btn-primary btn-lg btn-block" type="submit">Ingresar</button>
        </form>
      </section>
    </main>`.s;
  const form = $('#login', app);
  const err = $('.form-error', form);
  form.username.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    if (btn.hasAttribute('aria-busy')) return;
    btn.setAttribute('aria-busy', 'true');
    err.hidden = true;
    try {
      const r = await api.post('/login', { username: form.username.value, password: form.password.value });
      onDone(r.user);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      form.password.select();
    } finally { btn.removeAttribute('aria-busy'); }
  });
}

export function renderSetup(app, onDone) {
  app.innerHTML = html`<main class="auth">
      ${brandBlock('Configuración inicial')}
      <section class="card auth-card">
        <h1>Primer acceso</h1>
        <p class="lead">Creá el usuario de la administradora. Después vas a poder sumar empleados y cargar los productos.</p>
        <form id="setup" novalidate autocomplete="off">
          <div class="form-error" hidden></div>
          <label class="field"><span>Código de configuración</span>
            <input class="input" name="setupCode" inputmode="numeric" maxlength="8" placeholder="8 dígitos, en la consola del servidor" required></label>
          <label class="field"><span>Nombre del local</span><input class="input" name="businessName" maxlength="40" value="${BRAND.name}" placeholder="Ej.: ${BRAND.name}"></label>
          <label class="field"><span>Precio de la ficha</span>
            <div class="input-wrap"><span class="prefix">$</span><input class="input input-money" name="fichaPrice" inputmode="decimal" placeholder="Ej.: 1.500" required></div></label>
          <label class="field"><span>Tu nombre</span><input class="input" name="displayName" maxlength="40" placeholder="Ej.: Rocío" required></label>
          <label class="field"><span>Usuario para ingresar</span><input class="input" name="username" maxlength="30" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="Ej.: rocio" required></label>
          <label class="field"><span>Contraseña</span><input class="input" name="password" type="password" autocomplete="new-password" minlength="6" placeholder="Mínimo 6 caracteres" required></label>
          <button class="btn btn-primary btn-lg btn-block" type="submit">Crear y entrar</button>
        </form>
      </section>
    </main>`.s;
  const form = $('#setup', app);
  const err = $('.form-error', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    if (btn.hasAttribute('aria-busy')) return;
    btn.setAttribute('aria-busy', 'true');
    err.hidden = true;
    try {
      const body = Object.fromEntries(new FormData(form));
      body.setupCode = String(body.setupCode ?? '').replace(/\s/g, '');
      if (!/^\d{8}$/.test(body.setupCode)) {
        form.setupCode.focus();
        throw new Error('Escribí el código de configuración: son 8 números y aparecen en la ventana del servidor.');
      }
      const fichaPriceCents = parseMoney(body.fichaPrice);
      delete body.fichaPrice;
      if (fichaPriceCents === null || fichaPriceCents <= 0) throw new Error('Ingresá el precio de la ficha.');
      const r = await api.post('/setup', { ...body, fichaPriceCents });
      if (body.businessName) store.settings.businessName = body.businessName.trim();
      onDone(r.user);
    } catch (e2) {
      err.textContent = e2.message;
      err.hidden = false;
      err.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } finally { btn.removeAttribute('aria-busy'); }
  });
}
