const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');
const { AppError } = require('../dist/core/identity');
const { delivery } = require('../dist/core/delivery');
const { notificationHooks } = require('../dist/src/modules/notifications');

test('all notification routes authenticate and enforce device and announcement ownership', async () => {
  const app = createApp(parseConfig({}), {
    AppError, admin: { firestore: () => ({}) }, authenticate: async role => ({ role, uid: role })
  }, async () => true, () => {});
  const devices = '/notifications/devices';
  const call = (method, path) => request(app)[method]('/api/v1' + path);
  for (const [method, path] of [['post', devices], ['delete', devices + '/id'], ['post', '/notifications/test'],
    ['get', '/announcements'], ['post', '/announcements'], ['delete', '/announcements/id']]) {
    await call(method, path).expect(401);
    if (method !== 'get' && path.startsWith('/announcements')) {
      for (const role of ['employee', 'super_admin']) {
        await call(method, path).set('Authorization', 'Bearer ' + role).expect(403);
      }
    }
  }
  for (const body of [{ deviceId: 'x', token: 'test', uid: 'other' }, { deviceId: 'x/y', token: 'test' },
    { deviceId: 'x', token: ' ' }, { deviceId: 'x', token: 'x'.repeat(4097) }]) {
    await call('post', devices).set('Authorization', 'Bearer employee').send(body).expect(400);
  }
  await call('delete', devices + '/a%2Fb').set('Authorization', 'Bearer employee').expect(400);
  await call('post', '/notifications/test').set('Authorization', 'Bearer employee')
    .send({ targetUid: 'someone' }).expect(400);
  await call('post', '/announcements').set('Authorization', 'Bearer admin')
    .send({ title: 'Notice', message: ' ' }).expect(400);
});

function sender(tokens, transmit) {
  const refs = tokens.map(token => ({ token }));
  const waits = [];
  const db = {
    collection: () => ({ doc: () => ({ collection: () => ({
      get: async () => ({ docs: refs.map(ref => ({ ref, get: () => ref.token })) })
    }) }) }),
    runTransaction: fn => fn({
      get: async ref => ({ get: () => ref.token }), delete: ref => { ref.token = null; }
    })
  };
  const service = delivery({
    firestore: () => db, messaging: () => ({ sendEachForMulticast: transmit })
  }, async delay => waits.push(delay));
  return { refs, waits, run: () => service.send(['u', 'u'], { title: 'Title', body: 'Body', data: { tag: 'unique' } }) };
}

test('only explicitly transient FCM failures retry, invalid token cleanup preserves rotations', async () => {
  const attempts = [];
  const fixture = sender(['ok', 'ok', 'old', 'invalid', 'retry', 'down'], async message => {
    assert.equal(message.notification, undefined);
    assert.equal(message.data.title, 'Title');
    attempts.push(message.tokens);
    fixture.refs[2].token = 'new';
    return { responses: message.tokens.map(token => {
      if (token === 'ok' || (token === 'retry' && attempts.length > 1)) return { success: true };
      const code = ['old', 'invalid'].includes(token)
        ? 'messaging/registration-token-not-registered' : 'messaging/server-unavailable';
      return { success: false, error: { code } };
    }) };
  });
  assert.deepEqual(await fixture.run(), { sentCount: 2, failureCount: 3, cleanedCount: 1 });
  assert.deepEqual(attempts, [['ok', 'old', 'invalid', 'retry', 'down'], ['retry', 'down'], ['down']]);
  assert.deepEqual(fixture.waits, [1000, 2000]);
  assert.equal(fixture.refs[2].token, 'new');
  assert.equal(fixture.refs[3].token, null);
});

test('multicast is batched and an ambiguous transport failure is never replayed', async () => {
  const sizes = [];
  const fixture = sender(Array.from({ length: 501 }, (_, i) => String(i)), async ({ tokens }) => {
    sizes.push(tokens.length);
    throw new Error('interrupted');
  });
  assert.equal((await fixture.run()).failureCount, 501);
  assert.deepEqual(sizes, [500, 1]);
});

test('bulk notifications summarize only committed dates and never propagate delivery errors', async () => {
  const calls = [];
  const logs = [];
  const hooks = notificationHooks({
    sendBulkNotification: async (_caller, dates) => { calls.push(dates); throw new Error('private'); }
  }, entry => logs.push(entry));
  const skipped = [{ outcome: 'unchanged' }, { outcome: 'conflict' }, { outcome: 'failed' }];
  await hooks.bulk({}, skipped);
  await hooks.bulk({}, [...skipped, { outcome: 'created', date: 'a' }, { outcome: 'updated', date: 'b' }]);
  assert.deepEqual(calls, [['a', 'b']]);
  assert.deepEqual(logs, [{ event: 'bulk_booking', delivery: 'failed' }]);
});
