const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');
const { AppError } = require('../dist/core/identity');
const { dailyData, countItems, savedReport } = require('../dist/src/modules/reports/calculations');
const { resolveMenu } = require('../dist/src/modules/menus');

const date = '2027-05-04';
const api = '/api/v1';
const paths = [
  ['get', '/analytics/dashboard'], ['get', '/participation/' + date],
  ['get', '/reports'], ['get', '/reports/' + date], ['post', '/reports/' + date + '/generate']
];

function setup(db = {}) {
  return createApp(parseConfig({}), {
    AppError, admin: { firestore: () => db }, authenticate: async role => ({ role })
  }, async () => true, () => {});
}

test('all Phase 6 routes require sign-in and restrict super admins to participation', async () => {
  const app = setup();
  for (const [method, path] of paths) {
    await request(app)[method](api + path).expect(401);
    await request(app)[method](api + path).set('Authorization', 'Bearer employee').expect(403);
    if (!path.includes('participation')) {
      await request(app)[method](api + path).set('Authorization', 'Bearer super_admin').expect(403);
    }
  }
});

test('invalid dates, cursors, limits and supplied totals fail before querying Firestore', async () => {
  const app = setup();
  for (const path of ['/analytics/dashboard?date=2027-02-29', '/participation/2027-02-30',
    '/reports/junk', '/reports?limit=101', '/reports?after=2027', '/reports?limit=0']) {
    await request(app).get(api + path).set('Authorization', 'Bearer admin').expect(400);
  }
  await request(app).post(api + '/reports/' + date + '/generate')
    .set('Authorization', 'Bearer admin').send({ lunch: 100 }).expect(400);
});

test('a failed query cannot replace a saved report with zero totals', async () => {
  let writes = 0;
  const app = setup({
    collection: () => ({ select: () => ({}) }),
    runTransaction: fn => fn({
      get: async () => { throw new Error('private failure'); },
      set: () => { writes++; }
    })
  });
  const response = await request(app).post(api + '/reports/' + date + '/generate')
    .set('Authorization', 'Bearer admin').expect(500);
  assert.doesNotMatch(response.text, /private/);
  assert.equal(writes, 0);
});

test('React meal helpers, participation export rows, daily CSV and dashboard agree', async () => {
  const { MEAL_KEYS, isMealActive, isMealSelected, getMealChoicesFromSelection } =
    await import('../../frontend/src/utils/mealSelectionUtils.js');
  const profiles = new Map([
    ['a', { name: 'A', role: 'employee', fcmToken: 'private' }],
    ['b', { fullName: 'B', role: 'student' }],
    ['c', { displayName: 'C', role: 'employee' }],
    ['d', { email: 'd@example.test', role: 'employee' }],
    ['e', { role: 'employee' }], ['f', { role: 'admin' }]
  ]);
  const bookings = new Map([
    ['a', { breakfast: true, lunch: true, dinner: false, email: 'a@example.test' }],
    ['b', { lunch: [' rice ', { name: 'Soup', secret: 'private' }], snacks: ['Tea'], dinner: true }],
    ['c', { status: ' CANCELLED ', breakfast: true, dinner: ['Rice'] }],
    ['d', { lunch: [], dinner: false }]
  ]);
  const { dashboard, participation, report } = dailyData(date, profiles, bookings);
  assert.equal(dashboard.totalEmployees, 5);
  assert.equal(dashboard.todayParticipants, 2);
  assert.equal(dashboard.participationRate, '40.0');
  assert.equal(dashboard.totalMealsOrdered, 5);
  assert.equal(report.totalParticipants, 2);
  assert.equal(report.participants[1].name, 'B');
  assert.equal(participation.employees.length, 5);
  assert.equal(participation.employees.find(e => e.uid === 'c').submitted, true);
  assert.equal(participation.employees.find(e => e.uid === 'e').submitted, false);
  assert.doesNotMatch(JSON.stringify({ report, participation }), /private/);
  for (const employee of participation.employees) {
    assert.deepEqual(employee.meals, getMealChoicesFromSelection(bookings.get(employee.uid)));
  }
  for (const key of MEAL_KEYS) {
    const expected = [...bookings.values()].filter(row => isMealActive(row, key)).length;
    assert.equal(dashboard[key + 'Orders'], expected);
    assert.equal(report[key], expected);
    assert.equal(report.participants.filter(row => isMealSelected(row[key])).length, expected);
    assert.equal(participation.employees.filter(row => row.meals[key]).length, expected);
    assert.equal(participation.mealCounts[key].opted, expected);
    assert.equal(participation.mealCounts[key].notOpted, 5 - expected);
    assert.equal(participation.mealCounts[key].notSubmitted, 1);
  }
  const { menu } = resolveMenu(date, { lunch: ['Rice', 'rice', 'Dal', { name: 'Soup', available: false }] }, null);
  assert.deepEqual(countItems(report.participants, menu).lunch, [
    { name: 'rice', count: 2 }, { name: 'Dal', count: 1 }, { name: 'Soup', count: 1 }
  ]);
});

test('removed accounts retain historical totals without creating employee rows', () => {
  const { dashboard, participation, report } = dailyData(date, new Map(), new Map([['old', { lunch: true }]]));
  assert.equal(dashboard.lunchOrders, 1);
  assert.equal(dashboard.participationRate, 0);
  assert.equal(report.totalParticipants, 1);
  assert.equal(participation.outsideDirectory, 1);
  assert.equal(participation.mealCounts.lunch.outsideDirectory, 1);
  assert.deepEqual(participation.employees, []);
});

test('empty days and old snapshots preserve the original reporting contract', () => {
  const { report } = dailyData(date, new Map(), new Map());
  assert.equal(report.hasData, false);
  assert.equal(report.totalParticipants, 0);
  const legacy = savedReport(date, {
    breakfast: 1, totalParticipants: 1, extra: 'private',
    participants: [{ name: 'A', breakfast: [{ name: 'Idli', extra: 'private' }], token: 'private' }]
  }, null);
  assert.equal(legacy.dinner, 0);
  assert.deepEqual(legacy.itemCounts.breakfast, [{ name: 'Idli', count: 1 }]);
  assert.doesNotMatch(JSON.stringify(legacy), /private/);
});
