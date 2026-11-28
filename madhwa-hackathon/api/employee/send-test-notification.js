// api/employee/send-test-notification.js
/**
 * Vercel Serverless Function — POST /api/employee/send-test-notification
 * Lets an employee send a test push notification to their own devices only.
 * Matches the route in server/devServer.js.
 */

'use strict';

const { assertEmployee, sendTestNotificationCore } = require('../../server/core/userManager');
const { createNotificationHandler, enforceNotificationRateLimit } = require('../_lib/notificationHandler');

module.exports = createNotificationHandler('employee/send-test-notification', async (idToken, body) => {
  const { uid } = await assertEmployee(idToken);
  enforceNotificationRateLimit(uid);
  // Ignore any targetUid so employees can only notify themselves
  return sendTestNotificationCore(uid, { title: body.title, body: body.body });
});
