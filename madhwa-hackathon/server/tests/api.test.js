const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const express = require('express');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');

// Replace the core in both adapters. These tests never connect to a Firebase project.
const { AppError, authorize } = require('../core/identity');
const standaloneIdentity = require('../dist/core/identity');
const { firebaseIdentityProvider } = standaloneIdentity;
const authenticate = async token => ({ uid: token, role: token, name: 'Example', email: 'user@example.test' });

const core = {
  AppError,
  authenticate,
  assertAdmin: authorize(authenticate, 'adminNotifications'),
  assertEmployee: authorize(authenticate, 'employeeNotifications'),
  assertSuperAdmin: authorize(authenticate, 'accounts'),
  createUserAccountCore(caller, body) {
    assert.equal(caller.role, 'super_admin');
    return { uid: 'new-user', name: body.name };
  },
  deleteUserAccountCore(caller, uid) {
    assert.equal(caller.role, 'super_admin');
    return { uid, deleted: true };
  },
  updateUserAccountCore(caller, uid, changes) {
    assert.equal(caller.role, 'super_admin');
    return { uid, updated: true, message: changes.name };
  },
  bulkCreateUserAccountsCore(caller, employees) {
    assert.equal(caller.role, 'super_admin');
    return { succeeded: employees.length, failed: 0 };
  },
  sendTestNotificationCore: (uid, body) => ({ uid, target: body.targetUid || uid }),
  sendEmployeeEventNotificationCore: (caller, body) => ({ caller, event: body.event }),
  sendAdminEventNotificationCore: (caller, body) => ({ caller, event: body.event })
};

const config = parseConfig({ NODE_ENV: 'test' });
const api = (services = core, ready = async () => true, log = () => {}) =>
  createApp(config, { ...services, AppError: standaloneIdentity.AppError }, ready, log);

const routes = [
  ['admin/create-user', 'super_admin', { name: 'Example' }, 201],
  ['admin/update-user', 'super_admin', { uid: 'target', name: 'Changed' }, 200],
  ['admin/delete-user', 'super_admin', { uid: 'target' }, 200],
  ['admin/bulk-create-users', 'super_admin', { employees: [{ name: 'Example' }] }, 200],
  ['admin/send-test-notification', 'admin', { targetUid: 'target' }, 200],
  ['employee/send-test-notification', 'employee', { targetUid: 'other' }, 200],
  ['notifications/employee-event', 'employee', { event: 'booking' }, 200],
  ['notifications/admin-event', 'admin', { event: 'menu' }, 200]
];

const modulePath = require.resolve('../core/userManager');
require.cache[modulePath] = { id: modulePath, loaded: true, exports: core };
const vercel = express();
vercel.use(express.json());
for (const [route] of routes) {
  vercel.all('/api/' + route, require('../../api/' + route));
}
for (const endpoint of ['me', 'session']) {
  vercel.all('/api/v1/auth/' + endpoint, require('../../api/v1/auth/' + endpoint));
}
delete require.cache[modulePath];

test('identity endpoints agree across both adapters and never accept a caller-supplied UID', async () => {
  for (const app of [api(), vercel]) {
    for (const path of ['/api/v1/auth/me', '/api/v1/auth/session']) {
      for (const header of ['Basic token', 'Bearer token extra', 'Bearer a,b']) {
        await request(app).get(path).set('Authorization', header).expect('WWW-Authenticate', 'Bearer').expect(401);
      }
      await request(app).get(path).set('Authorization', 'Bearer unknown').expect(403);
    }
    for (const role of ['employee', 'admin', 'super_admin']) {
      const auth = 'Bearer ' + role;
      await request(app).get('/api/v1/auth/me?uid=someone-else').set('Authorization', auth)
        .expect('Cache-Control', 'no-store')
        .expect(200, { success: true, data: await authenticate(role) });
      await request(app).get('/api/v1/auth/session').set('Authorization', auth)
        .expect(200, { success: true, data: { valid: true } });
    }
  }
});

test('Firebase checks revoked and disabled accounts before any Firestore access', async () => {
  let calls = 0;
  const provider = firebaseIdentityProvider({
    auth: () => ({
      async verifyIdToken(code, checkRevoked) {
        assert.equal(checkRevoked, true);
        calls++;
        throw Object.assign(new Error('private'), { code });
      }
    })
  });
  const app = api({ ...core, authenticate: provider });
  for (const code of ['auth/id-token-expired', 'auth/id-token-revoked', 'auth/user-disabled', 'auth/argument-error']) {
    const res = await request(app).get('/api/v1/auth/session').set('Authorization', 'Bearer ' + code).expect(401);
    assert.equal(res.body.error.code, 'unauthenticated');
    assert.doesNotMatch(res.text, /private/);
  }
  await request(app).get('/api/v1/auth/me').set('Authorization', 'Bearer app/network-error').expect(503);
  assert.equal(calls, 5);
});

test('uses the current Firestore profile rather than claims, request fields or cached roles', async () => {
  let profile = { role: 'student', name: 'Employee', privateField: 'secret' };
  const provider = firebaseIdentityProvider({
    auth: () => ({
      verifyIdToken: async () => ({ uid: 'user1', email: 'user@example.test', role: 'super_admin' })
    }),
    firestore: () => ({
      collection(name) {
        assert.equal(name, 'users');
        return { doc(uid) {
          assert.equal(uid, 'user1');
          return { get: async () => ({ exists: !!profile, get: key => profile?.[key] }) };
        } };
      }
    })
  });
  const app = api({ ...core, authenticate: provider });
  const header = 'Bearer token';
  const me = () => request(app).get('/api/v1/auth/me').set('Authorization', header);
  const post = () => request(app).post('/api/admin/create-user').set('Authorization', header)
    .send({ role: 'super_admin', uid: 'someone-else' });
  await me().expect(200, { success: true, data: {
    uid: 'user1', email: 'user@example.test', name: 'Employee', role: 'employee'
  } });
  await post().expect(403);
  profile.role = 'super_admin';
  await post().expect(201);
  profile.role = 'admin';
  await post().expect(403);
  profile.role = 'unknown';
  await me().expect(403);
  profile = null;
  await me().expect(403);
});

