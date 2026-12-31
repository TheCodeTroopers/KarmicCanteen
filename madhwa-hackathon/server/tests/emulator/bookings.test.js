// Run explicitly through the Firestore emulator. Never load application .env files.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { initializeApp, deleteApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { bookingService } = require('../../dist/src/modules/bookings/service');
const { bulkRequest } = require('../../dist/src/modules/bookings/policy');

test('Firestore transactions isolate owners, detect competing changes and archive cancellations', async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST || '', /^127\.0\.0\.1:\d+$/,
    'Only a local Firestore emulator may run this test');
  const app = initializeApp({ projectId: 'demo-canteen-bookings' });
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  const employee = { uid: randomUUID(), role: 'employee', email: 'employee@example.test' };
  const service = bookingService(db, employee);
  const date = '2099-01-05';
  const ref = db.doc('mealSelections/' + date + '/users/' + employee.uid);
  await db.doc('menus/default').set({ lunch: ['Rice'], dinner: ['Soup'] });
  const wanted = { lunch: true };
  const results = await Promise.allSettled([1, 2].map(() => service.save(date, { kind: 'create', wanted })));
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409);
  const first = await service.get(date);
  await assert.rejects(bookingService(db, { ...employee, uid: randomUUID() }).get(date), { status: 404 });
  const input = { from: date, to: '2099-01-06', meals: wanted, replaceExisting: true };
  const { versions } = await service.preview(bulkRequest(input, true));
  await service.save(date, { kind: 'edit', wanted: { dinner: true }, version: first.version });
  const batch = await service.bulk(bulkRequest({ ...input, versions }, false));
  assert.deepEqual(batch.results.map(item => item.outcome), ['conflict', 'created']);
  await assert.rejects(service.save(date, { kind: 'cancel', version: first.version }), { status: 409 });
  const latest = await service.get(date);
  await service.save(date, { kind: 'cancel', version: latest.version });
  assert.equal((await ref.get()).get('lunch'), false);
  await service.save(date, { kind: 'create', wanted });
  const archived = await ref.collection('cancellations').doc(latest.version).get();
  assert.deepEqual(archived.get('cancelledMeals'), latest.meals);
  assert.equal((await service.list([date, '2099-01-06'])).length, 2);
});
