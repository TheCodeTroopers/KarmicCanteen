'use strict';

const { AppError, bearerToken } = require('../../server/core/identity');
const { usersRequest } = require('../../server/core/users');
const core = require('../../server/core/userManager');

module.exports = function usersHandler(member) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const caller = await core.assertSuperAdmin(bearerToken(req.headers.authorization));
      const uid = member ? req.query.uid : undefined;
      if (member && !uid) throw new AppError(400, 'invalid-argument', 'Missing user ID.');
      const { status, data } = await usersRequest(core, caller, req, uid);
      return res.status(status).json({ success: true, data });
    } catch (err) {
      if (err instanceof AppError && (err.status < 500 || err.status === 503)) {
        if (err.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        return res.status(err.status).json({ success: false, error: { code: err.code, message: err.message } });
      }
      return res.status(500).json({ success: false, error: { code: 'internal', message: 'User operation failed.' } });
    }
  };
};
