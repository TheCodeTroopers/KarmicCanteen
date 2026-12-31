// server/core/userManager.js
/**
 * Core User Management Engine for Karmic Canteen.
 *
 * Reusable backend module for managing employees and admins with Firebase Admin SDK.
 * Compatible with:
 *   1. Local development Node.js server (₹0 Spark)
 *   2. Vercel Serverless Functions (/api/admin/*)
 *   3. Firebase Cloud Functions (Blaze plan production)
 *   4. Company on-premise Docker / Express containers
 */

const admin = require('firebase-admin');
const crypto = require('crypto');

const FIREBASE_WEB_API_KEY = process.env.FIREBASE_WEB_API_KEY || process.env.VITE_FIREBASE_API_KEY;

/**
 * Generates a unique, cryptographically secure random password.
 * High entropy: 24 characters with uppercase, lowercase, numbers, and symbols.
 */
function generateSecureRandomPassword(length = 24) {
  const charset = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_+-=[]{}';
  const randomBytes = crypto.randomBytes(length);
  let password = '';
  for (let i = 0; i < length; i++) {
    password += charset[randomBytes[i] % charset.length];
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/[0-9]/.test(password) || !/[!@#$%^&*()_+\-=[\]{}]/.test(password)) {
    return generateSecureRandomPassword(length);
  }
  return password;
}

/**
 * Dispatches a password setup/reset email to the user via Firebase Identity Toolkit.
 * This triggers Firebase's built-in email template with a secure out-of-band link.
 *
 * @param {string} email
 * @returns {Promise<{ success: boolean }>}
 */
async function sendFirebasePasswordResetEmail(email) {
  if (!FIREBASE_WEB_API_KEY) throw new Error('Missing FIREBASE_WEB_API_KEY');
  const url = `https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key=${FIREBASE_WEB_API_KEY}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      requestType: 'PASSWORD_RESET',
      email: email
    })
  });

  const data = await response.json();
  if (!response.ok) {
    const errorMsg = data?.error?.message || 'Failed to dispatch password setup email via Identity Toolkit';
    throw new Error(errorMsg);
  }

  return { success: true };
}

function initAdmin() {
  if (admin.apps.length > 0) {
    return admin.app();
  }

  // 1. Service account JSON via environment variable
  if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
    try {
      const rawKey = process.env.FIREBASE_SERVICE_ACCOUNT_KEY.trim();
      // Handle base64 encoded or direct JSON string
      const serviceAccount = rawKey.startsWith('{')
        ? JSON.parse(rawKey)
        : JSON.parse(Buffer.from(rawKey, 'base64').toString('utf8'));

      return admin.initializeApp({
        credential: admin.credential.cert(serviceAccount)
      });
    } catch {
      throw new Error('Invalid FIREBASE_SERVICE_ACCOUNT_KEY');
    }
  }

  // Otherwise use application default credentials and the configured project.
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.GCLOUD_PROJECT;
  return admin.initializeApp(projectId ? { projectId } : undefined);
}

// Ensure initialization
initAdmin();

// Constants matching existing rules & schema
const { AppError, firebaseIdentityProvider, authorize } = require('./identity');
const authenticate = firebaseIdentityProvider(admin);
const assertSuperAdmin = authorize(authenticate, 'accounts');
const assertAdmin = authorize(authenticate, 'adminNotifications');
const assertEmployee = authorize(authenticate, 'employeeNotifications');
const { accountService } = require('./accounts');

module.exports = {
  admin,
  AppError,
  authenticate,
  assertSuperAdmin,
  ...accountService(admin, generateSecureRandomPassword, sendFirebasePasswordResetEmail),
  generateSecureRandomPassword,
  sendFirebasePasswordResetEmail,
  ...require('./notifications').notifications(admin),
  assertAdmin,
  assertEmployee,
};
