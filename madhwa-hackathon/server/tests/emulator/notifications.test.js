const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createApp } = require('../../dist/src/app');
const { parseConfig } = require('../../dist/src/config');
const { AppError } = require('../../dist/core/identity');
const { notifications } = require('../../dist/core/notifications');

test('two API instances coordinate delivery after commits with an isolated fake FCM sender', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const firebase = initializeApp({ projectId: 'demo-canteen-notifications' });
  t.after(() => deleteApp(firebase));
  const db = getFirestore(firebase);
  const sent = [];
  const logs = [];
  let outage = false;
  const admin = {
    firestore: () => db,
    messaging: () => ({
      async sendEachForMulticast({ tokens, data }) {
        if (outage) throw new Error('sensitive provider error');
        sent.push({ tokens, data });
        return { responses: tokens.map(() => ({ success: true })) };
      }
    })
  };
  const instance = () => createApp(parseConfig({}), {
    AppError, admin, ...notifications(admin),
    authenticate: async role => ({ role, uid: role, name: role, email: role + '@example.test' })
  }, async () => true, entry => logs.push(entry));
  const one = instance();
  const two = instance();
  const call = (method, path, role = 'employee', app = one) =>
    request(app)[method]('/api' + path).set('Authorization', 'Bearer ' + role);
  const devices = '/v1/notifications/devices';
  const news = '/v1/announcements';
  const booking = '/v1/bookings';
  const date = '2099-01-05';
  for (const role of ['admin', 'employee', 'student']) {
    await db.doc('users/' + role).set({ role });
  }
  for (const role of ['admin', 'employee']) {
    const body = { deviceId: 'browser', token: role + '-token' };
    const res = await call('post', devices, role).send(body).expect(200);
    assert.doesNotMatch(res.text, /-token/);
    const ref = db.doc('users/' + role + '/fcmTokens/browser');
    const created = (await ref.get()).get('createdAt');
    await call('post', devices, role).send({ ...body, token: role + '-new' }).expect(200);
    assert.ok((await ref.get()).get('createdAt').isEqual(created));
  }
  const push = '/v1/notifications/test';
  await call('post', push).send({}).expect(200);
  await call('post', push, 'employee', two).send({}).expect(429);
  assert.deepEqual(sent.pop().tokens, ['employee-new']);

  const announcement = { title: 'Notice', message: 'Test only' };
  const published = await Promise.all([one, two].map(app =>
    call('post', news, 'admin', app).send(announcement).expect(200)));
  const id = published[0].body.data.id;
  assert.equal(published[1].body.data.id, id);
  assert.equal(sent.length, 1);
  assert.deepEqual(sent.pop().tokens, ['employee-new']);
  const list = (await call('get', news).expect(200)).body.data;
  assert.equal(list[0].id, id);
  assert.equal(list[0].sentBy, undefined);
  await call('delete', news + '/' + id, 'admin').expect(200);
  assert.equal((await call('get', news)).body.data.length, 0);

  await call('put', '/v1/menus/' + date, 'admin').send({ lunch: ['Rice'], dinner: ['Soup'] }).expect(200);
  assert.equal(sent.pop().data.type, 'menu_published');
  await call('post', booking).send({ date, meals: { lunch: true } }).expect(201);
  const legacy = await call('post', '/notifications/employee-event', 'employee', two)
    .send({ type: 'meal_submitted', date, meals: ['Lunch'] }).expect(200);
  assert.equal(legacy.body.data.deduplicated, true);
  assert.deepEqual(sent.splice(0).map(m => m.tokens), [['employee-new'], ['admin-new']]);
  const read = async () => (await call('get', booking + '/me/' + date).expect(200)).body.data;
  const version = (await read()).version;
  await call('patch', booking + '/' + date).send({ version, meals: { lunch: true } }).expect(200);
  assert.equal(sent.length, 0);
  outage = true;
  await call('patch', booking + '/' + date).send({ version, meals: { dinner: true } }).expect(200);
  assert.equal((await read()).meals.dinner, true);
  assert.ok(logs.some(log => log.failedDeliveries === 2));
  assert.doesNotMatch(JSON.stringify(logs), /provider error|employee-new/);
  outage = false;
  const cancel = { version: (await read()).version };
  await call('post', booking + '/' + date + '/cancel').send(cancel).expect(200);
  await call('post', booking + '/' + date + '/cancel').send(cancel).expect(200);
  assert.deepEqual(sent.splice(0).map(m => m.data.type), ['meal_cancelled', 'admin_meal_cancelled']);

  const range = { from: date, to: date, meals: { lunch: true } };
  await call('post', booking + '/bulk/preview').send(range).expect(200);
  assert.equal(sent.length, 0);
  await call('post', booking + '/bulk').send(range).expect(200);
  assert.deepEqual(sent.splice(0).map(m => m.data.type), ['bulk_booking']);
  await call('patch', '/v1/settings', 'admin').send({ deadlineHour: 20 }).expect(200);
  assert.equal(sent.pop().data.type, 'deadline_updated');
  await call('delete', '/v1/menus/' + date, 'admin').expect(200);
  await call('delete', '/v1/menus/' + date, 'admin').expect(200);
  assert.deepEqual(sent.splice(0).map(m => m.data.type), ['menu_deleted']);

  await call('delete', devices + '/browser').expect(200);
  assert.equal((await db.doc('users/employee/fcmTokens/browser').get()).exists, false);
  assert.equal((await db.doc('users/admin/fcmTokens/browser').get()).exists, true);
});
