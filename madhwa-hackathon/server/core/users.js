'use strict';

const { AppError } = require('./identity');

function invalid(message) {
  throw new AppError(400, 'invalid-argument', message);
}

function validateUid(uid) {
  if (typeof uid !== 'string' || !uid.trim() || uid.length > 128 ||
      uid.includes('/') || uid === '.' || uid === '..') invalid('Invalid user ID.');
  return uid;
}

function profile(doc) {
  if (!doc.exists) throw new AppError(404, 'not-found', 'User profile not found.');
  const { name, email, employeeId, department, role, disabled, status, createdAt, updatedAt } = doc.data();
  const isInactive = disabled === true || status === 'inactive';
  return {
    uid: doc.id, name: name || '', email: email || '', employeeId: employeeId || '',
    department: department || '', role: role === 'student' ? 'employee' : role ?? null,
    disabled: isInactive,
    status: isInactive ? 'inactive' : 'active',
    createdAt: createdAt?.toDate?.() ?? createdAt ?? null,
    updatedAt: updatedAt?.toDate?.() ?? updatedAt ?? null
  };
}

async function listUsers(admin, { limit = '25', after, role }) {
  if (typeof limit !== 'string' || !/^(?:[1-9]|[1-9][0-9]|100)$/.test(limit)) {
    invalid('Limit must be an integer from 1 to 100.');
  }
  const size = Number(limit);
  let query = admin.firestore().collection('users');
  if (role !== undefined) {
    if (!['employee', 'admin', 'super_admin'].includes(role)) invalid('Invalid role filter.');
    query = role === 'employee' ? query.where('role', 'in', ['employee', 'student'])
      : query.where('role', '==', role);
  }
  query = query.orderBy(admin.firestore.FieldPath.documentId());
  if (after !== undefined) query = query.startAfter(validateUid(after));
  const { docs } = await query.limit(size + 1).get();
  return {
    users: docs.slice(0, size).map(profile),
    nextCursor: docs.length > size ? docs[size - 1].id : null
  };
}

// One operation table keeps both HTTP adapters on the same contract.
const operations = {
  collection: {
    GET: (core, caller, req) => listUsers(core.admin, req.query),
    POST: (core, caller, req) => core.createUserAccountCore(caller, req.body)
  },
  member: {
    GET: async (core, caller, req, uid) =>
      profile(await core.admin.firestore().collection('users').doc(uid).get()),
    PATCH: (core, caller, req, uid) => core.updateUserAccountCore(caller, uid, req.body),
    DELETE: (core, caller, req, uid) => core.deleteUserAccountCore(caller, uid)
  },
  bulk: {
    POST: (core, caller, req) => core.bulkCreateUserAccountsCore(caller, req.body?.employees ?? req.body)
  }
};

async function usersRequest(core, caller, req, uid) {
  if (caller.role !== 'super_admin') throw new AppError(403, 'permission-denied', 'Super admin required.');
  const group = uid === undefined ? 'collection' : uid === 'bulk' && req.method === 'POST' ? 'bulk' : 'member';
  const routes = operations[group];
  if (!Object.hasOwn(routes, req.method)) {
    throw new AppError(405, 'method-not-allowed', 'Unsupported user management operation.');
  }
  if (group === 'member') validateUid(uid);
  const data = await routes[req.method](core, caller, req, uid);
  return { status: group === 'collection' && req.method === 'POST' ? 201 : 200, data };
}

module.exports = { usersRequest, validateUid };
