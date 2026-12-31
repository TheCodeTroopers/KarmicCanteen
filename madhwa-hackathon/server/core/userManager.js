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


const recentNotificationEvents = new Map();
function isDuplicateEvent(key, windowMs = 10000) {
  if (!key) return false;
  const now = Date.now();
  const last = recentNotificationEvents.get(key);
  if (last && now - last < windowMs) {
    return true;
  }
  recentNotificationEvents.set(key, now);
  if (recentNotificationEvents.size > 500) {
    for (const [k, ts] of recentNotificationEvents.entries()) {
      if (now - ts >= windowMs) recentNotificationEvents.delete(k);
    }
  }
  return false;
}

/**
 * Shared FCM multicast sender with batching and invalid-token cleanup.
 */
async function sendFcmToTokenDocs(tokenDocs, { title, body, data = {} }) {
  if (!tokenDocs || tokenDocs.length === 0) {
    return { sentCount: 0, failureCount: 0, cleanedCount: 0 };
  }

  let sentCount = 0;
  let failureCount = 0;
  let cleanedCount = 0;
  const BATCH_SIZE = 500;

  // Ensure all data values are strings as required by FCM
  const stringData = {};
  Object.entries(data || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null) {
      stringData[k] = String(v);
    }
  });

  for (let i = 0; i < tokenDocs.length; i += BATCH_SIZE) {
    const batchDocs = tokenDocs.slice(i, i + BATCH_SIZE);
    const batchTokens = batchDocs.map((d) => d.token);

    const response = await admin.messaging().sendEachForMulticast({
      tokens: batchTokens,
      notification: { title, body },
      data: stringData
    });

    sentCount += response.successCount;
    failureCount += response.failureCount;

    const batch = admin.firestore().batch();
    let hasDeletions = false;
    response.responses.forEach((resp, idx) => {
      if (!resp.success) {
        const errCode = resp.error?.code;
        if (
          errCode === 'messaging/registration-token-not-registered' ||
          errCode === 'messaging/invalid-registration-token'
        ) {
          batch.delete(batchDocs[idx].ref);
          cleanedCount++;
          hasDeletions = true;
        }
      }
    });
    if (hasDeletions) {
      await batch.commit();
    }
  }

  return { sentCount, failureCount, cleanedCount };
}

/**
 * Collects unique FCM token docs for a list of user UIDs and sends a notification.
 */
async function sendNotificationToUsers(uids, message) {
  const uniqueUids = [...new Set((uids || []).filter(Boolean))];
  if (uniqueUids.length === 0) {
    return { sentCount: 0, failureCount: 0, cleanedCount: 0 };
  }

  const tokenDocs = [];
  const seenTokens = new Set();

  await Promise.all(
    uniqueUids.map(async (uid) => {
      const snap = await admin.firestore()
        .collection('users')
        .doc(uid)
        .collection('fcmTokens')
        .get();

      snap.forEach((doc) => {
        const token = doc.get('token');
        if (typeof token === 'string' && token && !seenTokens.has(token)) {
          seenTokens.add(token);
          tokenDocs.push({ ref: doc.ref, token });
        }
      });
    })
  );

  return sendFcmToTokenDocs(tokenDocs, message);
}

/**
 * Queries Firestore `users` for UIDs matching any of the provided roles.
 */
async function getUserUidsByRoles(roles) {
  const snap = await admin.firestore()
    .collection('users')
    .where('role', 'in', roles)
    .get();
  return snap.docs.map((d) => d.id);
}

/**
 * Core logic for sending a test FCM push notification.
 * Returns { sentCount, failureCount, cleanedCount }.
 */
async function sendTestNotificationCore(requesterUid, payload = {}) {
  const targetUid = typeof payload.targetUid === 'string' && payload.targetUid.trim() !== ''
    ? payload.targetUid.trim()
    : requesterUid;
  const title = typeof payload.title === 'string' && payload.title.trim() !== ''
    ? payload.title.trim().substring(0, 100)
    : 'Test Notification';
  const body = typeof payload.body === 'string' && payload.body.trim() !== ''
    ? payload.body.trim().substring(0, 500)
    : 'This is a test.';

  return sendNotificationToUsers([targetUid], {
    title,
    body,
    data: { tag: `test-${targetUid}` }
  });
}

/**
 * Handles employee-triggered notification events:
 *  - 'meal_submitted': confirms to the employee and notifies admins
 *  - 'deadline_reminder': notifies the employee about upcoming deadline
 *  - 'meal_cancelled': notifies admins that an employee cancelled a booking
 */
