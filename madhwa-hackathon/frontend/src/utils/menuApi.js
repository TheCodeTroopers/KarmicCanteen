import { api, apiEnabled } from './api';
import { cacheDocument, getCachedDocument } from './indexedDbCache';

export const menuApiEnabled = apiEnabled('MENUS');

export async function datedMenus(signal) {
  const rows = [];
  let after;
  do {
    const page = await api('/menus/dated' + (after ? '?after=' + after : ''), { signal });
    rows.push(...page.menus);
    if (page.nextCursor && page.nextCursor <= (after || '')) throw new Error('Invalid menu page.');
    after = page.nextCursor;
  } while (after);
  return rows;
}

export async function menuSnapshot(signal) {
  const key = 'api:menuSnapshot';
  try {
    const [menus, defaults, settings] = await Promise.all([
      datedMenus(signal), api('/default-menus', { signal }), api('/settings', { signal })
    ]);
    const snapshot = { menus, defaults, settings };
    if (!signal.aborted) await cacheDocument(key, snapshot);
    return { ...snapshot, offline: false };
  } catch (error) {
    if (!['network', 'timeout'].includes(error.code)) throw error;
    const cached = await getCachedDocument(key);
    if (!cached) throw error;
    return { ...cached, offline: true };
  }
}
