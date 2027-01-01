import type { Express, Request, RequestHandler } from 'express';
import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { FieldPath } from 'firebase-admin/firestore';
import { AppError } from '../../core/identity';
import type { Caller, Permission } from '../middleware/authentication';
import type { Hooks } from './notifications';

export const meals = ['breakfast', 'lunch', 'snacks', 'dinner'] as const;
const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const defaults = ['menus/default', 'defaultMenu/config', 'dailyStaples/config'];
export type Menu = Record<typeof meals[number], { name: string; available: boolean }[]>;
type Template = Menu & { weekdays: Record<string, Menu> };

function invalid(message: string): never {
  throw new AppError(400, 'invalid-argument', message);
}

export function dateKey(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) invalid('Expected YYYY-MM-DD.');
  const date = new Date(value);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) invalid('Invalid date.');
  return value;
}

export function dateRange(start: unknown, end: unknown) {
  const from = Date.parse(dateKey(start));
  const count = (Date.parse(dateKey(end)) - from) / 86400000 + 1;
  if (count < 1 || count > 92) invalid('Select 1 to 92 days.');
  return Array.from({ length: count }, (_, i) =>
    new Date(from + i * 86400000).toISOString().slice(0, 10));
}

export function weekday(date: string) {
  return weekdays[new Date(date).getUTCDay()];
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function menu(input: unknown, writing = false): Menu {
  if (!record(input)) invalid('Expected a menu object.');
  const result = {} as Menu;
  for (const key of meals) {
    const items = input[key] === undefined ? [] : input[key];
    const list = Array.isArray(items) ? items : !writing && record(items) ? Object.values(items) : null;
    if (!list) invalid('Each meal must contain a list of items.');
    result[key] = list.map(item => {
      const obj = typeof item === 'string' ? { name: item, available: true } : item;
      if (!record(obj) || typeof obj.name !== 'string' || !obj.name.trim()) invalid('Each item needs a name.');
      if (obj.available !== undefined && typeof obj.available !== 'boolean') invalid('Invalid item availability.');
      return { name: obj.name.trim(), available: obj.available !== false };
    });
  }
  return result;
}

function template(input: unknown, writing = false): Template {
  if (!record(input)) invalid('Expected a default menu.');
  const days = input.weekdays ?? {};
  if (!record(days)) invalid('Invalid weekdays.');
  const configured: Record<string, Menu> = {};
  for (const [day, value] of Object.entries(days)) {
    if (!weekdays.slice(1).includes(day)) {
      if (writing) invalid('Defaults must use Monday through Saturday.');
      continue;
    }
    configured[day] = menu(value, writing);
  }
  if (writing && !meals.some(key => key in input) && !('weekdays' in input)) invalid('Missing default menus.');
  return { ...menu(input, writing), weekdays: configured };
}

export async function readDefaults(db: Firestore, tx?: Transaction): Promise<Template | null> {
  for (const path of defaults) {
    const ref = db.doc(path);
    const snapshot = await (tx ? tx.get(ref) : ref.get());
    if (snapshot.exists) return template(snapshot.data());
  }
  return null;
}

export function resolveMenu(date: string, specific: unknown, recurring: Template | null) {
  const day = weekday(date);
  if (day === 'sunday') return { date, source: 'holiday', menu: null };
  if (specific) return { date, source: 'dated', menu: menu(specific) };
  if (recurring?.weekdays[day]) return { date, source: 'weekday', menu: recurring.weekdays[day] };
  if (recurring && meals.some(key => recurring[key].length)) {
    return { date, source: 'legacy', menu: menu(recurring) };
  }
  return { date, source: 'missing', menu: null };
}

export function deadline(data: Record<string, unknown> = {}) {
  const { deadlineHour = 21, deadlineMinute = 0 } = data;
  if (typeof deadlineHour !== 'number' || !Number.isInteger(deadlineHour) || deadlineHour < 0 || deadlineHour > 23 ||
      typeof deadlineMinute !== 'number' || !Number.isInteger(deadlineMinute) || deadlineMinute < 0 || deadlineMinute > 59) {
    invalid('Expected an hour from 0 to 23 and minutes from 0 to 59.');
  }
  return { deadlineHour, deadlineMinute };
}

export function registerMenus(app: Express, database: () => Firestore, guard: (role: Permission) => RequestHandler, hooks: Hooks) {
  const read = guard('session');
  const write = guard('manageMenus');
  function handler(run: (db: Firestore, req: Request, caller: Caller) => Promise<unknown>): RequestHandler {
    return async (req, res, next) => {
      try {
        const data = await run(database(), req, res.locals.caller);
        res.json({ success: true, data });
      } catch (error) {
        next(error);
      }
    };
  }

  app.get('/api/v1/menus', read, handler(async (db, req) => {
    const dates = dateRange(req.query.from, req.query.to);
    const [docs, recurring] = await Promise.all([
      db.getAll(...dates.map(date => db.doc('menus/' + date))), readDefaults(db)
    ]);
    const byDate = new Map(docs.map(doc => [doc.id, doc.data()]));
    return dates.map(date => resolveMenu(date, byDate.get(date), recurring));
  }));

  // The editor must distinguish explicit overrides from resolved weekday defaults.
  app.get('/api/v1/menus/dated', read, handler(async (db, req) => {
    const after = req.query.after === undefined ? undefined : dateKey(req.query.after);
    let query = db.collection('menus').orderBy(FieldPath.documentId()).endAt('9999-12-31');
    query = after ? query.startAfter(after) : query.startAt('0001-01-01');
    const { docs } = await query.limit(101).get();
    const rows = docs.slice(0, 100).map(doc => ({ date: dateKey(doc.id), ...menu(doc.data()) }));
    return { menus: rows, nextCursor: docs.length > 100 ? rows.at(-1)?.date : null };
  }));

  app.get('/api/v1/menus/:date', read, handler(async (db, req) => {
    const date = dateKey(req.params.date);
    if (weekday(date) === 'sunday') return resolveMenu(date, null, null);
    const snap = await db.doc('menus/' + date).get();
    return resolveMenu(date, snap.data(), snap.exists ? null : await readDefaults(db));
  }));

  app.put('/api/v1/menus/:date', write, handler(async (db, req, caller) => {
    const date = dateKey(req.params.date);
    if (weekday(date) === 'sunday') invalid('Sunday is closed.');
    const items = menu(req.body, true);
    if (!meals.some(key => items[key].length)) invalid('At least one menu item is required.');
    const ref = db.doc('menus/' + date);
    const now = new Date().toISOString();
    await db.runTransaction(async tx => {
      const original = await tx.get(ref);
      tx.set(ref, { ...items, date, updatedAt: now, createdAt: original.get('createdAt') ?? now });
    });
    await hooks.admin(caller, 'menu_published', date);
    return { date, menu: items };
  }));

  app.delete('/api/v1/menus/:date', write, handler(async (db, req, caller) => {
    const date = dateKey(req.params.date);
    const ref = db.doc('menus/' + date);
    const deleted = await db.runTransaction(async tx => {
      if (!(await tx.get(ref)).exists) return false;
      tx.delete(ref);
      return true;
    });
    if (deleted) await hooks.admin(caller, 'menu_deleted', date);
    return { date, deleted: true };
  }));

  app.get('/api/v1/default-menus', read, handler(db => readDefaults(db)));
  app.put('/api/v1/default-menus', write, handler(async (db, req) => {
    const data = { ...template(req.body, true), updatedAt: new Date().toISOString() };
    const batch = db.batch();
    for (const path of defaults) batch.set(db.doc(path), data);
    await batch.commit();
    return data;
  }));

  app.get('/api/v1/settings', read, handler(async db => deadline((await db.doc('settings/deadline').get()).data())));
  app.patch('/api/v1/settings', write, handler(async (db, req, caller) => {
    const patch = req.body;
    if (!record(patch) || !Object.keys(patch).length ||
        Object.keys(patch).some(key => !['deadlineHour', 'deadlineMinute'].includes(key))) invalid('Invalid settings.');
    const ref = db.doc('settings/deadline');
    const saved = await db.runTransaction(async tx => {
      const settings = deadline({ ...(await tx.get(ref)).data(), ...patch });
      tx.set(ref, { ...settings, updatedAt: new Date().toISOString() }, { merge: true });
      return settings;
    });
    await hooks.admin(caller, 'deadline_updated');
    return saved;
  }));
}
