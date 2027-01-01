'use strict';

const { AppError, authorize, bearerToken, publicProfile } = require('../../server/core/identity');
const { authenticate } = require('../../server/core/userManager');
const verify = authorize(authenticate, 'session');

module.exports = function identityHandler(endpoint) {
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      return res.status(405).json({ success: false, error: { code: 'method-not-allowed', message: 'GET required.' } });
    }
    try {
      const caller = await verify(bearerToken(req.headers.authorization));
      const data = endpoint === 'me' ? publicProfile(caller) : { valid: true };
      return res.status(200).json({ success: true, data });
    } catch (err) {
      if (err instanceof AppError) {
        if (err.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
        return res.status(err.status).json({ success: false, error: { code: err.code, message: err.message } });
      }
      return res.status(500).json({ success: false, error: { code: 'internal', message: 'An unexpected server error occurred.' } });
    }
  };
};
