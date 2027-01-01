import type { Express, Request, RequestHandler } from 'express';
import { FieldValue, type Transaction } from 'firebase-admin/firestore';
import type * as Core from '../../core/userManager';
import { reserve } from '../../core/delivery';
import type { Caller, Permission } from '../middleware/authentication';
import { fields, invalid } from './bookings/policy';

type Services = typeof Core;
type Log = (entry: Record<string, unknown>) => void;
type Change = { date: string; outcome: string };

// Call only after Firestore commits. A messaging outage cannot turn a saved change into an HTTP error.
export function notificationHooks(core: Services, log: Log) {
  async function attempt(event: string, run: () => Promise<{ failureCount: number }>) {
    try {
      const result = await run();
      if (result.failureCount) log({ event, failedDeliveries: result.failureCount });
    } catch {
      log({ event, delivery: 'failed' });
    }
  }
  return {
    booking(caller: Caller, change: Change) {
      if (!['created', 'updated', 'cancelled'].includes(change.outcome)) return;
      const type = change.outcome === 'cancelled' ? 'meal_cancelled' : 'meal_submitted';
      return attempt(type, () => core.sendEmployeeEventNotificationCore(caller, { type, date: change.date }));
    },
    bulk(caller: Caller, results: Change[]) {
      const dates = results.filter(row => ['created', 'updated'].includes(row.outcome)).map(row => row.date);
      if (dates.length) return attempt('bulk_booking', () => core.sendBulkNotification(caller, dates));
    },
    admin(caller: Caller, type: string, date?: string) {
      return attempt(type, () => core.sendAdminEventNotificationCore(caller, { type, date }));
    },
    announcement(id: string, title: string, message: string) {
      return attempt('announcement', () => core.broadcastAnnouncement(id, title, message));
    }
  };
}
export type Hooks = ReturnType<typeof notificationHooks>;

function identifier(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(value) || /^__.*__$/.test(value)) {
    invalid('Invalid identifier.');
  }
  return value;
}

function required(value: unknown, max: number) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) invalid('Invalid text or length.');
  return value.trim();
}

export function registerNotifications(app: Express, core: Services, guard: (role: Permission) => RequestHandler,
                                      hooks: Hooks) {
  const signedIn = guard('session');
  const admin = guard('announcements');
  const devices = '/api/v1/notifications/devices';
  const announcements = '/api/v1/announcements';
  type Db = ReturnType<typeof core.admin.firestore>;
  function handler(run: (db: Db, caller: Caller, req: Request) => Promise<unknown>): RequestHandler {
    return async (req, res, next) => {
      try {
        const data = await run(core.admin.firestore(), res.locals.caller, req);
        res.json({ success: true, data });
      } catch (error) {
        next(error);
      }
    };
  }

  app.post(devices, signedIn, handler(async (db, { uid }, req) => {
    const input = fields(req.body, ['deviceId', 'token']);
    const id = identifier(input.deviceId);
    const token = required(input.token, 4096);
    if (/\s/.test(token)) invalid('Invalid device token.');
    const ref = db.doc('users/' + uid + '/fcmTokens/' + id);
    await db.runTransaction(async tx => {
      const snap = await tx.get(ref);
      const timestamp = FieldValue.serverTimestamp();
      tx.set(ref, { token, userId: uid, platform: 'web', userAgent: (req.get('user-agent') || '').slice(0, 512),
        createdAt: snap.get('createdAt') ?? timestamp, updatedAt: timestamp });
    });
    return { deviceId: id };
  }));
  app.delete(devices + '/:id', signedIn, handler(async (db, { uid }, req) => {
    const id = identifier(req.params.id);
    await db.doc('users/' + uid + '/fcmTokens/' + id).delete();
    return { deviceId: id, deleted: true };
  }));
  app.post('/api/v1/notifications/test', signedIn, handler(async (_db, caller, req) => {
    const input = fields(req.body ?? {}, ['title', 'body']);
    return core.sendTestNotificationCore(caller.uid, input);
  }));

  app.get(announcements, signedIn, handler(async db => {
    const snap = await db.collection('announcements').orderBy('timestamp', 'desc').limit(50)
      .select('title', 'message', 'timestamp').get();
    return snap.docs.map(doc => ({ id: doc.id, ...doc.data() }));
  }));
  app.post(announcements, admin, handler(async (db, caller, req) => {
    const input = fields(req.body, ['title', 'message']);
    const title = required(input.title, 100);
    const message = required(input.message, 500);
    const ref = db.collection('announcements').doc();
    const announcement = { title, message, timestamp: new Date().toISOString(), sentBy: 'admin' };
    const claim = await reserve(db, caller.uid, 'announcement', JSON.stringify([title, message]), 5, (tx: Transaction) => {
      tx.create(ref, announcement);
      return ref.id;
    });
    if (!claim.duplicate) await hooks.announcement(ref.id, title, message);
    return { id: claim.result, deduplicated: claim.duplicate };
  }));
  app.delete(announcements + '/:id', admin, handler(async (db, _caller, req) => {
    const id = identifier(req.params.id);
    await db.doc('announcements/' + id).delete();
    return { id, deleted: true };
  }));
}
