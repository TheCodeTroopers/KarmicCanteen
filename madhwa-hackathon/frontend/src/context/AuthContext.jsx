import { useEffect, useState } from 'react';
import { onAuthStateChanged, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { doc } from 'firebase/firestore';
import { auth, db } from '../firebase/config';
import { api, apiEnabled } from '../utils/api';
import { cacheDocument, clearAccountCache, docCacheKey, getCachedDocument, getDocWithCache } from '../utils/indexedDbCache';
import { normalizeRole, ROLES } from '../utils/roles';
import notificationService from '../utils/notificationService';
import { AuthContext } from './useAuth';

async function loadRole(user, signal) {
  const key = docCacheKey('users', user.uid);
  if (!apiEnabled('SESSION')) {
    const profile = await getDocWithCache(doc(db, 'users', user.uid), key, {
      sanitize: data => ({ role: data.role, disabled: data.disabled === true, status: data.status })
    });
    if (profile.error?.code === 'permission-denied') throw profile.error;
    if (profile.data?.disabled === true || profile.data?.status === 'inactive') {
      await clearAccountCache(user.uid);
      throw new Error('Your account has been deactivated. Contact an administrator.');
    }
    return normalizeRole(profile.data?.role);
  }

  try {
    const profile = await api('/auth/me', { signal, timeout: 10000 });
    if (profile.uid !== user.uid) throw new Error('Unexpected account profile.');
    const role = normalizeRole(profile.role);
    if (!signal.aborted) await cacheDocument(key, { role });
    return role;
  } catch (err) {
    // An explicit refusal must never be overridden by a previously cached role.
    if ([401, 403].includes(err.status)) await clearAccountCache(user.uid);
    if (!signal.aborted && ['network', 'timeout'].includes(err.code) && !navigator.onLine) {
      const role = normalizeRole((await getCachedDocument(key))?.role);
      if (role) return role;
    }
    throw err;
  }
}

export const AuthProvider = ({ children }) => {
  const [currentUser, setCurrentUser] = useState(null);
  const [userRole, setUserRole] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active;
    let lastUid;
    const timeout = setTimeout(() => setLoading(false), 10000);
    const resolve = async user => {
      clearTimeout(timeout);
      active?.abort();
      active = new AbortController();
      const { signal } = active;
      if (lastUid && lastUid !== user?.uid) void clearAccountCache(lastUid);
      lastUid = user?.uid;
      setCurrentUser(user);
      setUserRole(null);
      setError(null);
      setLoading(Boolean(user));
      if (!user) return;

      try {
        const role = await loadRole(user, signal);
        if (signal.aborted || auth.currentUser !== user) return;
        setUserRole(role);
        if (role && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          void notificationService.registerFcmToken();
        }
      } catch (err) {
        if (!signal.aborted) setError(err.message || 'Could not load your account.');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    const unsubscribe = onAuthStateChanged(auth, resolve, err => {
      resolve(null);
      setError(err.message || 'Authentication failed.');
    });
    const reconnect = () => {
      if (apiEnabled('SESSION') && auth.currentUser) resolve(auth.currentUser);
    };
    window.addEventListener('online', reconnect);
    return () => {
      clearTimeout(timeout);
      active?.abort();
      unsubscribe();
      window.removeEventListener('online', reconnect);
    };
  }, []);

  const login = (email, password) => signInWithEmailAndPassword(auth, email, password);
  const logout = async () => {
    try {
      await notificationService.removeFcmToken();
    } finally {
      await signOut(auth);
    }
  };

  const value = {
    currentUser, userRole, loading, error, login, logout,
    isEmployee: userRole === ROLES.EMPLOYEE,
    isAdmin: userRole === ROLES.ADMIN,
    isSuperAdmin: userRole === ROLES.SUPER_ADMIN
  };
  return (
    <AuthContext.Provider value={value} key={currentUser?.uid}>
      {children}
    </AuthContext.Provider>
  );
};
