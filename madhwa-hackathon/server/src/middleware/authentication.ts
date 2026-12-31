import type { RequestHandler } from 'express';
import { authorize, bearerToken } from '../../core/identity';

type Provider = Parameters<typeof authorize>[0];
export type Caller = Awaited<ReturnType<Provider>>;
export type Permission = Parameters<typeof authorize>[1];

export function requirePermission(provider: Provider, permission: Permission): RequestHandler {
  const verify = authorize(provider, permission);
  return async (req, res, next) => {
    try {
      res.locals.caller = await verify(bearerToken(req.get('authorization')));
      next();
    } catch (error) {
      next(error);
    }
  };
}
