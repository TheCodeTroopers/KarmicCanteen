import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import type { Caller } from '../../middleware/authentication';
import { AppError } from '../../../core/identity';
import { deadline, meals, readDefaults, resolveMenu, weekday, type Menu } from '../menus';
import { available, cancellation, closure, invalid, selection,
  type preferences, type bulkRequest } from './policy';

type Wanted = ReturnType<typeof preferences>;
type Bulk = ReturnType<typeof bulkRequest>;
type Command =
  | { kind: 'create'; wanted: Wanted }
  | { kind: 'edit'; wanted: Wanted; version: string }
  | { kind: 'cancel'; version: string }
  | { kind: 'bulk'; request: Bulk };

function revision(doc: DocumentSnapshot) {
  const time = doc.updateTime;
  return time ? time.seconds + '.' + String(time.nanoseconds).padStart(9, '0') : null;
}

function readBooking(date: string, doc: DocumentSnapshot) {
  const data = doc.data();
  const state = selection(data);
  if (!state.active && !state.cancelled) return null;
  const items: Record<string, string[]> = {};
  if (state.active) {
    for (const key of meals) {
      const list = data?.[key];
      if (!Array.isArray(list)) continue;
      const names = list.map(item => typeof item === 'string' ? item : item?.name)
        .filter(name => typeof name === 'string' && name.trim());
      if (names.length) items[key] = names;
    }
  }
  return {
    items,
    date, version: revision(doc), status: state.cancelled ? 'cancelled' : 'Confirmed',
    meals: state.meals, modified: data?.modified === true,
    timestamp: data?.timestamp?.toDate?.() ?? data?.timestamp ?? null,
    cancelledAt: data?.cancelledAt ?? data?.cancellationTimestamp ?? null,
    cancelledMeals: state.cancelledMeals
  };
}

function planDay(date: string, doc: DocumentSnapshot, menu: Menu | null, request: Bulk,
                 closed: ReturnType<typeof closure>, preview: boolean) {
  const version = revision(doc);
  const active = selection(doc.data()).active;
  const info = { date, version };
  if (closed) return { ...info, outcome: closed };
  if (active && !request.replace) return { ...info, outcome: 'alreadyBooked' };
  // Never replace a booking created or edited since the preview.
  if (!preview && (active || request.fromPreview) && (request.versions[date] ?? null) !== version) {
    return { ...info, outcome: 'conflict' };
  }
  const result = available(request.wanted, menu);
  if (!Object.values(result.meals).some(Boolean)) return { ...info, outcome: 'noMenu', missing: result.missing };
  return { ...info, ...result, outcome: 'ready', replacing: active };
}

function conflict(message: string): never {
  throw new AppError(409, 'conflict', message);
}

