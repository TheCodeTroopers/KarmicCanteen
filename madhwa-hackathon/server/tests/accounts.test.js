const { test } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const express = require('express');
const { createApp } = require('../dist/src/app');
const { parseConfig } = require('../dist/src/config');

const root = { uid: 'owner', role: 'super_admin' };
const employee = { name: 'Test', email: 'Test@example.test', employeeId: 'a1', password: 'example' };

// In-memory Firebase doubles support deterministic failures between Auth and Firestore.
function setup(vercel = false) {
  const prefix = vercel ? '../core/' : '../dist/core/';
  const { accountService } = require(prefix + 'accounts');
  const { AppError, authorize } = require(prefix + 'identity');
  const profiles = new Map();
  const accounts = new Map();
  const audit = [];
  const fail = {};
  let id = 0;
  const auth = {
    async createUser({ email, displayName }) {
      if ([...accounts.values()].some(user => user.email === email)) {
        throw Object.assign(new Error(), { code: 'auth/email-already-exists' });
      }
      const uid = 'u' + ++id;
      accounts.set(uid, { email, displayName });
      return { uid };
    },
    async getUser(uid) { return accounts.get(uid); },
    async updateUser(uid, fields) { Object.assign(accounts.get(uid), fields); },
    async deleteUser(uid) {
      if (!accounts.delete(uid)) throw Object.assign(new Error(), { code: 'auth/user-not-found' });
    }
  };
  function snapshot(uid) {
    const data = profiles.get(uid);
    return { id: uid, exists: !!data, data: () => data, get: key => data?.[key], updateTime: 1 };
  }
  function collection(name) {
    assert.ok(['users', 'accountAudit'].includes(name));
    let ids = [...profiles.keys()].sort();
    return {
      doc(uid) { return { name, uid, get: async () => snapshot(uid) }; },
      where(field, op, value) {
        ids = ids.filter(uid => op === 'in' ? value.includes(profiles.get(uid)[field]) : profiles.get(uid)[field] === value);
        return this;
      },
      orderBy(field) { assert.equal(field, '__name__'); return this; },
      startAfter(uid) { ids = ids.filter(id => id > uid); return this; },
      limit(size) { ids = ids.slice(0, size); return this; },
      async get() { return { docs: ids.map(snapshot) }; }
    };
  }
  const firestore = () => ({
    collection,
    async runTransaction(fn) {
      const writes = [];
      await fn({
        get: query => query.get(),
        create: (ref, data) => writes.push(() => {
          if (ref.name === 'accountAudit') return audit.push(data);
          if (profiles.has(ref.uid)) throw Object.assign(new Error('Document already exists'), { code: 6 });
          profiles.set(ref.uid, data);
        }),
        update: (ref, data) => writes.push(() => Object.assign(profiles.get(ref.uid), data)),
        delete: ref => writes.push(() => profiles.delete(ref.uid))
      });
      if (fail.write) throw new Error('offline');
      for (const write of writes) write();
    }
  });
  firestore.FieldValue = { serverTimestamp: () => 123 };
  firestore.FieldPath = { documentId: () => '__name__' };
  const admin = { firestore, auth: () => auth };
  const authenticate = async token => ({ uid: 'owner', role: token });
  const core = { admin, authenticate, AppError, assertSuperAdmin: authorize(authenticate, 'accounts'),
    ...accountService(admin, () => 'temporary', async () => {
      if (fail.mail) throw new Error('offline');
    }) };
  let app;
  if (vercel) {
    const path = require.resolve('../core/userManager');
    require.cache[path] = { id: path, loaded: true, exports: core };
    app = express();
    app.use(express.json());
    app.all('/api/v1/users', require('../../api/v1/users/index'));
    const member = require('../../api/v1/users/[uid]');
    app.all('/api/v1/users/:uid', (req, res) => {
      req.query.uid = req.params.uid;
      return member(req, res);
    });
    delete require.cache[path];
  } else {
    app = createApp(parseConfig({}), core, async () => true, () => {});
  }
  const call = (method, path = '', role = 'super_admin') =>
    request(app)[method]('/api/v1/users' + path).set('Authorization', 'Bearer ' + role);
  return { call, core, accounts, profiles, audit, fail };
}

for (const adapter of ['Express', 'Vercel']) {
  test(adapter + ' paginates safe profiles and protects every directory operation', async () => {
    const { call, profiles, accounts, audit } = setup(adapter === 'Vercel');
    for (const role of ['admin', 'employee']) {
      for (const [method, path] of [['get', ''], ['get', '/u1'], ['post', ''], ['patch', '/u1'],
        ['delete', '/u1'], ['post', '/bulk']]) await call(method, path, role).expect(403);
    }
    profiles.set('legacy', { role: 'student', private: 'secret', uid: 'forged' });
    await call('post').send(employee).expect(201);
    const first = await call('get', '?role=employee&limit=1').expect(200);
    assert.equal(first.body.data.nextCursor, 'legacy');
    assert.equal(first.body.data.users[0].role, 'employee');
    assert.equal(first.body.data.users[0].uid, 'legacy');
    assert.doesNotMatch(first.text, /secret|forged/);
    const last = await call('get', '?after=legacy&limit=1').expect(200);
    assert.equal(last.body.data.nextCursor, null);
    assert.equal(last.body.data.users[0].employeeId, 'A1');
    await call('get', '?limit=101').expect(400);
    await call('get', '?role=invalid').expect(400);
    await call('get', '/absent').expect(404);
    await call('get', '/u1%2Fprivate').expect(400);
    await call('patch', '/u1').send({ name: 'Changed' }).expect(200);
    const result = await call('get', '/u1').expect(200);
    assert.equal(result.body.data.name, 'Changed');
    await call('delete', '/u1').expect(200);
    assert.equal(accounts.size, 0);
    assert.deepEqual(audit.map(entry => entry.action), ['create', 'update', 'delete']);
    assert.ok(audit.every(entry => entry.actorUid === 'owner' && entry.targetUid === 'u1'));
    assert.doesNotMatch(JSON.stringify(audit), /example|password/i);
    await call('post', '/bulk').send({ employees: [employee] }).expect(200);
  });
}

