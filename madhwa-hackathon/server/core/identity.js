'use strict';

// Shared by the standalone server and Vercel, which runs the JS sources directly.
class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** @typedef {'employee' | 'admin' | 'super_admin'} Role */
/** @typedef {{uid: string, email: string, name: string, role: Role}} Identity */

const permissions = {
  session: ['employee', 'admin', 'super_admin'],
  accounts: ['super_admin'],
  manageStatus: ['admin', 'super_admin'],
  ownBookings: ['employee'],
  manageMenus: ['admin'],
  announcements: ['admin'],
  reports: ['admin'],
  participation: ['admin', 'super_admin'],
  adminNotifications: ['admin', 'super_admin'],
  employeeNotifications: ['employee']
};

function bearerToken(header) {
  const token = typeof header === 'string' && /^Bearer +([^\s,]+)$/i.exec(header)?.[1];
  if (!token) throw new AppError(401, 'unauthenticated', 'Bearer token required.');
  return token;
}

/** @param {typeof import('firebase-admin')} admin */
function firebaseIdentityProvider(admin) {
  /** @returns {Promise<Identity>} */
  return async function authenticate(token) {
    if (!token || typeof token !== 'string') {
      throw new AppError(401, 'unauthenticated', 'Bearer token required.');
    }
    let decoded;
    try {
      // checkRevoked also checks whether Firebase has disabled the user.
      decoded = await admin.auth().verifyIdToken(token, true);
    } catch (error) {
      if (['auth/internal-error', 'auth/invalid-credential', 'auth/insufficient-permission',
           'app/network-error', 'app/network-timeout'].includes(error?.code)) {
        throw new AppError(503, 'unavailable', 'Authentication temporarily unavailable.');
      }
      throw new AppError(401, 'unauthenticated', 'Invalid or expired authentication token.');
    }

    // Read on every request so a role change or deactivation takes effect without a new token.
    const profile = await admin.firestore().collection('users').doc(decoded.uid).get();
    if (profile.exists && (profile.get('disabled') === true || profile.get('status') === 'inactive')) {
      throw new AppError(403, 'permission-denied', 'Your account has been deactivated. Contact an administrator.');
    }
    const stored = profile.exists && profile.get('role');
    const role = stored === 'student' ? 'employee' : stored;
    if (!permissions.session.includes(role)) {
      throw new AppError(403, 'permission-denied', 'No supported role assigned.');
    }
    const email = decoded.email || profile.get('email') || '';
    return { uid: decoded.uid, email, role, name: profile.get('name') || decoded.name || email };
  };
}

/**
 * @param {(token: string) => Promise<Identity>} authenticate
 * @param {keyof typeof permissions} permission
 */
function authorize(authenticate, permission) {
  return async function verify(token) {
    const caller = await authenticate(token);
    if (!permissions[permission].includes(caller.role)) {
      throw new AppError(403, 'permission-denied', 'You do not have permission for this action.');
    }
    return caller;
  };
}

/** @param {Identity} caller */
function publicProfile({ uid, email, name, role }) {
  return { uid, email, name, role };
}

module.exports = { AppError, bearerToken, firebaseIdentityProvider, authorize, publicProfile };
