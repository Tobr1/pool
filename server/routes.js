import { audit, getMeta, idempotent, setMeta, tx } from './db.js';
import {
  DUMMY_HASH, checkLoginRate, clearCookie, clearLoginFailures, createSession, destroySession, hashPassword,
  registerLoginFailure, sessionCookie, validatePassword, validateUsername, verifyPassword,
} from './auth.js';
import { sha256 } from './util.js';
import { BRAND } from '../public/js/brand.js';
import { TRIAL_ENDED_MESSAGE, isTrialEnded } from './trial.js';
import {
  accountDetail, bumpVersion, closingSnapshot, collectedForList, currentShift, defaultFicha, ensureShift, getAccount,
  listOpenAccounts, openAccountsPending, productDto, requireOpen, searchClosedAccounts, shiftDto, shiftReport, totalsFor,
} from './domain.js';
import { HttpError, cents, cleanText, fmtMoney, intParam, normText, now, requestId, zonedDayRange } from './util.js';

const CATEGORIES = ['ficha', 'bebida', 'snack', 'otro']; // 'otro' se muestra como "Varios"
const METHODS = ['efectivo', 'transferencia'];

function bool(v, field) {
  if (typeof v !== 'boolean') throw new HttpError(400, `${field}: valor inválido`, 'validation');
  return v;
}

function reasonText(v) {
  const r = cleanText(v, { field: 'Motivo', max: 200, required: true });
  if (r.length < 3) throw new HttpError(400, 'Escribí un motivo (mínimo 3 caracteres)', 'validation');
  return r;
}

const countUsers = async (db) => (await db.q('SELECT COUNT(*) AS n FROM users').get()).n;
const shiftById = (db, id) => db.q('SELECT * FROM shifts WHERE id = ?').get(id);