test('invalid inputs and protected targets never mutate accounts', async () => {
  const { call, profiles, accounts, audit } = setup();
  await call('post').send({ ...employee, role: 'super_admin' }).expect(400);
  await call('post').send({ ...employee, employeeId: ' ' }).expect(400);
  await call('post').send({ ...employee, role: 'admin', employeeId: '' }).expect(201);
  await call('patch', '/u1').send({ role: 'super_admin' }).expect(403);
  await call('patch', '/u1').send({ email: 42 }).expect(400);
  await call('delete', '/owner').expect(400);
  await call('delete', '/unknown').expect(404);
  profiles.set('other', { role: 'super_admin' });
  await call('delete', '/other').expect(403);
  assert.equal(accounts.size, 1);
  assert.equal(audit.length, 1);
});

test('bulk import reports duplicates, malformed rows and setup email failure independently', async () => {
  const { core, fail, accounts, audit } = setup();
  fail.mail = true;
  const result = await core.bulkCreateUserAccountsCore(root, [employee, null, employee,
    { ...employee, email: 'other@example.test', employeeId: ' A1 ' }, { ...employee, role: 'admin' }]);
  assert.equal(result.succeeded, 1);
  assert.equal(result.failed, 4);
  assert.equal(result.emailsSent, 0);
  assert.equal(result.details[0].success, true);
  assert.equal(accounts.size, 1);
  assert.equal(audit.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /temporary/);
});

test('failed profile writes compensate Auth changes and deletion can be retried', async () => {
  const { core, accounts, profiles, fail, audit } = setup();
  fail.write = true;
  await assert.rejects(core.createUserAccountCore(root, employee));
  assert.equal(accounts.size, 0);
  fail.write = false;
  const { uid } = await core.createUserAccountCore(root, employee);
  fail.write = true;
  await assert.rejects(core.updateUserAccountCore(root, uid, { name: 'New', email: 'new@example.test' }));
  assert.deepEqual(accounts.get(uid), { email: 'test@example.test', displayName: 'Test' });
  await assert.rejects(core.deleteUserAccountCore(root, uid));
  assert.ok(profiles.has(uid));
  assert.equal(accounts.size, 0);
  fail.write = false;
  await core.deleteUserAccountCore(root, uid);
  assert.equal(profiles.size, 0);
  assert.deepEqual(audit.map(entry => entry.action), ['create', 'delete']);
});

test('setUserStatusCore updates existing profile without recreating it, enforces roles and rolls back on failure', async () => {
  const { core, accounts, profiles, fail, audit } = setup();
  const { uid } = await core.createUserAccountCore(root, employee);
  const { uid: adminUid } = await core.createUserAccountCore(root, {
    ...employee, email: 'admin2@example.test', role: 'admin', employeeId: ''
  });

  // Block employee -> updates existing doc (keeps original fields!)
  const blocked = await core.setUserStatusCore({ uid: 'a1', role: 'admin' }, uid, true);
  assert.equal(blocked.status, 'inactive');
  assert.equal(accounts.get(uid).disabled, true);
  assert.equal(profiles.get(uid).email, 'test@example.test');
  assert.equal(profiles.get(uid).disabled, true);
  assert.equal(profiles.get(uid).status, 'inactive');

  // Admin cannot block another admin
  await assert.rejects(core.setUserStatusCore({ uid: 'a1', role: 'admin' }, adminUid, true), { status: 403 });
  // Cannot block self
  await assert.rejects(core.setUserStatusCore({ uid: adminUid, role: 'admin' }, adminUid, true), { status: 400 });

  // Super admin can block admin
  await core.setUserStatusCore(root, adminUid, true);
  assert.equal(accounts.get(adminUid).disabled, true);

  // Reactivate employee
  const active = await core.setUserStatusCore(root, uid, false);
  assert.equal(active.status, 'active');
  assert.equal(accounts.get(uid).disabled, false);
  assert.equal(profiles.get(uid).disabled, false);
  assert.equal(profiles.get(uid).status, 'active');

  // Roll back Auth disabled state if Firestore write fails
  fail.write = true;
  await assert.rejects(core.setUserStatusCore(root, uid, true));
  assert.equal(accounts.get(uid).disabled, false);
  assert.deepEqual(audit.map(entry => entry.action), ['create', 'create', 'deactivate', 'deactivate', 'activate']);
});
