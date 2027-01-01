import type { Express, Request, RequestHandler } from 'express';
import { FieldPath, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { AppError } from '../../../core/identity';
import type { Permission } from '../../middleware/authentication';
import { fields, indiaDate, invalid } from '../bookings/policy';
import { dateKey, meals, readDefaults, resolveMenu } from '../menus';
import { countItems, dailyData, savedReport, summary } from './calculations';

async function daily(db: Firestore, tx: Transaction, date: string) {
  const [profiles, bookings] = await Promise.all([
    tx.get(db.collection('users').select('role', 'name', 'fullName', 'displayName', 'email', 'employeeId', 'department')),
    tx.get(db.collection('mealSelections/' + date + '/users').select('status', 'email', ...meals))
  ]);
  return dailyData(date, new Map(profiles.docs.map(doc => [doc.id, doc.data()])),
    new Map(bookings.docs.map(doc => [doc.id, doc.data()])));
}

async function menuFor(db: Firestore, tx: Transaction, date: string) {
  const specific = await tx.get(db.doc('menus/' + date));
  const defaults = specific.exists ? null : await readDefaults(db, tx);
  return resolveMenu(date, specific.data(), defaults).menu;
}

export function registerReports(app: Express, database: () => Firestore, guard: (role: Permission) => RequestHandler) {
  const admin = guard('reports');
  const base = '/api/v1/reports';
  function handler(run: (db: Firestore, req: Request) => Promise<unknown>): RequestHandler {
    return async (req, res, next) => {
      try {
        const data = await run(database(), req);
        res.json({ success: true, data });
      } catch (error) {
        next(error);
      }
    };
  }

  app.get('/api/v1/analytics/dashboard', admin, handler(async (db, req) => {
    const query = fields(req.query, ['date']);
    const date = query.date === undefined ? indiaDate(Date.now() + 86400000) : dateKey(query.date);
    const day = await db.runTransaction(tx => daily(db, tx, date), { readOnly: true });
    return day.dashboard;
  }));

  app.get('/api/v1/participation/:date', guard('participation'), handler(async (db, req) => {
    const date = dateKey(req.params.date);
    const day = await db.runTransaction(tx => daily(db, tx, date), { readOnly: true });
    return day.participation;
  }));

  app.get(base, admin, handler(async (db, req) => {
    const { after, limit = '30' } = fields(req.query, ['after', 'limit']);
    if (typeof limit !== 'string' || !/^([1-9]\d?|100)$/.test(limit)) invalid('Expected a limit from 1 to 100.');
    const cursor = after === undefined ? undefined : dateKey(after);
    let query = db.collection('reports').select('generatedAt', 'hasData', 'totalParticipants', ...meals)
      .orderBy(FieldPath.documentId(), 'asc');
    if (cursor) query = query.startAfter(cursor);
    const { docs } = await query.limit(Number(limit) + 1).get();
    const reports = docs.slice(0, Number(limit)).map(doc => summary(doc.id, doc.data()));
    return { reports, nextAfter: docs.length > reports.length ? reports.at(-1)?.date : null };
  }));

  app.get(base + '/:date', admin, handler(async (db, req) => {
    const date = dateKey(req.params.date);
    return db.runTransaction(async tx => {
      const snapshot = await tx.get(db.doc('reports/' + date));
      const data = snapshot.data();
      if (!data) throw new AppError(404, 'not-found', 'Generate a report for this date first.');
      return savedReport(date, data, await menuFor(db, tx, date));
    }, { readOnly: true });
  }));

  app.post(base + '/:date/generate', admin, handler(async (db, req) => {
    const date = dateKey(req.params.date);
    fields(req.body ?? {}, []);
    return db.runTransaction(async tx => {
      const { report } = await daily(db, tx, date);
      const menu = await menuFor(db, tx, date);
      const data = { ...report, generatedAt: new Date().toISOString() };
      tx.set(db.doc('reports/' + date), data);
      return { date, ...data, itemCounts: countItems(report.participants, menu) };
    });
  }));
}
