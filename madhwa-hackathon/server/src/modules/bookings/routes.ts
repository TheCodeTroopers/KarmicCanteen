import type { Express, Request, RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import type { Permission } from '../../middleware/authentication';
import { dateKey, dateRange } from '../menus';
import { bulkRequest, fields, indiaDate, preferences, version } from './policy';
import { bookingService } from './service';
import type { Hooks } from '../notifications';

export function registerBookings(app: Express, database: () => Firestore, guard: (role: Permission) => RequestHandler, hooks: Hooks) {
  const employee = guard('ownBookings');
  const base = '/api/v1/bookings';
  type Service = ReturnType<typeof bookingService>;

  function handler(run: (service: Service, req: Request) => Promise<unknown>, status = 200): RequestHandler {
    return async (req, res, next) => {
      try {
        const caller = res.locals.caller;
        const service = bookingService(database(), caller);
        const data = await run({
          ...service,
          async save(date, command) {
            const result = await service.save(date, command);
            await hooks.booking(caller, result);
            return result;
          },
          async bulk(request) {
            const result = await service.bulk(request);
            await hooks.bulk(caller, result.results);
            return result;
          }
        }, req);
        res.status(status).json({ success: true, data });
      } catch (error) {
        next(error);
      }
    };
  }

  app.get(base + '/me', employee, handler((service, req) => {
    const { from, to } = fields(req.query, ['from', 'to']);
    if (from !== undefined || to !== undefined) return service.list(dateRange(from, to));
    // Match the current My Orders window, including long-range future bookings.
    const now = Date.now();
    return service.list(Array.from({ length: 107 }, (_, i) => indiaDate(now + (i - 14) * 86400000)));
  }));
  app.get(base + '/me/:date', employee, handler((service, req) =>
    service.get(dateKey(req.params.date))));
  app.post(base, employee, handler((service, req) => {
    const input = fields(req.body, ['date', 'meals']);
    return service.save(dateKey(input.date), { kind: 'create', wanted: preferences(input.meals) });
  }, 201));
  app.patch(base + '/:date', employee, handler((service, req) => {
    const input = fields(req.body, ['meals', 'version']);
    return service.save(dateKey(req.params.date), {
      kind: 'edit', wanted: preferences(input.meals, true), version: version(input.version)
    });
  }));
  app.post(base + '/:date/cancel', employee, handler((service, req) => {
    const input = fields(req.body, ['version']);
    return service.save(dateKey(req.params.date), { kind: 'cancel', version: version(input.version) });
  }));
  app.post(base + '/bulk/preview', employee, handler((service, req) =>
    service.preview(bulkRequest(req.body, true))));
  app.post(base + '/bulk', employee, handler((service, req) =>
    service.bulk(bulkRequest(req.body, false))));
}
