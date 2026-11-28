// api/admin/send-test-notification.js
/**
 * Vercel Serverless Function — POST /api/admin/send-test-notification
 * Lets an admin send a test push notification (to themselves or a target user).
 * Matches the route in server/devServer.js.
 */

'use strict';

const { assertAdmin, sendTestNotificationCore } = require('../../server/core/userManager');
const { createNotificationHandler, enforceNotificationRateLimit } = require('../_lib/notificationHandler');

module.exports = createNotificationHandler('admin/send-test-notification', async (idToken, body) => {
  const { uid } = await assertAdmin(idToken);
  enforceNotificationRateLimit(uid);
  return sendTestNotificationCore(uid, body);
});
