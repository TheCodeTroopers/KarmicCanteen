// api/notifications/employee-event.js
/**
 * Vercel Serverless Function — POST /api/notifications/employee-event
 * Employee events (meal submitted / cancelled, deadline reminder). Booking
 * and cancellation events notify the admins.
 * Matches the route in server/devServer.js.
 */

'use strict';

const { assertEmployee, sendEmployeeEventNotificationCore } = require('../../server/core/userManager');
const { createNotificationHandler } = require('../_lib/notificationHandler');

module.exports = createNotificationHandler('notifications/employee-event', async (idToken, body) => {
  const caller = await assertEmployee(idToken);
  return sendEmployeeEventNotificationCore(caller, body);
});
