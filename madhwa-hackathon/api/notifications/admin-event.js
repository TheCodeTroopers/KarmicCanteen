// api/notifications/admin-event.js
/**
 * Vercel Serverless Function — POST /api/notifications/admin-event
 * Admin events (menu published / deleted, deadline updated). Publishing a
 * menu notifies the employees.
 * Matches the route in server/devServer.js.
 */

'use strict';

const { assertAdmin, sendAdminEventNotificationCore } = require('../../server/core/userManager');
const { createNotificationHandler } = require('../_lib/notificationHandler');

module.exports = createNotificationHandler('notifications/admin-event', async (idToken, body) => {
  const caller = await assertAdmin(idToken);
  return sendAdminEventNotificationCore(caller, body);
});
