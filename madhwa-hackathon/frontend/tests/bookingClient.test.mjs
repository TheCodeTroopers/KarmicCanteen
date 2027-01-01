import test from 'node:test';
import assert from 'node:assert/strict';
import { bookingClient } from '../src/utils/bookingClient.js';

const date = '2027-01-01';
const meals = { breakfast: false, lunch: true, snacks: false, dinner: false };
function setup(run) {
  const calls = [];
  const db = new Map();
  const client = bookingClient(async (path, options) => {
    calls.push({ path, ...options });
    return run(path, options);
  }, { get: key => db.get(key), put: (k, v) => db.set(k, v), remove: k => db.delete(k) }, () => 'employee');
  return { calls, client, db };
}

test('date ranges split at 92 days, preserve item names and isolate offline reads', async () => {
  let failure;
  const { calls, client } = setup(() => {
    if (failure) throw failure;
    return [{ date, meals, items: { lunch: ['Rice'] }, version: 'v' }];
  });
  const read = await client.read('employee', [date, '2027-04-02', '2027-04-03']);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, '/bookings/me?from=2027-01-01&to=2027-04-02');
  assert.deepEqual(read(date).data.lunch, ['Rice']);
  assert.equal(read('2027-04-02').exists, false);
  failure = { code: 'network' };
  const cached = await client.read('employee', [date]);
  assert.equal(cached(date).fromCache, true);
  assert.equal(cached(date).data.version, 'v');
  await assert.rejects(client.read('other', [date]), /Account changed/);
  failure = { code: 'permission-denied' };
  await assert.rejects(client.read('employee', [date]), failure);
});

test('single writes exclude owner fields, use versions and never repeat on a failed refresh', async () => {
  const { calls, client } = setup((_path, opts) => {
    if (!opts) throw Error('read unavailable');
  });
  const input = { ...meals, uid: 'untrusted' };
  const created = await client.save('employee', date, input);
  assert.equal(created.version, null);
  await assert.rejects(client.save('employee', date, input, created), /Refresh/);
  await client.save('employee', date, input, { version: 'v' });
  await client.save('employee', date, { status: 'cancelled' }, { version: 'v2' });
  const writes = calls.filter(call => call.method);
  assert.deepEqual(writes.map(call => call.method), ['POST', 'PATCH', 'POST']);
  assert.deepEqual(writes.map(call => call.body), [{ date, meals }, { version: 'v', meals }, { version: 'v2' }]);
  assert.equal(writes[2].path, '/bookings/' + date + '/cancel');
});

test('bulk execution submits preview versions and reports conflicts separately from skipped dates', async () => {
  const input = { from: date, to: '2027-01-03', meals, replaceExisting: true };
  const versions = { [date]: 'v' };
  const { client, calls } = setup(path => path.endsWith('/preview') ? {
    versions, results: [{ date, outcome: 'ready', replacing: true, missing: ['dinner'] },
      { date: '2027-01-02', outcome: 'ready', missing: [] }, { date: '2027-01-03', outcome: 'sunday' }]
  } : { results: [{ date, outcome: 'conflict' }, { date: '2027-01-02', outcome: 'created' },
    { date: '2027-01-03', outcome: 'sunday' }] });
  const plan = await client.preview('employee', input);
  assert.deepEqual(plan.partial, [date]);
  assert.equal(plan.toBook[0].isModified, true);
  assert.equal(plan.sundays.length, 1);
  assert.deepEqual(await client.bulk('employee', input, plan), { bookedCount: 1, failed: [date] });
  assert.deepEqual(calls[1].body, { ...input, versions });
});
