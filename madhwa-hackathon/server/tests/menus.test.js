const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');
const { AppError } = require('../dist/core/identity');

function setup() {
  const docs = new Map();
  const db = {
    collection(name) {
      let ids = [...docs.keys()].filter(key => key.startsWith(name + '/')).map(key => key.split('/')[1]).sort();
      return {
        orderBy() { return this; },
        endAt(key) { ids = ids.filter(id => id <= key); return this; },
        startAt(key) { ids = ids.filter(id => id >= key); return this; },
        startAfter(key) { ids = ids.filter(id => id > key); return this; },
        limit(n) { ids = ids.slice(0, n); return this; },
        get: async () => ({ docs: ids.map(id => ({ id, data: () => docs.get(name + '/' + id) })) })
      };
    },
    doc(path) {
      return {
        path,
        async get() {
          const data = docs.get(path);
          return { id: path.split('/')[1], exists: !!data, data: () => data, get: key => data?.[key] };
        },
        async delete() { docs.delete(path); }
      };
    },
    async getAll(...refs) { return Promise.all(refs.reverse().map(ref => ref.get())); },
    batch() {
      const writes = new Map();
      return {
        set: (ref, data) => writes.set(ref.path, data),
        async commit() { for (const [path, data] of writes) docs.set(path, data); }
      };
    },
    async runTransaction(fn) {
      return fn({
        get: ref => ref.get(),
        delete: ref => docs.delete(ref.path),
        set: (ref, data, options) => docs.set(ref.path, options?.merge ? { ...docs.get(ref.path), ...data } : data)
      });
    }
  };
  const app = createApp(parseConfig({}), {
    AppError, admin: { firestore: () => db }, authenticate: async role => ({ role })
  }, async () => true, () => {});
  const call = (method, path, role = 'admin') =>
    request(app)[method]('/api/v1/' + path).set('Authorization', 'Bearer ' + role);
  return { docs, call };
}

test('menu range prioritizes holidays, dated menus, explicit weekdays and legacy fields', async () => {
  const { call, docs } = setup();
  docs.set('dailyStaples/config', { lunch: ['Old'] });
  docs.set('defaultMenu/config', { lunch: ['Secondary'] });
  docs.set('menus/default', { lunch: ['Primary'], weekdays: { monday: { lunch: [] } } });
  docs.set('menus/2027-01-03', { lunch: ['Closed'] });
  docs.set('menus/2027-01-05', { lunch: [{ name: 'Soup', available: false }] });
  const res = await call('get', 'menus?from=2027-01-03&to=2027-01-06', 'employee').expect(200);
  const days = res.body.data;
  assert.deepEqual(days.map(day => day.source), ['holiday', 'weekday', 'dated', 'legacy']);
  assert.equal(days[0].menu, null);
  assert.deepEqual(days[1].menu.lunch, []);
  assert.equal(days[2].menu.lunch[0].available, false);
  assert.equal(days[3].menu.lunch[0].name, 'Primary');
  for (const [path, expected] of [['menus/default', 'Secondary'], ['defaultMenu/config', 'Old']]) {
    docs.delete(path);
    const day = await call('get', 'menus/2027-01-06').expect(200);
    assert.equal(day.body.data.menu.lunch[0].name, expected);
  }
});

test('dated menu history pages exclude defaults and expose only menu fields', async () => {
  const { call, docs } = setup();
  docs.set('menus/default', { dinner: ['Soup'] });
  for (let i = 0; i < 101; i++) {
    const date = new Date(Date.UTC(2027, 0, i + 1)).toISOString().slice(0, 10);
    docs.set('menus/' + date, { lunch: ['Rice'], secret: 'private' });
  }
  const first = (await call('get', 'menus/dated', 'employee').expect(200)).body.data;
  assert.equal(first.menus.length, 100);
  assert.equal(first.menus[0].secret, undefined);
  const last = (await call('get', 'menus/dated?after=' + first.nextCursor).expect(200)).body.data;
  assert.equal(last.menus.length, 1);
  assert.equal(last.nextCursor, null);
  await call('get', 'menus/dated?after=invalid').expect(400);
});

test('admin menu changes preserve creation time and deletion restores defaults', async () => {
  const { call, docs } = setup();
  const path = 'menus/2027-01-04';
  docs.set(path, { createdAt: 'original' });
  await call('put', 'default-menus').send({ weekdays: { monday: { breakfast: ['Fruit'] } } }).expect(200);
  assert.deepEqual(docs.get('menus/default'), docs.get('defaultMenu/config'));
  assert.deepEqual(docs.get('menus/default'), docs.get('dailyStaples/config'));
  await call('put', path).send({ dinner: ['Rice'] }).expect(200);
  assert.equal(docs.get(path).createdAt, 'original');
  await call('delete', path).expect(200);
  const res = await call('get', path).expect(200);
  assert.equal(res.body.data.menu.breakfast[0].name, 'Fruit');
});

test('only admins can modify menus or deadlines', async () => {
  const { call, docs } = setup();
  for (const role of ['employee', 'super_admin']) {
    for (const [method, path] of [['put', 'menus/2027-01-04'], ['delete', 'menus/2027-01-04'],
      ['put', 'default-menus'], ['patch', 'settings']]) await call(method, path, role).send({}).expect(403);
  }
  assert.equal(docs.size, 0);
});

test('rejects invalid dates, excessive ranges, Sunday publication and invalid menu items', async () => {
  const { call } = setup();
  for (const path of ['menus/default', 'menus/2027-02-29', 'menus?from=2026-01-01&to=2027-01-01',
    'menus?from=2027-02-01&to=2027-01-01']) await call('get', path).expect(400);
  await call('put', 'menus/2027-01-03').send({ lunch: ['Rice'] }).expect(400);
  await call('put', 'menus/2027-01-04').send({ lunch: [{ name: 'Rice', available: 1 }] }).expect(400);
  await call('put', 'default-menus').send({ weekdays: { sunday: {} } }).expect(400);
});

test('deadline defaults to 21:00, preserves midnight and validates partial changes', async () => {
  const { call } = setup();
  const first = await call('get', 'settings', 'employee').expect(200);
  assert.deepEqual(first.body.data, { deadlineHour: 21, deadlineMinute: 0 });
  await call('patch', 'settings').send({ deadlineHour: 0 }).expect(200);
  const updated = await call('patch', 'settings').send({ deadlineMinute: 15 }).expect(200);
  assert.deepEqual(updated.body.data, { deadlineHour: 0, deadlineMinute: 15 });
  for (const body of [{ deadlineHour: 24 }, { deadlineMinute: 60 }, { deadlineHour: '9' }, { role: 'admin' }]) {
    await call('patch', 'settings').send(body).expect(400);
  }
});