async function sendEmployeeEventNotificationCore(caller, payload = {}) {
  const type = typeof payload.type === 'string' ? payload.type.trim() : '';
  const date = typeof payload.date === 'string' ? payload.date.trim() : '';

  if (type === 'meal_submitted') {
    const dedupKey = `meal_submitted:${caller.uid}:${date}:${JSON.stringify(payload.meals || [])}`;
    if (isDuplicateEvent(dedupKey, 5000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const mealsList = Array.isArray(payload.meals) && payload.meals.length > 0
      ? payload.meals.join(', ')
      : 'your selected meals';

    const employeeResult = await sendNotificationToUsers([caller.uid], {
      title: 'Meal Selection Submitted',
      body: `Your meal selection for ${date || 'tomorrow'} (${mealsList}) has been saved.`,
      data: { type: 'meal_submitted', date, tag: `meal-submitted-${caller.uid}-${date}` }
    });

    const adminUids = await getUserUidsByRoles(['admin', 'super_admin']);
    const adminResult = await sendNotificationToUsers(adminUids, {
      title: 'New Meal Selection',
      body: `${caller.name || caller.email} submitted meal preferences for ${date || 'tomorrow'}.`,
      data: { type: 'admin_meal_submitted', date, employeeUid: caller.uid, tag: `admin-meal-${caller.uid}-${date}` }
    });

    return {
      sentCount: employeeResult.sentCount + adminResult.sentCount,
      failureCount: employeeResult.failureCount + adminResult.failureCount,
      cleanedCount: employeeResult.cleanedCount + adminResult.cleanedCount
    };
  }

  if (type === 'deadline_reminder') {
    const dedupKey = `deadline_reminder:${caller.uid}:${date}`;
    if (isDuplicateEvent(dedupKey, 60000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const timeRemaining = typeof payload.timeRemaining === 'string' && payload.timeRemaining.trim()
      ? payload.timeRemaining.trim()
      : 'soon';

    return sendNotificationToUsers([caller.uid], {
      title: 'Meal Selection Deadline Approaching',
      body: `Deadline is in ${timeRemaining}. Complete your meal selection for ${date || 'tomorrow'} before it closes.`,
      data: { type: 'deadline_reminder', date, tag: `deadline-reminder-${caller.uid}-${date}` }
    });
  }

  if (type === 'meal_cancelled') {
    const dedupKey = `meal_cancelled:${caller.uid}:${date}`;
    if (isDuplicateEvent(dedupKey, 5000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const mealsList = Array.isArray(payload.meals) && payload.meals.length > 0
      ? ` (${payload.meals.filter((m) => typeof m === 'string').join(', ')})`
      : '';

    // Only admins are told: the kitchen needs to know to prepare less
    const adminUids = await getUserUidsByRoles(['admin', 'super_admin']);
    return sendNotificationToUsers(adminUids, {
      title: 'Meal Booking Cancelled',
      body: `${caller.name || caller.email} cancelled their meals for ${date || 'tomorrow'}${mealsList}.`,
      data: { type: 'admin_meal_cancelled', date, employeeUid: caller.uid, tag: `admin-meal-cancel-${caller.uid}-${date}` }
    });
  }

  throw new AppError(400, 'invalid-argument', 'Unsupported employee notification event type.');
}

/**
 * Handles admin-triggered notification events:
 *  - 'menu_published': notifies all employees + admins
 *  - 'menu_deleted': notifies admins
 *  - 'deadline_updated': notifies admins
 */
async function sendAdminEventNotificationCore(caller, payload = {}) {
  const type = typeof payload.type === 'string' ? payload.type.trim() : '';
  const date = typeof payload.date === 'string' ? payload.date.trim() : '';
  const dateLabel = typeof payload.dateLabel === 'string' && payload.dateLabel.trim()
    ? payload.dateLabel.trim()
    : date;

  if (type === 'menu_published') {
    const dedupKey = `menu_published:${date}`;
    if (isDuplicateEvent(dedupKey, 10000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const employeeUids = await getUserUidsByRoles(['employee', 'student']);
    const employeeResult = await sendNotificationToUsers(employeeUids, {
      title: 'New Meal Menu Published',
      body: `The menu for ${dateLabel || 'upcoming meals'} is now available. Submit your meal selection before the deadline!`,
      data: { type: 'menu_published', date, tag: `menu-published-${date}` }
    });

    const adminUids = (await getUserUidsByRoles(['admin', 'super_admin'])).filter(
      (id) => id !== caller.uid
    );
    const adminResult = await sendNotificationToUsers(adminUids, {
      title: 'Menu Published',
      body: `${caller.email} published the meal menu for ${dateLabel || date}.`,
      data: { type: 'admin_menu_published', date, tag: `admin-menu-published-${date}` }
    });

    return {
      sentCount: employeeResult.sentCount + adminResult.sentCount,
      failureCount: employeeResult.failureCount + adminResult.failureCount,
      cleanedCount: employeeResult.cleanedCount + adminResult.cleanedCount
    };
  }

  if (type === 'menu_deleted') {
    const dedupKey = `menu_deleted:${date}`;
    if (isDuplicateEvent(dedupKey, 10000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const adminUids = await getUserUidsByRoles(['admin', 'super_admin']);
    return sendNotificationToUsers(adminUids, {
      title: 'Meal Menu Deleted',
      body: `The meal menu for ${dateLabel || date} was deleted by ${caller.email}.`,
      data: { type: 'menu_deleted', date, tag: `menu-deleted-${date}` }
    });
  }

  if (type === 'deadline_updated') {
    const timeLabel = typeof payload.timeLabel === 'string' ? payload.timeLabel.trim() : '';
    const dedupKey = `deadline_updated:${timeLabel}`;
    if (isDuplicateEvent(dedupKey, 10000)) {
      return { deduplicated: true, sentCount: 0, failureCount: 0, cleanedCount: 0 };
    }

    const adminUids = await getUserUidsByRoles(['admin', 'super_admin']);
    return sendNotificationToUsers(adminUids, {
      title: 'Meal Deadline Updated',
      body: `Daily meal selection deadline was updated to ${timeLabel || 'a new time'} by ${caller.email}.`,
      data: { type: 'deadline_updated', tag: `deadline-updated-${timeLabel}` }
    });
  }

  throw new AppError(400, 'invalid-argument', 'Unsupported admin notification event type.');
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
  sendTestNotificationCore,
  sendEmployeeEventNotificationCore,
  sendAdminEventNotificationCore,
  assertAdmin,
  assertEmployee,
};
