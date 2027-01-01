'use strict';

const { AppError } = require('./identity');
const { validateUid } = require('./users');

function reject(message) {
  throw new AppError(400, 'invalid-argument', message);
}

function requireSuperAdmin(caller) {
  if (caller.role !== 'super_admin') throw new AppError(403, 'permission-denied', 'Super admin required.');
}

function parseProfile(input, creating) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) reject('A user profile is required.');
  const profile = {};
  for (const key of ['name', 'email', 'employeeId', 'department']) {
    if (input[key] === undefined) continue;
    if (typeof input[key] !== 'string') reject('Invalid ' + key + '.');
    profile[key] = input[key].trim();
  }
  if ('name' in profile && !profile.name) reject('Full name cannot be empty.');
  if (creating || 'email' in profile) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(profile.email || '')) reject('A valid email address is required.');
    profile.email = profile.email.toLowerCase();
  }
  if (creating) {
    const role = input.role === undefined ? 'employee' : input.role;
    if (!['employee', 'admin'].includes(role)) reject('Only employee and admin accounts can be created.');
    profile.role = role;
  } else {
    if (input.role !== undefined) throw new AppError(403, 'permission-denied', 'Role changes are not permitted.');
    if (!Object.keys(profile).length) reject('No editable fields supplied.');
  }
  if (profile.employeeId) profile.employeeId = profile.employeeId.toUpperCase();
  const needsId = creating ? profile.role === 'employee' : 'employeeId' in profile;
  if (needsId && !profile.employeeId) {
    reject('Employee ID is required.');
  }
  return profile;
}

function authFailure(error) {
  if (error.code === 'auth/email-already-exists') {
    return new AppError(409, 'already-exists', 'An account with this email address already exists.');
  }
  if (['auth/invalid-password', 'auth/invalid-email', 'auth/invalid-display-name'].includes(error.code)) {
    return new AppError(400, 'invalid-argument', 'Invalid account details.');
  }
  return new AppError(500, 'internal', 'Authentication service operation failed.');
}

