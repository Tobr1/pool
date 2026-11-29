import { tx, setMeta } from './db.js';
import { hashPassword } from './auth.js';
import { normText } from './util.js';
import { BRAND } from '../public/js/brand.js';

/**
 * Carga datos de demostración. Solo se usa en modo demo, que trabaja sobre una
 * base aparte (data/demo-pg), nunca sobre la real.
 * Devuelve true si sembró datos.
 */
export async function seedDemo(db) {
  if ((await db.q('SELECT COUNT(*) AS n FROM users').get()).n > 0) return false;
  const t = Date.now();
  const min = 60_000;
  const pw = hashPassword('demo1234');
  await tx(db, async () => {
    await setMeta(db, 'business_name', BRAND.name);
    const rocio = (await db.q(`INSERT INTO users (username, display_name, role, password_hash, created_at) VALUES ('rocio','Rocío','admin',?,?)`).run(pw, t)).lastInsertRowid;
    const emp = (await db.q(`INSERT INTO users (username, display_name, role, password_hash, created_at) VALUES ('empleado','Martín (empleado)','employee',?,?)`).run(pw, t)).lastInsertRowid;

    const prod = async (name, category, pesos, favorite = 0, isDefault = 0) =>
      (await db.q(`INSERT INTO products (name, category, price_cents, active, favorite, is_default_ficha, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
        .run(name, category, pesos * 100, 1, favorite, isDefault, t, t)).lastInsertRowid;
    const ficha = await prod('Ficha de pool', 'ficha', 1500, 1, 1);
    const cerveza = await prod('Cerveza 1 L', 'bebida', 4500, 1);
    const gaseosa = await prod('Gaseosa 500 ml', 'bebida', 2200, 1);
    await prod('Agua 500 ml', 'bebida', 1500, 1);
    const fernet = await prod('Fernet con cola', 'bebida', 5000, 1);
    await prod('Cerveza lata', 'bebida', 2800);
    await prod('Vino (copa)', 'bebida', 3000);
    await prod('Café', 'bebida', 1800);
    await prod('Papas fritas', 'snack', 2500);
    await prod('Maní', 'snack', 1200);
    await prod('Tiza para taco', 'otro', 800);

    const shift = (await db.q('INSERT INTO shifts (opened_at, opened_by, opening_cash_cents) VALUES (?,?,?)').run(t - 180 * min, rocio, 20000 * 100)).lastInsertRowid;

    const account = async (name, table, openedAgo, by) =>
      (await db.q(`INSERT INTO accounts (name, name_search, table_label, table_search, opened_at, opened_by, opened_shift_id) VALUES (?,?,?,?,?,?,?)`)
        .run(name, normText(name), table, normText(table), t - openedAgo * min, by, shift)).lastInsertRowid;
    const item = async (acc, productId, qty, ago, by) => {
      const p = await db.q('SELECT * FROM products WHERE id = ?').get(productId);
      await db.q(`INSERT INTO items (account_id, product_id, product_name, category, unit_price_cents, quantity, created_at, created_by, shift_id) VALUES (?,?,?,?,?,?,?,?,?)`)
        .run(acc, p.id, p.name, p.category, p.price_cents, qty, t - ago * min, by, shift);
    };
    const pay = (acc, pesos, method, ago, by) =>
      db.q(`INSERT INTO payments (account_id, amount_cents, method, created_at, created_by, shift_id, group_key) VALUES (?,?,?,?,?,?,?)`)
        .run(acc, pesos * 100, method, t - ago * min, by, shift, `demo-${acc}-${ago}`);

    const a1 = await account('Agustín y amigos', '3', 95, rocio);
    await item(a1, ficha, 1, 95, rocio); await item(a1, ficha, 1, 60, rocio); await item(a1, cerveza, 2, 55, emp); await item(a1, ficha, 1, 20, emp);

    const a2 = await account('Lucía', '1', 70, emp);
    await item(a2, ficha, 1, 70, emp); await pay(a2, 1500, 'efectivo', 70, emp); await item(a2, gaseosa, 1, 40, emp);

    const a3 = await account('Grupo de la camiseta roja', '', 30, rocio);
    await item(a3, fernet, 3, 25, rocio);

    const a4 = await account('Pablo', '2', 160, rocio);
    await item(a4, ficha, 2, 160, rocio); await item(a4, cerveza, 1, 130, rocio);
    await pay(a4, 3000, 'efectivo', 100, rocio); await pay(a4, 4500, 'transferencia', 100, rocio);
    await db.q(`UPDATE accounts SET status = 'closed', closed_at = ?, closed_by = ?, closed_shift_id = ? WHERE id = ?`).run(t - 99 * min, rocio, shift, a4);
  });
  return true;
}
