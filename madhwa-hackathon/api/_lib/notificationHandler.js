// api/_lib/notificationHandler.js
/**
 * Shared wrapper for the push-notification Vercel Serverless Functions.
 * Mirrors the notification routes in server/devServer.js so push works in
 * production the same way it does locally.
 *
 * Files under api/_lib are not deployed as functions (underscore prefix).
 */

'use strict';

const { AppError } = require('../../server/core/userManager');

// Same-origin calls need no CORS; these cover local dev against production.
const ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:4173',
  'https://karmic-canteen.vercel.app',
  'https://karmic-canteen-web.vercel.app'
];

// One test notification per user per minute (per warm instance).
const RATE_LIMIT_MS = 60 * 1000;
const lastTestRequest = new Map();

function enforceNotificationRateLimit(uid) {
  const now = Date.now();
  const last = lastTestRequest.get(uid) || 0;
  if (now - last < RATE_LIMIT_MS) {
    throw new AppError(429, 'resource-exhausted', 'Too many notification requests. Please wait before retrying.');
  }
  lastTestRequest.set(uid, now);
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    throw new AppError(401, 'unauthenticated', 'Missing or malformed Authorization header. Bearer token required.');
  }
  return authHeader.slice(7).trim();
}

/**
 * Builds a Vercel handler.
 * @param {string} name - Route name for logs
 * @param {(idToken: string, body: object) => Promise<object>} run - Verifies the caller and sends
 */
function createNotificationHandler(name, run) {
  return async function handler(req, res) {
    setCorsHeaders(req, res);

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    if (req.method !== 'POST') {
      return res.status(405).json({
        success: false,
        error: { code: 'method-not-allowed', message: 'Only POST requests are accepted on this endpoint.' }
      });
    }

    try {
      const idToken = extractBearerToken(req);
      const result = await run(idToken, req.body || {});
      return res.status(200).json({ success: true, data: result });
    } catch (err) {
      const isAppError = err instanceof AppError;
      if (!isAppError) console.error(`[${name}] Unexpected error:`, err);
      return res.status(isAppError ? err.status || 500 : 500).json({
        success: false,
        error: {
          code: isAppError ? err.code || 'internal' : 'internal',
          message: isAppError ? err.message : 'An unexpected server error occurred.'
        }
      });
    }
  };
}

module.exports = { createNotificationHandler, enforceNotificationRateLimit };
