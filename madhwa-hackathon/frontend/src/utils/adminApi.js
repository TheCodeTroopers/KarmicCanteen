import { api, apiEnabled, request, getAdminApiBaseUrl } from './api';

export { getAdminApiBaseUrl };
const post = (path, body) => request('/api/' + path, { method: 'POST', body, timeout: 60000 });

export const createUser = payload => post('admin/create-user', payload);

export async function deleteUser(payload) {
  const uid = typeof payload === 'string' ? payload : payload?.uid;
  if (!uid) throw new Error('User ID (uid) is required to delete an account.');
  return post('admin/delete-user', { uid });
}

export async function updateUser(payload) {
  if (!payload?.uid) throw new Error('User ID (uid) is required to update an account.');
  return post('admin/update-user', payload);
}

export async function bulkCreateUsers(employees) {
  if (!Array.isArray(employees) || !employees.length) throw new Error('At least one employee record is required.');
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

export default { createUser, deleteUser, updateUser, bulkCreateUsers, getAdminApiBaseUrl };