export function registerRoutes(r, ctx) {
  // La base se abre de forma asíncrona después de registrar las rutas: se resuelve en cada uso.
  const db = { q: (sql) => ctx.db.q(sql), tx: (fn) => ctx.db.tx(fn) };

  // ---------- Acceso ----------

  r.get('/api/bootstrap', { auth: 'none' }, async ({ user }) => {
    if (!ctx.demo && await isTrialEnded(db)) {
      // Prueba gratuita finalizada: la app solo muestra el aviso.
      return { trialEnded: true, message: TRIAL_ENDED_MESSAGE, needsSetup: false, demo: ctx.demo, user: null,
        settings: { businessName: await getMeta(db, 'business_name', BRAND.name) } };
    }
    const base = {
      needsSetup: (await countUsers(db)) === 0,
      demo: ctx.demo,
      user,
      settings: { businessName: await getMeta(db, 'business_name', BRAND.name) },
    };
    if (!user) return base; // sin sesión no se expone nada del turno ni de la caja
    const ficha = await defaultFicha(db);
    return { ...base, ficha: ficha ? productDto(ficha) : null, shift: await shiftDto(db, await currentShift(db)), serverTime: now() };
  });

  r.post('/api/setup', { auth: 'none' }, async ({ body, res, secure, ip }) => {
    if ((await countUsers(db)) > 0) throw new HttpError(409, 'La configuración inicial ya se realizó', 'already_setup');
    const given = typeof body.setupCode === 'string' ? body.setupCode.replace(/\s+/g, '') : '';
    if (ctx.setupCodeFixed) {
      // Código fijo (variable SETUP_CODE, p. ej. en Vercel): los intentos fallidos se limitan en la base.
      await checkLoginRate(db, ip, '#setup');
      if (given !== ctx.setupCode) {
        await registerLoginFailure(db, ip, '#setup');
        throw new HttpError(403, 'Código de configuración incorrecto. Es el valor de SETUP_CODE configurado en el servidor.', 'bad_setup_code');
      }
    } else {
      if (!ctx.setupCode) {
        throw new HttpError(403, ctx.serverless
          ? 'Falta configurar la variable SETUP_CODE en el servidor para hacer el primer acceso.'
          : 'No hay un código de configuración activo. Reiniciá el servidor.', 'bad_setup_code');
      }
      if (given !== ctx.setupCode) {
        // Tras 5 intentos fallidos el código se reemplaza: adivinarlo probando es inviable.
        if (++ctx.setupFailures >= 5) {
          ctx.newSetupCode();
          ctx.log(`\n  Demasiados intentos con el código de configuración. Nuevo código: ${ctx.setupCode}\n`);
          throw new HttpError(403, 'Demasiados intentos. Se generó un código nuevo en la consola del servidor.', 'bad_setup_code');
        }
        throw new HttpError(403, 'Código de configuración incorrecto. Está en la consola del servidor.', 'bad_setup_code');
      }
    }
    const displayName = cleanText(body.displayName, { field: 'Nombre', max: 40, required: true });
    const username = validateUsername(body.username);
    const password = validatePassword(body.password);
    const businessName = cleanText(body.businessName ?? '', { field: 'Nombre del local', max: 40 });
    const fichaPrice = body.fichaPriceCents == null ? 0 : cents(body.fichaPriceCents, { field: 'Precio de la ficha' });
    const passwordHash = hashPassword(password);
    const user = await tx(db, async () => {
      if ((await countUsers(db)) > 0) throw new HttpError(409, 'La configuración inicial ya se realizó', 'already_setup');
      const t = now();
      const id = (await db.q('INSERT INTO users (username, display_name, role, password_hash, created_at) VALUES (?,?,?,?,?)')
        .run(username, displayName, 'admin', passwordHash, t)).lastInsertRowid;
      if (businessName) await setMeta(db, 'business_name', businessName);
      if ((await db.q('SELECT COUNT(*) AS n FROM products').get()).n === 0) {
        await db.q(`INSERT INTO products (name, category, price_cents, active, favorite, is_default_ficha, created_at, updated_at)
                    VALUES ('Ficha de pool', 'ficha', ?, 1, 1, 1, ?, ?)`).run(fichaPrice, t, t);
      }
      const u = { id, username, displayName, role: 'admin' };
      await audit(db, u, 'setup', 'user', id, `Configuración inicial: administradora ${displayName}`);
      return u;
    });
    if (!ctx.setupCodeFixed) ctx.setupCode = null;
    res.setHeader('Set-Cookie', sessionCookie(await createSession(db, user.id), { secure }));
    return { user };
  });

  r.post('/api/login', { auth: 'none' }, async ({ body, res, ip, secure }) => {
    const username = typeof body.username === 'string' ? body.username.trim().toLowerCase() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    await checkLoginRate(db, ip, username);
    const row = await db.q('SELECT * FROM users WHERE username = ?').get(username);
    // Siempre se ejecuta scrypt, exista o no el usuario: el tiempo de respuesta no revela qué usuarios existen.
    const ok = verifyPassword(password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !row.active || !ok) {
      await registerLoginFailure(db, ip, username);
      throw new HttpError(401, 'Usuario o contraseña incorrectos', 'bad_credentials');
    }
    await clearLoginFailures(db, ip, username);
    const user = { id: row.id, username: row.username, displayName: row.display_name, role: row.role };
    await audit(db, user, 'login', 'user', user.id, 'Inicio de sesión');
    res.setHeader('Set-Cookie', sessionCookie(await createSession(db, user.id), { secure }));
    return { user };
  });

  r.post('/api/logout', { auth: 'none' }, async ({ token, res }) => {
    await destroySession(db, token);
    res.setHeader('Set-Cookie', clearCookie());
    return { ok: true };
  });

  r.post('/api/me/password', { auth: 'user' }, async ({ user, body, ip, token }) => {
    await checkLoginRate(db, ip, user.username);
    const row = await db.q('SELECT password_hash FROM users WHERE id = ?').get(user.id);
    if (!verifyPassword(String(body.current ?? ''), row.password_hash)) {
      await registerLoginFailure(db, ip, user.username);
      throw new HttpError(400, 'La contraseña actual no es correcta', 'validation');
    }
    const pw = validatePassword(body.password);
    const hash = hashPassword(pw);
    await tx(db, async () => {
      await db.q('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
      // Cierra las demás sesiones abiertas de este usuario (otros celulares).
      await db.q('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(user.id, sha256(token));
      await audit(db, user, 'user.password', 'user', user.id, 'Cambió su contraseña (se cerraron sus otras sesiones)');
    });
    return { ok: true };
  });

  // ---------- Cuentas ----------

  r.get('/api/accounts', { auth: 'user' }, async () => {
    const ficha = await defaultFicha(db);
    return {
      accounts: await listOpenAccounts(db),
      shift: await shiftDto(db, await currentShift(db)),
      ficha: ficha ? productDto(ficha) : null,
    };
  });

  r.post('/api/accounts', { auth: 'user' }, async ({ user, body }) => {
    const key = requestId(body.requestId);
    const name = cleanText(body.name, { field: 'Nombre o referencia', max: 40, required: true });
    const table = cleanText(body.table ?? '', { field: 'Mesa', max: 20 });
    const withFicha = body.withFicha === true;
    const result = await idempotent(db, user, key, 'account.create', { name, table, withFicha }, async () => {
      const shift = await ensureShift(db, user);
      const t = now();
      const id = (await db.q(`INSERT INTO accounts (name, name_search, table_label, table_search, opened_at, opened_by, opened_shift_id)
                              VALUES (?,?,?,?,?,?,?)`).run(name, normText(name), table, normText(table), t, user.id, shift.id)).lastInsertRowid;
      await audit(db, user, 'account.open', 'account', id, `Abrió la cuenta "${name}"${table ? ` (mesa ${table})` : ''}`);
      let itemIds = [];
      if (withFicha) {
        const f = await defaultFicha(db);
        if (!f) throw new HttpError(400, 'No hay una ficha activa en el catálogo', 'no_ficha');
        const itemId = (await db.q(`INSERT INTO items (account_id, product_id, product_name, category, unit_price_cents, quantity, created_at, created_by, shift_id, request_id)
                                    VALUES (?,?,?,?,?,1,?,?,?,?)`).run(id, f.id, f.name, f.category, f.price_cents, t, user.id, shift.id, key)).lastInsertRowid;
        itemIds = [itemId];
        await audit(db, user, 'item.add', 'account', id, `+1 ${f.name} (${fmtMoney(f.price_cents)})`);
      }
      return { accountId: id, itemIds };
    });
    return { ...result, detail: await accountDetail(db, result.accountId) };
  });

  r.get('/api/accounts/:id', { auth: 'user' }, ({ params }) => accountDetail(db, intParam(params.id, { field: 'Cuenta' })));

  r.patch('/api/accounts/:id', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const version = intParam(body.version, { field: 'Versión' });
    await tx(db, async () => {
      const a = await getAccount(db, id);
      requireOpen(a);
      if (a.version !== version) {
        throw new HttpError(409, 'Otra persona modificó esta cuenta. Revisá los datos actualizados.', 'version_conflict', { detail: await accountDetail(db, id) });
      }
      const name = body.name !== undefined ? cleanText(body.name, { field: 'Nombre o referencia', max: 40, required: true }) : a.name;
      const table = body.table !== undefined ? cleanText(body.table, { field: 'Mesa', max: 20 }) : a.table_label;
      if (name === a.name && table === a.table_label) return;
      await db.q('UPDATE accounts SET name = ?, name_search = ?, table_label = ?, table_search = ?, version = version + 1 WHERE id = ?')
        .run(name, normText(name), table, normText(table), id);
      const changes = [];
      if (name !== a.name) changes.push(`nombre "${a.name}" → "${name}"`);
      if (table !== a.table_label) changes.push(`mesa "${a.table_label || '—'}" → "${table || '—'}"`);
      await audit(db, user, 'account.edit', 'account', id, `Editó la cuenta: ${changes.join(', ')}`);
    });
    return { detail: await accountDetail(db, id) };
  });

  async function insertItems(user, accountId, lines, key) {
    const a = await getAccount(db, accountId);
    requireOpen(a);
    const shift = await ensureShift(db, user);
    const t = now();
    const ids = [];
    for (const l of lines) {
      const p = await db.q('SELECT * FROM products WHERE id = ?').get(l.productId);
      if (!p) throw new HttpError(400, 'Producto inexistente', 'validation');
      if (!p.active) throw new HttpError(409, `"${p.name}" ya no está disponible. Actualizá el catálogo.`, 'product_inactive');
      ids.push((await db.q(`INSERT INTO items (account_id, product_id, product_name, category, unit_price_cents, quantity, created_at, created_by, shift_id, request_id)
                            VALUES (?,?,?,?,?,?,?,?,?,?)`).run(accountId, p.id, p.name, p.category, p.price_cents, l.quantity, t, user.id, shift.id, key)).lastInsertRowid);
      await audit(db, user, 'item.add', 'account', accountId, `+${l.quantity} ${p.name} (${fmtMoney(p.price_cents)} c/u)`);
    }
    await bumpVersion(db, accountId);
    return ids;
  }

  r.post('/api/accounts/:id/ficha', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const key = requestId(body.requestId);
    const result = await idempotent(db, user, key, `ficha:${id}`, {}, async () => {
      const f = await defaultFicha(db);
      if (!f) throw new HttpError(400, 'No hay una ficha activa en el catálogo', 'no_ficha');
      return { itemIds: await insertItems(user, id, [{ productId: f.id, quantity: 1 }], key) };
    });
    return { ...result, detail: await accountDetail(db, id) };
  });

  r.post('/api/accounts/:id/items', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const key = requestId(body.requestId);
    if (!Array.isArray(body.lines) || body.lines.length === 0 || body.lines.length > 30) {
      throw new HttpError(400, 'Elegí al menos un producto', 'validation');
    }
    const lines = body.lines.map((l) => ({
      productId: intParam(l?.productId, { field: 'Producto' }),
      quantity: intParam(l?.quantity, { field: 'Cantidad', min: 1, max: 99 }),
    }));
    const result = await idempotent(db, user, key, `items:${id}`, lines, async () => ({ itemIds: await insertItems(user, id, lines, key) }));
    return { ...result, detail: await accountDetail(db, id) };
  });

  r.post('/api/items/:id/void', { auth: 'user' }, async ({ user, params, body }) => {
    const itemId = intParam(params.id, { field: 'Consumo' });
    const key = requestId(body.requestId);
    const reason = reasonText(body.reason);
    const result = await idempotent(db, user, key, `item.void:${itemId}`, { reason }, async () => {
      const it = await db.q('SELECT * FROM items WHERE id = ?').get(itemId);
      if (!it) throw new HttpError(404, 'El consumo no existe', 'not_found');
      requireOpen(await getAccount(db, it.account_id));
      if (it.voided_at) throw new HttpError(409, 'Ese consumo ya estaba anulado', 'already_voided');
      await db.q('UPDATE items SET voided_at = ?, voided_by = ?, void_reason = ?, voided_shift_id = ? WHERE id = ?')
        .run(now(), user.id, reason, (await currentShift(db))?.id ?? null, itemId);
      await bumpVersion(db, it.account_id);
      await audit(db, user, 'item.void', 'account', it.account_id, `Anuló ${it.quantity} ${it.product_name} (${fmtMoney(it.unit_price_cents)} c/u). Motivo: ${reason}`, { itemId });
      return { accountId: it.account_id };
    });
    return { ...result, detail: await accountDetail(db, result.accountId) };
  });

  r.post('/api/accounts/:id/payments', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const key = requestId(body.requestId);
    if (!Array.isArray(body.parts) || body.parts.length < 1 || body.parts.length > 2) {
      throw new HttpError(400, 'Indicá el importe a cobrar', 'validation');
    }
    const parts = body.parts.map((p) => {
      if (!METHODS.includes(p?.method)) throw new HttpError(400, 'Medio de pago inválido', 'validation');
      return { method: p.method, amountCents: cents(p.amountCents, { field: 'Importe', min: 1 }) };
    });
    if (new Set(parts.map((p) => p.method)).size !== parts.length) throw new HttpError(400, 'Medio de pago repetido', 'validation');
    const expected = cents(body.expectedBalanceCents, { field: 'Saldo esperado', min: -Infinity });
    const total = parts.reduce((s, p) => s + p.amountCents, 0);

    const result = await idempotent(db, user, key, `payment:${id}`, { parts, expected }, async () => {
      const a = await getAccount(db, id);
      requireOpen(a);
      const { balanceCents } = await totalsFor(db, id);
      if (balanceCents !== expected) {
        throw new HttpError(409, `El saldo cambió mientras cobrabas: ahora es ${fmtMoney(balanceCents)}. Revisá antes de confirmar.`, 'balance_changed', { detail: await accountDetail(db, id) });
      }
      if (balanceCents <= 0) throw new HttpError(409, 'Esta cuenta no tiene saldo pendiente', 'no_balance');
      if (total > balanceCents) {
        throw new HttpError(400, `El importe (${fmtMoney(total)}) supera el saldo pendiente (${fmtMoney(balanceCents)})`, 'over_balance');
      }
      const shift = await ensureShift(db, user);
      const t = now();
      const ids = [];
      for (const p of parts) {
        ids.push((await db.q(`INSERT INTO payments (account_id, amount_cents, method, created_at, created_by, shift_id, group_key)
                              VALUES (?,?,?,?,?,?,?)`).run(id, p.amountCents, p.method, t, user.id, shift.id, key)).lastInsertRowid);
      }
      await bumpVersion(db, id);
      await audit(db, user, 'payment.add', 'account', id,
        `Cobró ${parts.map((p) => `${fmtMoney(p.amountCents)} en ${p.method}`).join(' + ')}`, { paymentIds: ids });
      return { paymentIds: ids };
    });
    return { ...result, detail: await accountDetail(db, id) };
  });

  r.post('/api/payments/:id/void', { auth: 'admin' }, async ({ user, params, body }) => {
    const paymentId = intParam(params.id, { field: 'Pago' });
    const key = requestId(body.requestId);
    const reason = reasonText(body.reason);
    const result = await idempotent(db, user, key, `payment.void:${paymentId}`, { reason }, async () => {
      const p = await db.q('SELECT * FROM payments WHERE id = ?').get(paymentId);
      if (!p) throw new HttpError(404, 'El pago no existe', 'not_found');
      const a = await getAccount(db, p.account_id);
      if (a.status !== 'open') throw new HttpError(409, 'Reabrí la cuenta antes de corregir un pago', 'account_closed');
      if (p.voided_at) throw new HttpError(409, 'Ese pago ya estaba anulado', 'already_voided');
      const shift = await ensureShift(db, user);
      await db.q('UPDATE payments SET voided_at = ?, voided_by = ?, void_reason = ?, voided_shift_id = ? WHERE id = ?')
        .run(now(), user.id, reason, shift.id, paymentId);
      await bumpVersion(db, p.account_id);
      await audit(db, user, 'payment.void', 'account', p.account_id, `Anuló el pago de ${fmtMoney(p.amount_cents)} en ${p.method}. Motivo: ${reason}`, { paymentId });
      return { accountId: p.account_id };
    });
    return { ...result, detail: await accountDetail(db, result.accountId) };
  });

  r.post('/api/accounts/:id/close', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const key = requestId(body.requestId);
    const version = intParam(body.version, { field: 'Versión' });
    const result = await idempotent(db, user, key, `account.close:${id}`, { version }, async () => {
      const a = await getAccount(db, id);
      requireOpen(a);
      if (a.version !== version) {
        throw new HttpError(409, 'La cuenta cambió hace un momento. Revisá el resumen antes de cerrarla.', 'version_conflict', { detail: await accountDetail(db, id) });
      }
      const { balanceCents } = await totalsFor(db, id);
      if (balanceCents > 0) throw new HttpError(409, `No se puede cerrar: queda un saldo pendiente de ${fmtMoney(balanceCents)}`, 'pending_balance');
      if (balanceCents < 0) throw new HttpError(409, `No se puede cerrar: hay ${fmtMoney(-balanceCents)} cobrados de más. La administradora debe corregir el pago.`, 'credit_balance');
      const shift = await ensureShift(db, user);
      await db.q(`UPDATE accounts SET status = 'closed', closed_at = ?, closed_by = ?, closed_shift_id = ?, version = version + 1 WHERE id = ?`)
        .run(now(), user.id, shift.id, id);
      await audit(db, user, 'account.close', 'account', id, `Cerró la cuenta "${a.name}"`);
      return { accountId: id };
    });
    return { ...result, detail: await accountDetail(db, id) };
  });

  r.post('/api/accounts/:id/reopen', { auth: 'admin' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Cuenta' });
    const key = requestId(body.requestId);
    const reason = reasonText(body.reason);
    const result = await idempotent(db, user, key, `account.reopen:${id}`, { reason }, async () => {
      const a = await getAccount(db, id);
      if (a.status !== 'closed') throw new HttpError(409, 'La cuenta ya está abierta', 'already_open');
      await db.q(`UPDATE accounts SET status = 'open', closed_at = NULL, closed_by = NULL, closed_shift_id = NULL, version = version + 1 WHERE id = ?`).run(id);
      await audit(db, user, 'account.reopen', 'account', id, `Reabrió la cuenta "${a.name}". Motivo: ${reason}`);
      return { accountId: id };
    });
    return { ...result, detail: await accountDetail(db, id) };
  });

  // ---------- Historial ----------

  r.get('/api/history', { auth: 'user' }, async ({ query }) => {
    const q = normText(query.get('q') ?? '').slice(0, 40);
    const date = query.get('date');
    const shiftId = query.get('shift') ? intParam(query.get('shift'), { field: 'Turno' }) : null;
    let from = null; let to = null;
    if (date) [from, to] = zonedDayRange(date);
    return { accounts: await searchClosedAccounts(db, { q, from, to, shiftId }) };
  });

  // ---------- Turnos ----------

  r.get('/api/shifts/current', { auth: 'user' }, async () => {
    const s = await currentShift(db);
    return { shift: await shiftDto(db, s), report: s ? await shiftReport(db, s) : null, openAccounts: await openAccountsPending(db) };
  });

  r.get('/api/shifts', { auth: 'user' }, async ({ query }) => {
    const PAGE = 30;
    const before = query.get('before') ? intParam(query.get('before'), { field: 'Desde' }) : Number.MAX_SAFE_INTEGER;
    const rows = await db.q('SELECT * FROM shifts WHERE opened_at < ? ORDER BY opened_at DESC LIMIT ?').all(before, PAGE + 1);
    const shifts = [];
    for (const s of rows.slice(0, PAGE)) shifts.push({ ...(await shiftDto(db, s)), collectedCents: await collectedForList(db, s) });
    return { shifts, hasMore: rows.length > PAGE };
  });

  r.get('/api/shifts/:id', { auth: 'user' }, async ({ params }) => {
    const s = await shiftById(db, intParam(params.id, { field: 'Turno' }));
    if (!s) throw new HttpError(404, 'El turno no existe', 'not_found');
    return { shift: await shiftDto(db, s), report: await shiftReport(db, s) };
  });

  r.post('/api/shifts', { auth: 'user' }, async ({ user, body }) => {
    const key = requestId(body.requestId);
    const opening = cents(body.openingCashCents ?? 0, { field: 'Efectivo inicial' });
    const result = await idempotent(db, user, key, 'shift.open', { opening }, async () => {
      if (await currentShift(db)) throw new HttpError(409, 'Ya hay un turno abierto', 'shift_open');
      const id = (await db.q('INSERT INTO shifts (opened_at, opened_by, opening_cash_cents) VALUES (?,?,?)').run(now(), user.id, opening)).lastInsertRowid;
      await audit(db, user, 'shift.open', 'shift', id, `Abrió turno con ${fmtMoney(opening)} de efectivo inicial`);
      return { shiftId: id };
    });
    const s = await shiftById(db, result.shiftId);
    return { ...result, shift: await shiftDto(db, s), report: await shiftReport(db, s) };
  });

  r.patch('/api/shifts/:id', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Turno' });
    const opening = cents(body.openingCashCents, { field: 'Efectivo inicial' });
    await tx(db, async () => {
      const s = await shiftById(db, id);
      if (!s) throw new HttpError(404, 'El turno no existe', 'not_found');
      if (s.closed_at) throw new HttpError(409, 'El turno ya está cerrado', 'shift_closed');
      // El empleado puede cargarlo una sola vez si el turno se abrió solo; después es un ajuste de la administradora.
      const canSetOnce = s.auto_opened && !(await db.q(`SELECT 1 FROM audit_log WHERE action = 'shift.opening_cash' AND entity_id = ?`).get(id));
      if (user.role !== 'admin' && !canSetOnce) {
        throw new HttpError(403, 'Corregir el efectivo inicial es un ajuste de la administradora', 'forbidden');
      }
      await db.q('UPDATE shifts SET opening_cash_cents = ? WHERE id = ?').run(opening, id);
      await audit(db, user, 'shift.opening_cash', 'shift', id, `Efectivo inicial ${fmtMoney(s.opening_cash_cents)} → ${fmtMoney(opening)}`);
    });
    const s = await shiftById(db, id);
    return { shift: await shiftDto(db, s), report: await shiftReport(db, s) };
  });

  r.post('/api/shifts/:id/close', { auth: 'user' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Turno' });
    const key = requestId(body.requestId);
    const ack = body.acknowledgeOpenAccounts === true;
    const expected = body.expected && typeof body.expected === 'object' ? {
      collectedCents: cents(body.expected.collectedCents, { field: 'Cobrado esperado', min: -Infinity }),
      openAccounts: intParam(body.expected.openAccounts, { field: 'Cuentas abiertas', min: 0 }),
    } : null;
    const result = await idempotent(db, user, key, `shift.close:${id}`, { ack, expected }, async () => {
      const s = await shiftById(db, id);
      if (!s) throw new HttpError(404, 'El turno no existe', 'not_found');
      if (s.closed_at) throw new HttpError(409, 'El turno ya estaba cerrado', 'shift_closed');
      const open = await openAccountsPending(db);
      if (expected) {
        const current = await shiftReport(db, s);
        if (current.collectedCents !== expected.collectedCents || open.count !== expected.openAccounts) {
          throw new HttpError(409, 'Hubo movimientos mientras confirmabas. Revisá las cifras actualizadas.', 'shift_changed',
            { shift: await shiftDto(db, s), report: current });
        }
      }
      if (open.count > 0 && !ack) {
        throw new HttpError(409, `Quedan ${open.count} cuentas abiertas`, 'open_accounts', { openAccounts: open });
      }
      const t = now();
      const snapshot = await closingSnapshot(db, s, open, t);
      await db.q('UPDATE shifts SET closed_at = ?, closed_by = ?, close_snapshot = ? WHERE id = ?').run(t, user.id, JSON.stringify(snapshot), id);
      await audit(db, user, 'shift.close', 'shift', id,
        `Cerró el turno. Cobrado ${fmtMoney(snapshot.collectedCents)}; ${open.count} cuentas siguen abiertas (${fmtMoney(open.pendingCents)} pendiente)`);
      return { shiftId: id };
    });
    const s = await shiftById(db, result.shiftId);
    return { ...result, shift: await shiftDto(db, s), report: await shiftReport(db, s) };
  });

  // ---------- Productos ----------

  r.get('/api/products', { auth: 'user' }, async ({ user, query }) => {
    const all = query.get('all') === '1' && user.role === 'admin';
    const rows = await db.q(`SELECT * FROM products ${all ? '' : 'WHERE active = 1'}
                             ORDER BY CASE category WHEN 'ficha' THEN 0 WHEN 'bebida' THEN 1 WHEN 'snack' THEN 2 ELSE 3 END, lower(name)`).all();
    return { products: rows.map(productDto) };
  });

  function productInput(body, existing) {
    const out = {
      name: body.name !== undefined ? cleanText(body.name, { field: 'Nombre', max: 40, required: true }) : existing.name,
      category: body.category !== undefined ? body.category : existing.category,
      price: body.priceCents !== undefined ? cents(body.priceCents, { field: 'Precio' }) : existing.price_cents,
      active: body.active !== undefined ? bool(body.active, 'Activo') : !!existing.active,
      favorite: body.favorite !== undefined ? bool(body.favorite, 'Favorito') : !!existing.favorite,
      isDefaultFicha: body.isDefaultFicha !== undefined ? bool(body.isDefaultFicha, 'Ficha principal') : !!existing.is_default_ficha,
    };
    if (!CATEGORIES.includes(out.category)) throw new HttpError(400, 'Categoría inválida', 'validation');
    if (out.category !== 'ficha') out.isDefaultFicha = false;
    return out;
  }

  async function applyDefaultFicha(id, isDefault) {
    if (isDefault) await db.q('UPDATE products SET is_default_ficha = 0, version = version + 1 WHERE id <> ? AND is_default_ficha = 1').run(id);
  }

  r.post('/api/products', { auth: 'admin' }, async ({ user, body }) => {
    const key = requestId(body.requestId);
    const p = productInput(body, { name: '', category: 'bebida', price_cents: 0, active: 1, favorite: 0, is_default_ficha: 0 });
    const { productId: id } = await idempotent(db, user, key, 'product.create', p, async () => {
      const t = now();
      const newId = (await db.q(`INSERT INTO products (name, category, price_cents, active, favorite, is_default_ficha, created_at, updated_at)
                                 VALUES (?,?,?,?,?,?,?,?)`).run(p.name, p.category, p.price, p.active ? 1 : 0, p.favorite ? 1 : 0, p.isDefaultFicha ? 1 : 0, t, t)).lastInsertRowid;
      await applyDefaultFicha(newId, p.isDefaultFicha);
      await audit(db, user, 'product.create', 'product', newId, `Creó "${p.name}" a ${fmtMoney(p.price)}`);
      return { productId: newId };
    });
    return { product: productDto(await db.q('SELECT * FROM products WHERE id = ?').get(id)) };
  });

  r.patch('/api/products/:id', { auth: 'admin' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Producto' });
    const version = intParam(body.version, { field: 'Versión' });
    await tx(db, async () => {
      const old = await db.q('SELECT * FROM products WHERE id = ?').get(id);
      if (!old) throw new HttpError(404, 'El producto no existe', 'not_found');
      if (old.version !== version) {
        throw new HttpError(409, 'Este producto se modificó desde otro dispositivo. Revisá los datos actuales.', 'version_conflict',
          { product: productDto(old) });
      }
      const p = productInput(body, old);
      await db.q(`UPDATE products SET name = ?, category = ?, price_cents = ?, active = ?, favorite = ?, is_default_ficha = ?,
                    updated_at = ?, version = version + 1 WHERE id = ?`)
        .run(p.name, p.category, p.price, p.active ? 1 : 0, p.favorite ? 1 : 0, p.isDefaultFicha ? 1 : 0, now(), id);
      await applyDefaultFicha(id, p.isDefaultFicha);
      const changes = [];
      if (p.name !== old.name) changes.push(`nombre "${old.name}" → "${p.name}"`);
      if (p.category !== old.category) changes.push(`categoría ${old.category} → ${p.category}`);
      if (p.price !== old.price_cents) changes.push(`precio ${fmtMoney(old.price_cents)} → ${fmtMoney(p.price)}`);
      if (p.active !== !!old.active) changes.push(p.active ? 'activado' : 'desactivado');
      if (p.favorite !== !!old.favorite) changes.push(p.favorite ? 'marcado favorito' : 'quitado de favoritos');
      if (p.isDefaultFicha !== !!old.is_default_ficha) changes.push(p.isDefaultFicha ? 'ficha principal' : 'ya no es ficha principal');
      if (changes.length) {
        await audit(db, user, p.price !== old.price_cents ? 'product.price' : 'product.edit', 'product', id, `"${p.name}": ${changes.join(', ')}`);
      }
    });
    return { product: productDto(await db.q('SELECT * FROM products WHERE id = ?').get(id)) };
  });

  // ---------- Usuarios y ajustes (solo administradora) ----------

  const userDto = (u) => ({ id: u.id, username: u.username, displayName: u.display_name, role: u.role, active: !!u.active, createdAt: u.created_at });

  r.get('/api/users', { auth: 'admin' }, async () => ({
    users: (await db.q('SELECT * FROM users ORDER BY active DESC, role, lower(display_name)').all()).map(userDto),
  }));

  r.post('/api/users', { auth: 'admin' }, async ({ user, body }) => {
    const displayName = cleanText(body.displayName, { field: 'Nombre', max: 40, required: true });
    const username = validateUsername(body.username);
    const password = validatePassword(body.password);
    const role = body.role === 'admin' ? 'admin' : 'employee';
    const key = requestId(body.requestId);
    const passwordHash = hashPassword(password);
    const { userId: id } = await idempotent(db, user, key, 'user.create', { displayName, username, role }, async () => {
      if (await db.q('SELECT 1 FROM users WHERE username = ?').get(username)) throw new HttpError(409, 'Ese nombre de usuario ya existe', 'duplicate');
      const newId = (await db.q('INSERT INTO users (username, display_name, role, password_hash, created_at) VALUES (?,?,?,?,?)')
        .run(username, displayName, role, passwordHash, now())).lastInsertRowid;
      await audit(db, user, 'user.create', 'user', newId, `Creó el usuario ${username} (${role === 'admin' ? 'administradora' : 'empleado'})`);
      return { userId: newId };
    });
    return { user: userDto(await db.q('SELECT * FROM users WHERE id = ?').get(id)) };
  });

  r.patch('/api/users/:id', { auth: 'admin' }, async ({ user, params, body }) => {
    const id = intParam(params.id, { field: 'Usuario' });
    const newHash = body.password ? hashPassword(validatePassword(body.password)) : null;
    await tx(db, async () => {
      const old = await db.q('SELECT * FROM users WHERE id = ?').get(id);
      if (!old) throw new HttpError(404, 'El usuario no existe', 'not_found');
      const displayName = body.displayName !== undefined ? cleanText(body.displayName, { field: 'Nombre', max: 40, required: true }) : old.display_name;
      const role = body.role !== undefined ? (body.role === 'admin' ? 'admin' : 'employee') : old.role;
      const active = body.active !== undefined ? bool(body.active, 'Activo') : !!old.active;
      const losingAdmin = old.role === 'admin' && old.active && (role !== 'admin' || !active);
      if (losingAdmin) {
        const admins = (await db.q(`SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1`).get()).n;
        if (admins <= 1) throw new HttpError(409, 'Debe quedar al menos una administradora activa', 'last_admin');
      }
      if (id === user.id && !active) throw new HttpError(409, 'No podés desactivar tu propio usuario', 'self');
      await db.q('UPDATE users SET display_name = ?, role = ?, active = ? WHERE id = ?').run(displayName, role, active ? 1 : 0, id);
      const changes = [];
      if (displayName !== old.display_name) changes.push(`nombre → ${displayName}`);
      if (role !== old.role) changes.push(`rol → ${role === 'admin' ? 'administradora' : 'empleado'}`);
      if (active !== !!old.active) changes.push(active ? 'activado' : 'desactivado');
      if (newHash) {
        await db.q('UPDATE users SET password_hash = ? WHERE id = ?').run(newHash, id);
        await db.q('DELETE FROM sessions WHERE user_id = ?').run(id);
        changes.push('contraseña restablecida');
      }
      if (!active) await db.q('DELETE FROM sessions WHERE user_id = ?').run(id);
      if (changes.length) await audit(db, user, 'user.edit', 'user', id, `Usuario ${old.username}: ${changes.join(', ')}`);
    });
    return { user: userDto(await db.q('SELECT * FROM users WHERE id = ?').get(id)) };
  });

  r.patch('/api/settings', { auth: 'admin' }, async ({ user, body }) => {
    const businessName = cleanText(body.businessName, { field: 'Nombre del local', max: 40, required: true });
    await tx(db, async () => {
      await setMeta(db, 'business_name', businessName);
      await audit(db, user, 'settings.edit', 'settings', null, `Nombre del local → ${businessName}`);
    });
    return { settings: { businessName } };
  });

  r.get('/api/audit', { auth: 'admin' }, async ({ query }) => {
    const before = query.get('before') ? intParam(query.get('before'), { field: 'Desde' }) : Number.MAX_SAFE_INTEGER;
    const rows = await db.q(`SELECT l.*, u.display_name AS user_name FROM audit_log l LEFT JOIN users u ON u.id = l.user_id
                             WHERE l.id < ? ORDER BY l.id DESC LIMIT 100`).all(before);
    return {
      entries: rows.map((l) => ({ id: l.id, at: l.at, userName: l.user_name ?? '', action: l.action, entity: l.entity, entityId: l.entity_id, summary: l.summary })),
    };
  });
}
