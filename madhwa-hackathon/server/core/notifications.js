'use strict';

const { AppError } = require('./identity');
const { delivery, reserve, empty } = require('./delivery');

const admins = ['admin', 'super_admin'];
const employees = ['employee', 'student'];
const duplicate = () => ({ ...empty(), deduplicated: true });
const label = (value, max, fallback) => typeof value === 'string' && value.trim()
  ? value.trim().slice(0, max) : fallback;

function dateOf(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new AppError(400, 'invalid-argument', 'Expected a valid meal date.');
  }
  return value;
}

function revision(snapshot) {
  return snapshot.exists ? snapshot.updateTime.seconds + '.' + snapshot.updateTime.nanoseconds : 'missing';
}

function notifications(admin, sleep) {
  const { send, audience } = delivery(admin, sleep);
  const db = () => admin.firestore();

  async function sendTestNotificationCore(uid, payload = {}) {
    const target = label(payload.targetUid, 128, uid);
    if (target.includes('/')) throw new AppError(400, 'invalid-argument', 'Invalid target.');
    await reserve(db(), uid, 'test', '', 1);
    return send([target], {
      title: label(payload.title, 100, 'Test Notification'),
      body: label(payload.body, 500, 'This is a test.'),
      data: { tag: 'test-' + target }
    });
  }

  async function sendEmployeeEventNotificationCore(caller, payload = {}) {
    const { uid } = caller;
    const date = dateOf(payload.date);
    const type = payload.type;
    if (type === 'deadline_reminder') {
      if ((await reserve(db(), uid, type, date, 1)).duplicate) return duplicate();
      const remaining = label(payload.timeRemaining, 60, 'a short time');
      return send([uid], {
        title: 'Meal Selection Deadline Approaching',
        body: `Deadline is in ${remaining}. Complete your meal selection for ${date} before it closes.`,
        data: { type, date, tag: 'deadline-reminder-' + date }
      });
    }
    if (!['meal_submitted', 'meal_cancelled'].includes(type)) {
      throw new AppError(400, 'invalid-argument', 'Unsupported employee event.');
    }
    // Legacy browser events and API mutations share the same committed booking revision.
    const snap = await db().doc('mealSelections/' + date + '/users/' + uid).get();
    const booking = snap.data();
    const cancelled = String(booking?.status).trim().toLowerCase() === 'cancelled';
    const chosen = ['breakfast', 'lunch', 'snacks', 'dinner'].filter(key =>
      booking?.[key] === true || (Array.isArray(booking?.[key]) && booking[key].length));
    if (!booking || cancelled !== (type === 'meal_cancelled') || (!cancelled && !chosen.length)) {
      throw new AppError(409, 'conflict', 'Booking does not match this event.');
    }
    if ((await reserve(db(), uid, 'booking', date + ':' + revision(snap), 30)).duplicate) return duplicate();
    const action = cancelled ? 'cancelled' : booking.modified ? 'updated' : 'submitted';
    const details = cancelled ? '' : ' (' + chosen.join(', ') + ')';
    const tag = type + '-' + uid + '-' + date;
    const employee = await send([uid], {
      title: 'Meal Booking', body: `Your booking for ${date}${details} was ${action}.`,
      data: { type, date, tag }
    });
    const kitchen = await send(await audience(admins), {
      title: 'Meal Booking', body: `${caller.name || caller.email} ${action} meals for ${date}${details}.`,
      data: { type: 'admin_' + type, date, tag, employeeUid: uid }
    });
    return combine(employee, kitchen);
  }

  async function sendBulkNotification(caller, dates) {
    if (!dates.length) return empty();
    // Unchanged dates never reach this hook. Two distinct edits can cover the same range.
    await reserve(db(), caller.uid, 'bulk', '', 5);
    const title = 'Bulk Meal Booking';
    const data = { type: 'bulk_booking', tag: 'bulk-' + caller.uid + '-' + dates[0] };
    const detail = dates.length === 1 ? dates[0] : dates.length + ' days from ' + dates[0] + ' to ' + dates.at(-1);
    return send([caller.uid, ...await audience(admins)], {
      title, body: `Bookings saved for ${detail}.`, data
    });
  }

  async function sendAdminEventNotificationCore(caller, payload = {}) {
    const type = payload.type;
    if (!['menu_published', 'menu_deleted', 'deadline_updated'].includes(type)) {
      throw new AppError(400, 'invalid-argument', 'Unsupported admin event.');
    }
    const deadline = type === 'deadline_updated';
    const date = deadline ? '' : dateOf(payload.date);
    const snap = await db().doc(deadline ? 'settings/deadline' : 'menus/' + date).get();
    if (snap.exists === (type === 'menu_deleted')) {
      throw new AppError(409, 'conflict', 'Menu or deadline does not match this event.');
    }
    if ((await reserve(db(), caller.uid, 'admin', type + date + revision(snap), 15)).duplicate) return duplicate();
    const data = { type, date, tag: type + '-' + date };
    if (deadline) {
      const time = ['deadlineHour', 'deadlineMinute'].map(key => String(snap.get(key)).padStart(2, '0')).join(':');
      return send(await audience(admins), {
        title: 'Meal Deadline Updated', body: 'The daily booking deadline is now ' + time + ' IST.', data
      });
    }
    if (type === 'menu_deleted') {
      return send(await audience(admins), {
        title: 'Meal Menu Deleted', body: 'The menu for ' + date + ' was deleted.', data
      });
    }
    const recipients = (await audience([...employees, ...admins])).filter(uid => uid !== caller.uid);
    return send(recipients, {
      title: 'New Meal Menu Published', body: 'The menu for ' + date + ' is now available.', data
    });
  }

  async function broadcastAnnouncement(id, title, body) {
    return send(await audience(employees), {
      title, body, data: { type: 'announcement', tag: 'announcement-' + id }
    });
  }

  return { sendTestNotificationCore, sendEmployeeEventNotificationCore, sendAdminEventNotificationCore,
    sendBulkNotification, broadcastAnnouncement };
}

function combine(a, b) {
  return { sentCount: a.sentCount + b.sentCount, failureCount: a.failureCount + b.failureCount,
    cleanedCount: a.cleanedCount + b.cleanedCount };
}

module.exports = { notifications };
