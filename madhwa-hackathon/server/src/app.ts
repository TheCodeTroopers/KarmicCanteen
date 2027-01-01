import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { publicProfile } from '../core/identity';
import { usersRequest } from '../core/users';
import { registerMenus } from './modules/menus';
import { registerBookings } from './modules/bookings/routes';
import { registerReports } from './modules/reports/routes';
import { notificationHooks, registerNotifications } from './modules/notifications';
import { requirePermission, type Caller, type Permission } from './middleware/authentication';
import type { Config } from './config';
import type * as Core from '../core/userManager';

type Services = typeof Core;
type Operation = (caller: Caller, body: Request['body']) => Promise<object>;
type Logger = (entry: Record<string, unknown>) => void;

function fail(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ success: false, error: { code, message } });
}

export function createApp(config: Config, core: Services, ready: () => Promise<boolean>,
                          log: Logger = entry => console.log(JSON.stringify(entry))) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const requestId = randomUUID();
    const start = Date.now();
    res.setHeader('X-Request-ID', requestId);
    res.setHeader('Cache-Control', 'no-store');
    res.on('finish', () => log({
      event: 'request', requestId, method: req.method, route: req.route?.path ?? 'unmatched',
      status: res.statusCode, durationMs: Date.now() - start
    }));
    next();
  });
  app.use(helmet());
  app.use(cors({
    origin: config.origins, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'], exposedHeaders: ['X-Request-ID']
  }));
  app.use(express.json({ limit: '1mb' }));

  app.get(['/api/health', '/api/v1/health'], (_req, res) => {
    res.json({ status: 'ok', service: 'karmic-canteen-server', port: config.port,
      timestamp: new Date().toISOString() });
  });
  app.get('/api/v1/ready', async (_req, res) => {
    try {
      if (await ready()) return res.json({ status: 'ready' });
    } catch {
      // Dependency errors must not expose credential or connection details.
    }
    res.status(503).json({ status: 'unavailable' });
  });

  const guard = (permission: Permission) => requirePermission(core.authenticate, permission);
  const hooks = notificationHooks(core, log);
  registerNotifications(app, core, guard, hooks);
  registerMenus(app, () => core.admin.firestore(), guard, hooks);
  registerBookings(app, () => core.admin.firestore(), guard, hooks);
  registerReports(app, () => core.admin.firestore(), guard);
  app.get('/api/v1/auth/me', guard('session'), (_req, res) => {
    res.json({ success: true, data: publicProfile(res.locals.caller) });
  });
  app.get('/api/v1/auth/session', guard('session'), (_req, res) => {
    res.json({ success: true, data: { valid: true } });
  });

  app.all('/api/v1/users/:uid?', guard('accounts'), async (req, res, next) => {
    try {
      const { status, data } = await usersRequest(core, res.locals.caller, req, req.params.uid);
      res.status(status).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  });

  function post(path: string, permission: Permission, operation: Operation, status = 200) {
    app.post(path, guard(permission), async (req, res, next) => {
      try {
        const data = await operation(res.locals.caller, req.body ?? {});
        // Preserve Express's data envelope and the fields used by Vercel clients.
        const fields = path === '/api/admin/bulk-create-users' ? data : {
          ...('uid' in data ? { uid: data.uid } : {}),
          ...('message' in data ? { message: data.message } : {})
        };
        res.status(status).json({ ...fields, success: true, data });
      } catch (error) {
        next(error);
      }
    });
    app.all(path, (_req, res) => {
      res.set('Allow', 'POST, OPTIONS');
      fail(res, 405, 'method-not-allowed', 'Only POST requests are accepted.');
    });
  }

  post('/api/admin/create-user', 'accounts', core.createUserAccountCore, 201);
  post('/api/admin/delete-user', 'accounts', (caller, body) => core.deleteUserAccountCore(caller, body.uid));
  post('/api/admin/update-user', 'accounts', (caller, { uid, ...changes }) =>
    core.updateUserAccountCore(caller, uid, changes));
  post('/api/admin/set-user-status', 'manageStatus', (caller, body) =>
    core.setUserStatusCore(caller, body.uid, body.disabled));
  post('/api/admin/bulk-create-users', 'accounts', (caller, body) =>
    core.bulkCreateUserAccountsCore(caller, body.employees ?? body));

  post('/api/admin/send-test-notification', 'adminNotifications', async ({ uid }, body) => {
    return core.sendTestNotificationCore(uid, body);
  });
  post('/api/employee/send-test-notification', 'employeeNotifications', async ({ uid }, { title, body }) => {
    return core.sendTestNotificationCore(uid, { title, body });
  });
  post('/api/notifications/employee-event', 'employeeNotifications', (caller, body) =>
    core.sendEmployeeEventNotificationCore(caller, body));
  post('/api/notifications/admin-event', 'adminNotifications', (caller, body) =>
    core.sendAdminEventNotificationCore(caller, body));

  app.use((_req, res) => fail(res, 404, 'not-found', 'Unknown endpoint.'));
  const handleError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 401) res.set('WWW-Authenticate', 'Bearer');
    if (error instanceof core.AppError && (error.status < 500 || error.status === 503)) {
      return fail(res, error.status, error.code, error.message);
    }
    if (error.type === 'entity.too.large') return fail(res, 413, 'invalid-argument', 'Request too large.');
    if (error.type === 'entity.parse.failed') return fail(res, 400, 'invalid-argument', 'Invalid JSON.');
    if (error.status === 415) return fail(res, 415, 'invalid-argument', 'Unsupported encoding.');
    fail(res, 500, 'internal', 'An unexpected server error occurred.');
  };
  app.use(handleError);
  return app;
}
