const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');
const { AppError } = require('../dist/core/identity');
const { bookingService } = require('../dist/src/modules/bookings/service');
const { closure, bulkRequest } = require('../dist/src/modules/bookings/policy');

const monday = '2099-01-05';
const path = date => 'mealSelections/' + date + '/users/e1';
const cutoff = Date.parse('2099-01-04T15:30:00Z');
const caller = { uid: 'e1', email: 'employee@example.test', role: 'employee' };
const allOff = { breakfast: false, lunch: false, snacks: false, dinner: false };
const lunch = { lunch: true };
const base = '/api/v1/bookings';

// Snapshot versions and retry on intervening writes, including writes to menu/settings documents.
function setup() {
  const docs = new Map();
  const versions = new Map();
  let counter = 0;
  const state = { now: cutoff - 1, retries: 0 };
  function put(key, data) {
    docs.set(key, data);
    versions.set(key, ++counter);
  }
  put('menus/default', { lunch: ['Rice'], dinner: ['Soup'], snacks: [{ name: 'Tea', available: false }] });
  const db = {
    doc(key) {
      return {
        path: key,
        collection: name => ({ doc: id => db.doc(key + '/' + name + '/' + id) }),
        async get() {
          const data = docs.get(key);
          const revision = versions.get(key);
          return { ref: this, exists: !!data, data: () => data,
            updateTime: revision ? { seconds: 42, nanoseconds: revision } : undefined };
        }
      };
    },
    async getAll(...refs) { return Promise.all(refs.reverse().map(ref => ref.get())); },
    async runTransaction(fn) {
      for (let attempt = 0; attempt < 5; attempt++) {
        const reads = new Map();
        const writes = [];
        const get = async ref => {
          assert.equal(writes.length, 0);
          if (state.fail === ref.path) throw new Error('private');
          reads.set(ref.path, versions.get(ref.path));
          return ref.get();
        };
        const result = await fn({
          get, getAll: (...refs) => Promise.all(refs.map(get)),
          set: (ref, data) => writes.push([ref.path, data]),
          update: (ref, data) => writes.push([ref.path, { ...docs.get(ref.path), ...data }]),
          create: (ref, data) => {
            assert.ok(!docs.has(ref.path));
            writes.push([ref.path, data]);
          }
        });
        if (state.beforeCommit) {
          const hook = state.beforeCommit;
          state.beforeCommit = null;
          hook();
        }
        if ([...reads].some(([key, version]) => versions.get(key) !== version)) {
          state.retries++;
          continue;
        }
        for (const [key, data] of writes) put(key, data);
        return result;
      }
      throw new Error('Retry limit');
    }
  };
  const core = {
    AppError, admin: { firestore: () => db },
    authenticate: async role => ({ ...caller, role })
  };
  const app = createApp(parseConfig({}), core, async () => true, () => {});
  const call = (method, suffix = '', role = 'employee') =>
    request(app)[method](base + suffix).set('Authorization', 'Bearer ' + role);
  return { db, docs, put, state, call, app, service: bookingService(db, caller, () => state.now) };
}

test('all seven routes require employee identity, reject ownership overrides and isolate reads', async () => {
  const { call, docs, put, app } = setup();
  for (const [method, suffix] of [['get', '/me'], ['get', '/me/' + monday], ['post', ''],
    ['patch', '/' + monday], ['post', '/' + monday + '/cancel'], ['post', '/bulk'], ['post', '/bulk/preview']]) {
    await request(app)[method](base + suffix).expect(401);
    for (const role of ['admin', 'super_admin']) await call(method, suffix, role).expect(403);
  }
  put(path(monday).replace('e1', 'other'), { lunch: true });
  await call('get', '/me/' + monday).expect(404);
  await call('post').send({ date: monday, uid: 'other', meals: lunch }).expect(400);
  await call('get', '/me?uid=other').expect(400);
  assert.equal(docs.has(path(monday)), false);
});

test('cutoff is exclusive in India including a configured midnight', async () => {
  const { state, service, put, docs } = setup();
  const create = { kind: 'create', wanted: lunch };
  await service.save(monday, create);
  const version = (await service.get(monday)).version;
  state.now = cutoff;
  for (const command of [create, { kind: 'edit', version, wanted: { dinner: true } }, { kind: 'cancel', version }]) {
    await assert.rejects(service.save(monday, command), /deadline/);
  }
  assert.equal(docs.get(path(monday)).status, 'Confirmed');
  const midnight = { deadlineHour: 0, deadlineMinute: 0 };
  put('settings/deadline', midnight);
  const start = Date.parse('2099-01-03T18:30:00Z');
  assert.equal(closure(monday, midnight, start - 1), null);
  state.now = start;
  await assert.rejects(service.save(monday, create), /deadline/);
});

test('create, partial edit, stale write, cancellation, duplicate retry and rebooking', async () => {
  const { call, docs } = setup();
  const body = { date: monday, meals: lunch };
  await call('post').send(body).expect(201);
  await call('post').send(body).expect(409);
  assert.equal(docs.get(path(monday)).userId, caller.uid);
  assert.equal(docs.get(path(monday)).email, caller.email);
  const read = async () => (await call('get', '/me/' + monday).expect(200)).body.data;
  const first = await read();
  const edit = { meals: { dinner: true }, version: first.version };
  await call('patch', '/' + monday).send(edit).expect(200);
  const second = await read();
  assert.deepEqual(second.meals, { ...allOff, lunch: true, dinner: true });
  assert.equal(second.modified, true);
  await call('patch', '/' + monday).send(edit).expect(409);
  const cancel = version => call('post', '/' + monday + '/cancel').send({ version });
  await cancel(first.version).expect(409);
  await cancel(second.version).expect(200);
  const cancelled = await read();
  assert.deepEqual(cancelled.meals, allOff);
  assert.deepEqual(cancelled.cancelledMeals, second.meals);
  assert.equal((await cancel(second.version)).body.data.outcome, 'alreadyCancelled');
  await call('post').send(body).expect(201);
  assert.equal((await read()).cancelledAt, null);
  assert.ok(docs.has(path(monday) + '/cancellations/' + second.version));
});