test('every protected POST enforces the role matrix in Express and Vercel', async () => {
  for (const [route, role, body] of routes) {
    const forbidden = role === 'super_admin' ? ['employee', 'admin']
      : role === 'employee' ? ['admin', 'super_admin'] : ['employee'];
    for (const app of [api(), vercel]) {
      for (const denied of forbidden) {
        await request(app).post('/api/' + route).set('Authorization', 'Bearer ' + denied).send(body).expect(403);
      }
      if (role === 'admin') {
        await request(app).post('/api/' + route).set('Authorization', 'Bearer super_admin').send(body).expect(200);
      }
    }
  }
});

for (const [route, role, body, status] of routes) {
  test(route + ' matches the Vercel client contract and rejects unauthorized requests', async () => {
    const url = '/api/' + route;
    const local = api();
    const responses = [];
    for (const app of [vercel, local]) {
      await request(app).post(url).send(body).expect(401);
      await request(app).post(url).set('Authorization', 'Bearer wrong').send(body).expect(403);
      await request(app).get(url).expect(405);
      const response = await request(app).post(url).set('Authorization', 'Bearer ' + role)
        .send(body).expect(status);
      responses.push(response.body);
    }
    const [production, standalone] = responses;
    for (const [key, value] of Object.entries(production)) {
      assert.deepEqual(standalone[key], value, key);
    }
    assert.ok(standalone.data);
    if (route === 'employee/send-test-notification') assert.equal(standalone.data.target, 'employee');
    if (route === 'admin/delete-user') assert.equal(standalone.data.uid, 'target');
  });
}

test('legacy and versioned routes share a test notification limit across instances', async () => {
  const { notifications } = require('../dist/core/notifications');
  const store = new Map();
  const db = {
    doc: path => path,
    runTransaction: fn => fn({
      get: async path => ({ get: key => store.get(path)?.[key] }),
      set: (path, data) => store.set(path, data)
    }),
    collection: () => ({ doc: () => ({ collection: () => ({ get: async () => ({ docs: [] }) }) }) })
  };
  const admin = { firestore: () => db };
  const services = { ...core, AppError: standaloneIdentity.AppError, admin, ...notifications(admin) };
  const app = api(services);
  await request(api(services)).post('/api/v1/notifications/test')
    .set('Authorization', 'Bearer employee').send({}).expect(200);
  await request(app).post('/api/employee/send-test-notification/')
    .set('Authorization', 'Bearer employee').send({}).expect(429);
  await request(app).post('/api/admin/send-test-notification')
    .set('Authorization', 'Bearer admin').send({}).expect(200);
});

test('health and readiness distinguish dependency failure from process health', async () => {
  await request(api()).get('/api/v1/ready').expect(200);
  const down = api(core, async () => { throw new Error('private'); });
  await request(down).get('/api/v1/ready').expect(503, { status: 'unavailable' });
  await request(down).get('/api/health').expect(200);
  await request(down).get('/api/v1/health').expect(200);
  await request(down).get('/api/missing').expect('Content-Type', /json/).expect(404);
});

test('rejects malformed and oversized JSON', async () => {
  const post = () => request(api()).post('/api/admin/create-user').type('json');
  await post().send('{').expect(400);
  await post().send({ text: 'x'.repeat(1024 * 1024) }).expect(413);
});

test('logs metadata only and hides unexpected errors', async () => {
  const entries = [];
  const app = api({ ...core, createUserAccountCore() { throw new Error('private'); } },
    undefined, entry => entries.push(entry));
  const res = await request(app).post('/api/admin/create-user?key=private')
    .set('Authorization', 'Bearer super_admin').send({ password: 'private' }).expect(500);
  assert.ok(res.headers['x-request-id']);
  assert.equal(entries[0].requestId, res.headers['x-request-id']);
  assert.doesNotMatch(JSON.stringify([entries, res.body]), /private/);
});

test('CORS allows configured development origins only', async () => {
  const app = api();
  await request(app).options('/api/admin/create-user').set('Origin', 'http://localhost:5173')
    .expect(204).expect('Access-Control-Allow-Origin', 'http://localhost:5173');
  const response = await request(app).options('/api/admin/create-user').set('Origin', 'https://other.example');
  assert.equal(response.headers['access-control-allow-origin'], undefined);
});

test('validates configuration and defaults production to same origin', () => {
  assert.throws(() => parseConfig({ PORT: 'invalid' }), /PORT/);
  assert.throws(() => parseConfig({ CORS_ORIGINS: '*' }), /CORS_ORIGINS/);
  assert.throws(() => parseConfig({ NODE_ENV: 'production' }), /Firebase/);
  const env = { NODE_ENV: 'production', FIREBASE_PROJECT_ID: 'demo' };
  assert.throws(() => parseConfig(env), /API_KEY/);
  assert.deepEqual(parseConfig({ ...env, FIREBASE_WEB_API_KEY: 'demo' }).origins, []);
});