// Firebase Auth cannot participate in a Firestore transaction. Keep external
// side effects outside the retryable callback and compensate on write failure.
function accountService(admin, generatePassword, sendSetupEmail) {
  const db = () => admin.firestore();
  const timestamp = () => admin.firestore.FieldValue.serverTimestamp();

  async function commitProfile(caller, uid, action, data, before) {
    const store = db();
    const users = store.collection('users');
    const ref = users.doc(uid);
    const audit = store.collection('accountAudit').doc();
    await store.runTransaction(async tx => {
      for (const field of ['employeeId', 'email']) {
        if (!data[field] || data[field] === before?.get(field)) continue;
        const matches = await tx.get(users.where(field, '==', data[field]).limit(2));
        if (matches.docs.some(doc => doc.id !== uid)) {
          const label = field === 'email' ? 'email address' : 'employee ID';
          throw new AppError(409, 'already-exists', 'Another account already has this ' + label + '.');
        }
      }
      if (action === 'delete') tx.delete(ref, { lastUpdateTime: before.updateTime });
      else if (['update', 'deactivate', 'activate'].includes(action)) {
        tx.update(ref, data, { lastUpdateTime: before.updateTime });
      } else tx.create(ref, data);
      tx.create(audit, { actorUid: caller.uid, targetUid: uid, action, timestamp: timestamp() });
    });
  }

  async function compensate(uid, undo) {
    try {
      await undo();
    } catch (error) {
      console.error(JSON.stringify({ event: 'account-recovery-required', uid, code: error.code || 'unknown' }));
      throw new AppError(500, 'internal', 'Account recovery required.');
    }
  }

  async function create(caller, input, bulk) {
    const profile = parseProfile(input, true);
    if (bulk && (!profile.name || profile.role !== 'employee')) reject('A named employee is required.');
    if (bulk && !profile.department) profile.department = 'Engineering';
    const password = bulk ? generatePassword(24) : input.password;
    if (typeof password !== 'string' || password.length < 6) reject('Password must be at least 6 characters.');
    // Reject known conflicts before creating a Firebase identity. The transaction
    // repeats this check in case another import writes between these operations.
    if (profile.employeeId) {
      const existing = await db().collection('users').where('employeeId', '==', profile.employeeId).limit(1).get();
      if (existing.docs.length) throw new AppError(409, 'already-exists', 'Employee ID already exists.');
    }
    const account = await admin.auth().createUser({
      email: profile.email, password, ...(profile.name ? { displayName: profile.name } : {})
    }).catch(error => { throw authFailure(error); });
    try {
      await commitProfile(caller, account.uid, bulk ? 'bulk-create' : 'create', {
        ...profile, createdBy: caller.uid, createdAt: timestamp()
      });
    } catch (error) {
      await compensate(account.uid, () => admin.auth().deleteUser(account.uid));
      throw error;
    }
    return { uid: account.uid, id: account.uid, ...profile };
  }

  async function editableProfile(caller, uid) {
    requireSuperAdmin(caller);
    validateUid(uid);
    if (uid === caller.uid) throw new AppError(400, 'failed-precondition', 'Cannot modify your own account.');
    const doc = await db().collection('users').doc(uid).get();
    if (!doc.exists) throw new AppError(404, 'not-found', 'User profile not found.');
    if (!['employee', 'student', 'admin'].includes(doc.get('role'))) {
      throw new AppError(403, 'permission-denied', 'This account cannot be modified.');
    }
    return doc;
  }

  async function createUserAccountCore(caller, input) {
    requireSuperAdmin(caller);
    return create(caller, input, false);
  }

  async function updateUserAccountCore(caller, uid, input) {
    const before = await editableProfile(caller, uid);
    const profile = parseProfile(input, false);
    const changes = {};
    if (profile.email && profile.email !== before.get('email')) changes.email = profile.email;
    if (profile.name && profile.name !== before.get('name')) changes.displayName = profile.name;
    let previous;
    if (Object.keys(changes).length) {
      const user = await admin.auth().getUser(uid);
      previous = {};
      if (changes.email) previous.email = user.email;
      if (changes.displayName) previous.displayName = user.displayName ?? null;
      await admin.auth().updateUser(uid, changes).catch(error => { throw authFailure(error); });
    }
    try {
      await commitProfile(caller, uid, 'update', { ...profile, updatedAt: timestamp(), updatedBy: caller.uid }, before);
    } catch (error) {
      if (previous) await compensate(uid, () => admin.auth().updateUser(uid, previous));
      throw error;
    }
    return { uid, updated: true, message: 'Employee updated successfully.' };
  }

  async function deleteUserAccountCore(caller, uid) {
    const before = await editableProfile(caller, uid);
    try {
      await admin.auth().deleteUser(uid);
    } catch (error) {
      // A retry can finish removing the profile after an earlier Firestore failure.
      if (error.code !== 'auth/user-not-found') throw authFailure(error);
    }
    await commitProfile(caller, uid, 'delete', {}, before);
    return { uid, deleted: true };
  }

  async function setUserStatusCore(caller, uid, disabled) {
    if (!['admin', 'super_admin'].includes(caller.role)) {
      throw new AppError(403, 'permission-denied', 'Admin or super admin required.');
    }
    validateUid(uid);
    if (uid === caller.uid) throw new AppError(400, 'failed-precondition', 'Cannot modify your own account.');
    if (typeof disabled !== 'boolean') reject('A boolean disabled flag is required.');
    const before = await db().collection('users').doc(uid).get();
    if (!before.exists) throw new AppError(404, 'not-found', 'User profile not found.');
    const targetRole = before.get('role');
    if (!['employee', 'student', 'admin'].includes(targetRole)) {
      throw new AppError(403, 'permission-denied', 'This account cannot be modified.');
    }
    if (caller.role === 'admin' && targetRole === 'admin') {
      throw new AppError(403, 'permission-denied', 'Only super admins can change administrator status.');
    }
    const authUser = await admin.auth().getUser(uid).catch(error => { throw authFailure(error); });
    const previousDisabled = Boolean(authUser.disabled);
    await admin.auth().updateUser(uid, { disabled }).catch(error => { throw authFailure(error); });
    if (disabled && typeof admin.auth().revokeRefreshTokens === 'function') {
      await admin.auth().revokeRefreshTokens(uid).catch(error => { throw authFailure(error); });
    }
    const status = disabled ? 'inactive' : 'active';
    try {
      await commitProfile(
        caller,
        uid,
        disabled ? 'deactivate' : 'activate',
        { disabled, status, updatedAt: timestamp(), updatedBy: caller.uid },
        before
      );
    } catch (error) {
      await compensate(uid, () => admin.auth().updateUser(uid, { disabled: previousDisabled }));
      throw error;
    }
    return {
      uid,
      disabled,
      status,
      message: disabled ? 'Account blocked successfully.' : 'Account activated successfully.'
    };
  }

  async function bulkCreateUserAccountsCore(caller, employees) {
    requireSuperAdmin(caller);
    if (!Array.isArray(employees) || !employees.length) reject('An array of employee records is required.');
    const details = [];
    for (const row of employees) {
      let user;
      try {
        user = await create(caller, row, true);
      } catch (error) {
        const fields = {};
        for (const key of ['name', 'email', 'employeeId', 'department']) {
          fields[key] = typeof row?.[key] === 'string' ? row[key].trim() : '';
        }
        details.push({ ...fields, success: false, emailSent: false,
          message: error instanceof AppError && error.status < 500 ? error.message : 'Failed to create account.' });
        continue;
      }
      let emailSent = false;
      try {
        await sendSetupEmail(user.email);
        emailSent = true;
      } catch (error) {
        console.warn('Setup email delivery failed:', error.code || 'unknown');
      }
      details.push({ ...user, success: true, emailSent, message: emailSent
        ? 'Account created and password setup email sent.'
        : 'Account created, but password setup email failed. Retry delivery separately.' });
    }
    const succeeded = details.filter(item => item.success).length;
    return { total: details.length, succeeded, failed: details.length - succeeded,
      emailsSent: details.filter(item => item.emailSent).length, details };
  }

  return { createUserAccountCore, updateUserAccountCore, deleteUserAccountCore, setUserStatusCore, bulkCreateUserAccountsCore };
}

module.exports = { accountService };
