const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { createApp } = require('../../dist/src/app');
const { parseConfig } = require('../../dist/src/config');
const { AppError } = require('../../dist/core/identity');

test('report routes read consistent data, save React-compatible snapshots and page summaries', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/);
  const firebase = initializeApp({ projectId: 'demo-canteen-reports' });
  const db = getFirestore(firebase);
  const app = createApp(parseConfig({}), {
    AppError, admin: { firestore: () => db }, authenticate: async role => ({ role })
  }, async () => true, () => {});
  const date = '2099-01-05';
  const reportPath = '/reports/' + date;
  const call = (path, method = 'get', role = 'admin') =>
    request(app)[method]('/api/v1' + path).set('Authorization', 'Bearer ' + role);
  const users = db.collection('users');
  const orders = db.collection('mealSelections/' + date + '/users');
  const ref = db.doc('reports/' + date);
  t.after(async () => {
    await Promise.all([ref.delete(), db.doc('reports/2099-01-04').delete(),
      db.doc('menus/default').delete(), ...['a', 'b', 'c'].flatMap(id => [
        users.doc(id).delete(), orders.doc(id).delete()
      ])]);
  });
  t.after(() => deleteApp(firebase));
  await ref.delete();
  await Promise.all([
    users.doc('a').set({ role: 'employee', name: 'A', fcmToken: 'private' }),
    users.doc('b').set({ role: 'student', fullName: 'B' }),
    users.doc('c').set({ role: 'employee', displayName: 'C' }),
    orders.doc('a').set({ lunch: true, breakfast: true }),
    orders.doc('b').set({ lunch: [{ name: 'Rice', extra: 'private' }] }),
    orders.doc('c').set({ lunch: true, status: 'cancelled' }),
    db.doc('menus/default').set({ weekdays: { monday: { lunch: ['Rice', 'Dal'] } } }),
    db.doc('reports/2099-01-04').set({ breakfast: 1, participants: [{ breakfast: ['Idli'], token: 'private' }] })
  ]);

  await call(reportPath).expect(404);
  const generate = () => call(reportPath + '/generate', 'post').expect(200);
  const { body: { data: report } } = await generate();
  assert.equal(report.totalParticipants, 2);
  assert.deepEqual(report.itemCounts.lunch, [{ name: 'Rice', count: 2 }, { name: 'Dal', count: 1 }]);
  assert.equal((await ref.get()).get('participants').length, 2);
  assert.deepEqual((await call(reportPath).expect(200)).body.data, report);
  const dashboard = (await call('/analytics/dashboard?date=' + date).expect(200)).body.data;
  const participation = (await call('/participation/' + date, 'get', 'super_admin').expect(200)).body.data;
  assert.equal(dashboard.totalMealsOrdered, 3);
  assert.equal(dashboard.lunchOrders, report.lunch);
  assert.equal(participation.mealCounts.lunch.opted, report.lunch);
  assert.doesNotMatch(JSON.stringify({ participation, report }), /private/);

  const page = (await call('/reports?limit=1').expect(200)).body.data;
  assert.equal(page.nextAfter, '2099-01-04');
  assert.equal(page.reports[0].participants, undefined);
  const next = (await call('/reports?after=' + page.nextAfter).expect(200)).body.data;
  assert.equal(next.reports[0].date, date);
  assert.equal(next.nextAfter, null);
  const legacy = await call('/reports/2099-01-04').expect(200);
  assert.doesNotMatch(legacy.text, /private/);
  assert.deepEqual(legacy.body.data.participants[0].breakfast, ['Idli']);

  await orders.doc('a').update({ status: 'cancelled' });
  assert.equal((await call(reportPath)).body.data.lunch, 2);
  assert.equal((await generate()).body.data.lunch, 1);
  assert.equal((await ref.get()).get('lunch'), 1);
});