export function bookingService(db: Firestore, caller: Caller, clock: () => number = Date.now) {
  const owner = { employeeId: caller.uid, userId: caller.uid, email: caller.email };
  const bookingRef = (date: string) => db.doc('mealSelections/' + date + '/users/' + caller.uid);
  const menuRef = (date: string) => db.doc('menus/' + date);
  const settingsRef = db.doc('settings/deadline');

  async function get(date: string) {
    const booking = readBooking(date, await bookingRef(date).get());
    if (!booking) throw new AppError(404, 'not-found', 'Booking not found.');
    return booking;
  }

  async function list(dates: string[]) {
    const docs = await db.getAll(...dates.map(bookingRef));
    const byPath = new Map(docs.map(doc => [doc.ref.path, doc]));
    return dates.map(date => readBooking(date, byPath.get(bookingRef(date).path)!)).filter(Boolean);
  }

  async function preview(request: Bulk) {
    const { dates } = request;
    const [snapshots, defaults] = await Promise.all([
      db.getAll(settingsRef, ...dates.map(bookingRef), ...dates.map(menuRef)), readDefaults(db)
    ]);
    const byPath = new Map(snapshots.map(doc => [doc.ref.path, doc]));
    const settings = deadline(byPath.get(settingsRef.path)?.data());
    const now = clock();
    const versions: Record<string, string> = {};
    const results = dates.map(date => {
      const doc = byPath.get(bookingRef(date).path)!;
      const dated = byPath.get(menuRef(date).path)?.data();
      const { menu } = resolveMenu(date, dated, defaults);
      const result = planDay(date, doc, menu, request, closure(date, settings, now), true);
      if (result.version) versions[date] = result.version;
      return result;
    });
    return { results, versions };
  }

  async function save(date: string, command: Command) {
    if (weekday(date) === 'sunday') {
      if (command.kind === 'bulk') return { date, outcome: 'sunday' };
      conflict('Sunday is closed.');
    }

    const ref = bookingRef(date);
    return db.runTransaction(async tx => {
      const [settingsDoc, doc] = await tx.getAll(settingsRef, ref);
      const settings = deadline(settingsDoc.data());
      const current = selection(doc.data());
      let menu: Menu | null = null;
      if (command.kind !== 'cancel') {
        const dated = await tx.get(menuRef(date));
        const defaults = dated.exists ? null : await readDefaults(db, tx);
        menu = resolveMenu(date, dated.data(), defaults).menu;
      }

      // Firestore can retry this callback. Recheck time after every read on each attempt.
      const now = clock();
      const closed = closure(date, settings, now);
      if (closed) {
        if (command.kind === 'bulk') return { date, outcome: closed };
        conflict('Booking deadline has passed.');
      }
      if (command.kind === 'edit' || command.kind === 'cancel') {
        if (command.kind === 'cancel' && current.cancelled) return { date, outcome: 'alreadyCancelled' };
        if (!current.active) throw new AppError(404, 'not-found', 'Active booking not found.');
        if (command.version !== revision(doc)) conflict('This booking changed. Refresh before retrying.');
      }
      if (command.kind === 'cancel') {
        const payload = cancellation(now, current.meals);
        tx.update(ref, { ...owner, date, ...payload });
        // The main document may later be replaced by a rebooking.
        tx.create(ref.collection('cancellations').doc(command.version), { date, ...payload });
        return { date, outcome: 'cancelled', ...payload };
      }

      let booked;
      if (command.kind === 'bulk') {
        const plan = planDay(date, doc, menu, command.request, closed, false);
        if (!('meals' in plan)) return plan;
        booked = { meals: plan.meals, missing: plan.missing };
      } else {
        if (command.kind === 'create' && current.active) conflict('This date is already booked.');
        const wanted = command.kind === 'edit' ? { ...current.meals, ...command.wanted } : command.wanted;
        if (!Object.values(wanted).some(Boolean)) invalid('Use cancellation to clear all meals.');
        booked = available(wanted, menu);
        if (booked.missing.length) conflict('Unavailable meals: ' + booked.missing.join(', '));
      }

      const unchanged = current.active && Object.entries(booked.meals)
        .every(([key, value]) => current.meals[key as keyof typeof current.meals] === value);
      if (!unchanged) {
        tx.set(ref, { ...owner, date, ...booked.meals, status: 'Confirmed',
          timestamp: new Date(now).toISOString(), modified: current.active });
      }
      return { date, outcome: unchanged ? 'unchanged' : current.active ? 'updated' : 'created', ...booked };
    });
  }

  async function bulk(request: Bulk) {
    const results = [];
    // Each date commits independently. Bound parallelism and preserve calendar order.
    for (let i = 0; i < request.dates.length; i += 4) {
      const batch = request.dates.slice(i, i + 4);
      const outcomes = await Promise.all(batch.map(async date => {
        try {
          return await save(date, { kind: 'bulk', request });
        } catch (error) {
          return { date, outcome: 'failed', code: error instanceof AppError ? error.code : 'internal' };
        }
      }));
      results.push(...outcomes);
    }
    return { results };
  }

  return { get, list, preview, save, bulk };
}