test('legacy arrays are read as booleans and cancelled without requiring an available menu', async () => {
  const { put, docs, service } = setup();
  put(path(monday), { breakfast: ['Idli'], lunch: [], snacks: true, email: 'old' });
  put('menus/' + monday, {});
  const before = await service.get(monday);
  assert.deepEqual(before.meals, { ...allOff, breakfast: true, snacks: true });
  assert.deepEqual(before.items, { breakfast: ['Idli'] });
  await service.save(monday, { kind: 'cancel', version: before.version });
  const saved = docs.get(path(monday));
  assert.equal(saved.cancellationDate, '2099-01-04');
  assert.deepEqual(saved.cancelledMeals, before.meals);
  for (const key of Object.keys(allOff)) assert.equal(saved[key], false);
});

test('strict input, Sunday and availability checks prevent invalid writes', async () => {
  const { call, docs } = setup();
  for (const meals of [null, {}, allOff, { lunch: 'yes' }, { dinner: [] }, { tea: true }]) {
    await call('post').send({ date: monday, meals }).expect(400);
  }
  await call('post').send({ date: '2099-02-29', meals: lunch }).expect(400);
  await call('post').send({ date: '2099-01-04', meals: lunch }).expect(409);
  await call('post').send({ date: monday, meals: { snacks: true, lunch: true } }).expect(409);
  await call('patch', '/' + monday).send({ meals: lunch }).expect(400);
  assert.equal(docs.has(path(monday)), false);
});

test('inclusive range limits and date-ordered booking history', async () => {
  const { put, call } = setup();
  const body = { from: '2099-01-01', to: '2099-04-02', meals: lunch };
  const preview = await call('post', '/bulk/preview').send(body).expect(200);
  assert.equal(preview.body.data.results.length, 92);
  for (const to of ['2099-04-03', '2098-12-31']) {
    await call('post', '/bulk').send({ ...body, to }).expect(400);
  }
  put(path(monday), lunch);
  put(path('2099-01-06'), { status: 'cancelled', cancelledMeals: lunch });
  const history = await call('get', '/me?from=2099-01-01&to=2099-01-09').expect(200);
  assert.deepEqual(history.body.data.map(row => row.date), [monday, '2099-01-06']);
  assert.equal(history.body.data[1].status, 'cancelled');
});

test('bulk preview writes nothing and execution rechecks each date, including menu changes', async () => {
  const { docs, put, service, state } = setup();
  put(path('2099-01-06'), lunch);
  const input = { from: '2099-01-03', to: '2099-01-09', meals: { lunch: true, snacks: true } };
  const preview = await service.preview(bulkRequest(input, true));
  assert.equal(docs.size, 2);
  assert.deepEqual(preview.results.map(d => d.outcome), ['closed', 'sunday', 'ready', 'alreadyBooked', 'ready', 'ready', 'ready']);
  put('menus/2099-01-07', { lunch: [{ name: 'Rice', available: false }] });
  state.fail = path('2099-01-08');
  const result = await service.bulk(bulkRequest(input, false));
  assert.deepEqual(result.results.map(d => d.outcome), ['closed', 'sunday', 'created', 'alreadyBooked', 'noMenu', 'failed', 'created']);
  assert.deepEqual(result.results[2].missing, ['snacks']);
  assert.equal(docs.get(path(monday)).snacks, false);
  assert.doesNotMatch(JSON.stringify(result), /private/);
});

test('bulk replacement requires current versions and rejects intervening bookings', async () => {
  const { put, call } = setup();
  put(path(monday), lunch);
  const body = { from: monday, to: '2099-01-06', meals: { dinner: true }, replaceExisting: true };
  const { versions } = (await call('post', '/bulk/preview').send(body).expect(200)).body.data;
  put(path('2099-01-06'), lunch);
  const run = async () => (await call('post', '/bulk').send({ ...body, versions }).expect(200)).body.data.results;
  assert.deepEqual((await run()).map(r => r.outcome), ['updated', 'conflict']);
  assert.deepEqual((await run()).map(r => r.outcome), ['conflict', 'conflict']);
});

test('transaction retries re-read the menu, booking and server time', async () => {
  for (const reason of ['menu', 'booking', 'deadline']) {
    const { state, put, service } = setup();
    state.beforeCommit = () => {
      if (reason === 'menu') put('menus/default', {});
      if (reason === 'booking') put(path(monday), { dinner: true });
      if (reason === 'deadline') {
        put('settings/deadline', { deadlineHour: 21 });
        state.now = cutoff;
      }
    };
    await assert.rejects(service.save(monday, { kind: 'create', wanted: lunch }), { status: 409 });
    assert.equal(state.retries, 1);
  }
});

test('a cancellation after an empty preview cannot be silently rebooked', async () => {
  const { service, put } = setup();
  const body = { from: monday, to: monday, meals: lunch };
  const { versions } = await service.preview(bulkRequest(body, true));
  put(path(monday), { status: 'cancelled', cancelledMeals: lunch });
  const result = await service.bulk(bulkRequest({ ...body, versions }, false));
  assert.equal(result.results[0].outcome, 'conflict');
  assert.equal((await service.get(monday)).status, 'cancelled');
});
