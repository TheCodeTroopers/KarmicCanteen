'use strict';

const { AppError, bearerToken, authorize } = require('../../server/core/identity');
const core = require('../../server/core/userManager');

const assertCanManageStatus = authorize(core.authenticate, 'manageStatus');

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS');
    return res.status(405).json({ success: false, error: { code: 'method-not-allowed', message: 'Only POST requests are accepted.' } });
  }
  try {
    const caller = await assertCanManageStatus(bearerToken(req.headers.authorization));
    const { uid, disabled } = req.body || {};
    const data = await core.setUserStatusCore(caller, uid, disabled);
    return res.status(200).json({ success: true, uid: data.uid, message: data.message, data });
  } catch (err) {
    if (err instanceof AppError && (err.status < 500 || err.status === 503)) {
      if (err.status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
      return res.status(err.status).json({ success: false, error: { code: err.code, message: err.message } });
    }
    return res.status(500).json({ success: false, error: { code: 'internal', message: 'An unexpected server error occurred.' } });
  }
};
