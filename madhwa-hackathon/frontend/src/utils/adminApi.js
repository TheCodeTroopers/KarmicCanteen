import { api, apiEnabled, request, getAdminApiBaseUrl } from './api';

export { getAdminApiBaseUrl };
const post = (path, body) => request('/api/' + path, { method: 'POST', body, timeout: 60000 });

const users = apiEnabled('USERS');

export async function listUsers(signal) {
  const rows = [];
  const cursors = new Set();
  let after;
  do {
    const path = '/users?limit=100' + (after ? '&after=' + encodeURIComponent(after) : '');
    const page = await api(path, { signal });
    for (const user of page.users) rows.push({ ...user, id: user.uid });
    after = page.nextCursor;
    if (after && cursors.has(after)) throw new Error('The directory returned a repeated page.');
    cursors.add(after);
  } while (after);
  return rows;
}

export const createUser = payload => users
  ? api('/users', { method: 'POST', body: payload, timeout: 60000 })
  : post('admin/create-user', payload);

export async function deleteUser(payload) {
  const uid = typeof payload === 'string' ? payload : payload?.uid;
  if (!uid) throw new Error('User ID (uid) is required to delete an account.');
  return users ? api('/users/' + encodeURIComponent(uid), { method: 'DELETE', timeout: 60000 })
    : post('admin/delete-user', { uid });
}

export async function updateUser(payload) {
  if (!payload?.uid) throw new Error('User ID (uid) is required to update an account.');
  if (!users) return post('admin/update-user', payload);
  const { uid, ...body } = payload;
  return api('/users/' + encodeURIComponent(uid), { method: 'PATCH', body, timeout: 60000 });
}

export async function setUserStatus({ uid, disabled }) {
  if (!uid) throw new Error('User ID (uid) is required.');
  if (typeof disabled !== 'boolean') throw new Error('A boolean disabled flag is required.');
  return post('admin/set-user-status', { uid, disabled });
}

export async function bulkCreateUsers(employees) {
  if (!Array.isArray(employees) || !employees.length) throw new Error('At least one employee record is required.');
  if (users) return api('/users/bulk', { method: 'POST', body: { employees }, timeout: 180000 });
  const result = await request('/api/admin/bulk-create-users', {
    method: 'POST', body: { employees }, timeout: 180000
  });
  return result.data || result;
}

export const sendTestNotification = payload => apiEnabled('DEVICES') && !payload?.targetUid
  ? api('/notifications/test', { method: 'POST', body: payload })
  : post('admin/send-test-notification', payload);
export const sendEmployeeTestNotification = ({ title, body } = {}) =>
  apiEnabled('DEVICES') ? api('/notifications/test', { method: 'POST', body: { title, body } })
    : post('employee/send-test-notification', { title, body });
export const sendEmployeeEventNotification = payload => post('notifications/employee-event', payload);
export const sendAdminEventNotification = payload => post('notifications/admin-event', payload);

export default { createUser, deleteUser, updateUser, setUserStatus, bulkCreateUsers, getAdminApiBaseUrl };
