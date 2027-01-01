import { MEAL_KEYS } from './mealSelectionUtils.js';

const cacheKey = (uid, date) => 'apiBookings:' + date + ':users:' + uid;
const document = row => ({ ...row, ...row.meals, ...row.items });

export function previewPlan({ results, versions }) {
  const plan = { toBook: [], sundays: [], closed: [], alreadyBooked: [], noMenu: [], partial: [], versions };
  for (const row of results) {
    if (row.outcome === 'ready') {
      plan.toBook.push({ ...row, isModified: row.replacing });
      if (row.missing.length) plan.partial.push(row.date);
    } else {
      const group = row.outcome === 'sunday' ? 'sundays' : row.outcome;
      if (!['sundays', 'closed', 'alreadyBooked', 'noMenu'].includes(group)) throw new Error('Unexpected preview result.');
      plan[group].push(row.date);
    }
  }
  return plan;
}

export function bookingClient(api, cache, currentUid) {
  function check(uid) {
    if (!uid || uid !== currentUid()) throw new Error('Account changed. Reload your bookings.');
  }

  // Split requests at the server's 92-day inclusive limit. Cache only the requested dates.
  async function read(uid, dates, signal) {
    check(uid);
    const sorted = [...new Set(dates)].sort();
    const byDate = new Map();
    let offline = false;
    for (let start = 0; start < sorted.length;) {
      const from = sorted[start];
      let end = start;
      while (end + 1 < sorted.length && Date.parse(sorted[end + 1]) - Date.parse(from) < 92 * 86400000) end++;
      const chunk = sorted.slice(start, end + 1);
      try {
        check(uid);
        const rows = await api('/bookings/me?from=' + from + '&to=' + sorted[end], { signal });
        check(uid);
        const saved = new Map(rows.map(row => [row.date, document(row)]));
        await Promise.all(chunk.map(date => {
          const value = saved.get(date);
          if (value) byDate.set(date, value);
          return value ? cache.put(cacheKey(uid, date), value) : cache.remove(cacheKey(uid, date));
        }));
      } catch (err) {
        if (!['network', 'timeout'].includes(err.code)) throw err;
        offline = true;
        await Promise.all(chunk.map(async date => {
          const value = await cache.get(cacheKey(uid, date));
          if (value) byDate.set(date, value);
        }));
      }
      start = end + 1;
    }
    check(uid);
    return date => ({ data: byDate.get(date), exists: byDate.has(date), fromCache: offline });
  }

  async function save(uid, date, value, previous) {
    check(uid);
    const cancel = value.status === 'cancelled';
    const edit = previous && previous.status !== 'cancelled';
    const version = previous?.version;
    if ((cancel || edit) && !version) throw new Error('Refresh the booking before changing it.');
    const meals = Object.fromEntries(MEAL_KEYS.map(key => [key, value[key] === true]));
    const path = cancel ? '/' + date + '/cancel' : edit ? '/' + date : '';
    await api('/bookings' + path, {
      method: !cancel && edit ? 'PATCH' : 'POST', timeout: 60000,
      body: cancel ? { version } : edit ? { version, meals } : { date, meals }
    });
    // Never repeat a committed write if the separate version refresh fails.
    check(uid);
    await cache.remove(cacheKey(uid, date));
    try {
      const fresh = document(await api('/bookings/me/' + date));
      check(uid);
      await cache.put(cacheKey(uid, date), fresh);
      return fresh;
    } catch {
      check(uid);
      return { ...value, version: null };
    }
  }

  async function preview(uid, input, signal) {
    check(uid);
    return previewPlan(await api('/bookings/bulk/preview', { method: 'POST', body: input, signal }));
  }

  async function bulk(uid, input, plan) {
    check(uid);
    const { results } = await api('/bookings/bulk', {
      method: 'POST', body: { ...input, versions: plan.versions }, timeout: 120000
    });
    const expected = new Set(plan.toBook.map(row => row.date));
    const saved = results.filter(row => ['created', 'updated', 'unchanged'].includes(row.outcome));
    await Promise.all(saved.map(row => cache.remove(cacheKey(uid, row.date))));
    for (const row of saved) expected.delete(row.date);
    return { bookedCount: saved.length, failed: [...expected] };
  }

  return { read, save, preview, bulk };
}
