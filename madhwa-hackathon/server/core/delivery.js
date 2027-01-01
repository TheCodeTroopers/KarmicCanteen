'use strict';

const { createHash } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { AppError } = require('./identity');

const invalidTokens = new Set([
  'messaging/registration-token-not-registered', 'messaging/invalid-registration-token'
]);
const transient = new Set(['messaging/server-unavailable', 'messaging/internal-error']);
const hash = value => createHash('sha256').update(value).digest('hex');
const empty = () => ({ sentCount: 0, failureCount: 0, cleanedCount: 0 });

// One bounded document per principal and action, shared by Express and Vercel.
// A claim precedes delivery. Never replay an ambiguous transport failure.
async function reserve(db, uid, action, key, limit, write) {
  const ref = db.doc('notificationLimits/' + hash(JSON.stringify([uid, action])));
  return db.runTransaction(async tx => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const recent = (snap.get('recent') || []).filter(entry => entry.at > now - 60000);
    const id = key && hash(key);
    const previous = id && recent.find(entry => entry.id === id);
    if (previous) return { duplicate: true, result: previous.result };
    if (recent.length >= limit) {
      throw new AppError(429, 'resource-exhausted', 'Please wait before retrying.');
    }
    const result = write ? write(tx) : null;
    tx.set(ref, { recent: [...recent, { id, at: now, result }] });
    return { duplicate: false, result };
  });
}

function delivery(admin, sleep = wait) {
  async function send(uids, { title, body, data }) {
    const db = admin.firestore();
    const unique = [...new Set(uids)];
    const tokens = new Map();
    for (let i = 0; i < unique.length; i += 20) {
      await Promise.all(unique.slice(i, i + 20).map(async uid => {
        const snap = await db.collection('users').doc(uid).collection('fcmTokens').get();
        for (const doc of snap.docs) {
          const token = doc.get('token');
          if (typeof token !== 'string' || !token) continue;
          if (!tokens.has(token)) tokens.set(token, []);
          tokens.get(token).push(doc.ref);
        }
      }));
    }
    const counts = empty();
    const all = [...tokens.keys()];
    for (let i = 0; i < all.length; i += 500) {
      let pending = all.slice(i, i + 500);
      for (let attempt = 0; pending.length; attempt++) {
        // The web worker displays data messages. A notification payload would also auto-display.
        let responses;
        try {
          ({ responses } = await admin.messaging().sendEachForMulticast({
            tokens: pending, data: { ...data, title, body }
          }));
        } catch {
          counts.failureCount += pending.length;
          break;
        }
        const retry = [];
        const stale = [];
        for (const [index, response] of responses.entries()) {
          const token = pending[index];
          const code = response.error?.code;
          if (response.success) counts.sentCount++;
          else if (transient.has(code) && attempt < 2) retry.push(token);
          else {
            counts.failureCount++;
            if (invalidTokens.has(code)) {
              for (const ref of tokens.get(token)) stale.push({ ref, token });
            }
          }
        }
        // Token refresh may have replaced an invalid token while FCM was sending.
        for (let n = 0; n < stale.length; n += 20) {
          await Promise.all(stale.slice(n, n + 20).map(async ({ ref, token }) => {
            const removed = await db.runTransaction(async tx => {
              if ((await tx.get(ref)).get('token') !== token) return false;
              tx.delete(ref);
              return true;
            });
            if (removed) counts.cleanedCount++;
          }));
        }
        pending = retry;
        if (pending.length) await sleep(1000 * 2 ** attempt);
      }
    }
    return counts;
  }

  async function audience(roles) {
    const snap = await admin.firestore().collection('users').where('role', 'in', roles).select().get();
    return snap.docs.map(doc => doc.id);
  }

  return { send, audience };
}

module.exports = { delivery, reserve, empty };
