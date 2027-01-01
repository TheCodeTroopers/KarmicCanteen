// src/components/Employee/NotificationsPanel.jsx
// Bell button with a small dropdown holding canteen announcements and the
// "turn on notifications" prompt, so they don't crowd the main page.
import { useState, useEffect, useRef, useMemo } from 'react';
import { collection, onSnapshot, query, where, orderBy, limit } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/useAuth';
import { api, apiEnabled } from '../../utils/api';
import { pollApi } from '../../utils/pollApi';
import { Bell, Megaphone, X, BellRing } from 'lucide-react';
import './NotificationsPanel.css';

// Latest few announcements from the last 30 days
const MAX_ANNOUNCEMENTS = 5;
const MAX_AGE_DAYS = 30;

const loadIdSet = (key) => {
  try {
    return new Set(JSON.parse(localStorage.getItem(key) || '[]'));
  } catch {
    return new Set();
  }
};

const saveIdSet = (key, set) => {
  try {
    localStorage.setItem(key, JSON.stringify([...set]));
  } catch {
    // Storage unavailable (e.g. private mode); lasts for this session only
  }
};

const formatDate = (dateVal) => {
  if (!dateVal) return '';
  const d = typeof dateVal?.toDate === 'function' ? dateVal.toDate() : new Date(dateVal);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
};

const NotificationsPanel = ({
  permission,          // 'default' | 'granted' | 'denied' | 'unsupported'
  enabling = false,
  onEnable,
  onSendTest = null,   // development only
  testLoading = false,
}) => {
  const { currentUser } = useAuth();
  const uid = currentUser?.uid || null;
  const [open, setOpen] = useState(false);
  const DISMISSED_KEY = uid ? `dismissedAnnouncements:${uid}` : null;
  const SEEN_KEY = uid ? `seenAnnouncements:${uid}` : null;
  const [announcements, setAnnouncements] = useState([]);
  const [dismissed, setDismissed] = useState(() => (DISMISSED_KEY ? loadIdSet(DISMISSED_KEY) : new Set()));
  const [seen, setSeen] = useState(() => (SEEN_KEY ? loadIdSet(SEEN_KEY) : new Set()));
  const [popupItems, setPopupItems] = useState([]);
  const wrapRef = useRef(null);

  // Sync per-user read/dismissed lists whenever the authenticated user changes
  useEffect(() => {
    setDismissed(DISMISSED_KEY ? loadIdSet(DISMISSED_KEY) : new Set());
    setSeen(SEEN_KEY ? loadIdSet(SEEN_KEY) : new Set());
    setPopupItems([]);
  }, [DISMISSED_KEY, SEEN_KEY]);

  useEffect(() => {
    if (apiEnabled('ANNOUNCEMENTS')) {
      return pollApi({
        interval: 60000,
        read: signal => api('/announcements', { signal }),
        onData(rows) {
          const cutoff = new Date();
          cutoff.setDate(cutoff.getDate() - MAX_AGE_DAYS);
          const since = cutoff.toISOString();
          setAnnouncements(rows.filter(row => row.timestamp >= since).slice(0, MAX_ANNOUNCEMENTS));
        },
        onError: error => console.error('Error fetching announcements:', error)
      }).stop;
    }
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - MAX_AGE_DAYS);
    // timestamp is an ISO string, so string comparison orders by time
    const q = query(
      collection(db, 'announcements'),
      where('timestamp', '>=', cutoff.toISOString()),
      orderBy('timestamp', 'desc'),
      limit(MAX_ANNOUNCEMENTS)
    );
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setAnnouncements(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
      },
      (error) => {
        console.error('Error fetching announcements:', error);
      }
    );
    return () => unsubscribe();
  }, []);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return undefined;
    const onPointer = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const visible = useMemo(
    () => announcements.filter((a) => !dismissed.has(a.id)),
    [announcements, dismissed]
  );
  const unseenCount = useMemo(
    () => visible.filter((a) => !seen.has(a.id)).length,
    [visible, seen]
  );
  const needsPermission = permission === 'default';
  const badgeCount = unseenCount + (needsPermission ? 1 : 0);
  const showFloatingBox = !open && popupItems.length > 0;

  // Show each new announcement as a floating popup ONCE per user.
  // Persist its ID immediately when shown so even logging out without clicking
  // "Got it" will not show it again on the next login.
  useEffect(() => {
    if (!SEEN_KEY || visible.length === 0) return;
    const storedSeen = loadIdSet(SEEN_KEY);
    const fresh = visible.filter((a) => !storedSeen.has(a.id) && !seen.has(a.id));
    if (fresh.length === 0) return;

    const nextSeen = new Set([...storedSeen, ...seen, ...fresh.map((a) => a.id)]);
    saveIdSet(SEEN_KEY, nextSeen);
    setSeen(nextSeen);
    setPopupItems((prev) => {
      const existingIds = new Set(prev.map((a) => a.id));
      return [...fresh.filter((a) => !existingIds.has(a.id)), ...prev];
    });
  }, [SEEN_KEY, visible, seen]);

  const markAnnouncementsSeen = (items = visible) => {
    if (!items.length || !SEEN_KEY) return;
    const nextSeen = new Set([...loadIdSet(SEEN_KEY), ...seen]);
    items.forEach((a) => nextSeen.add(a.id));
    setSeen(nextSeen);
    saveIdSet(SEEN_KEY, nextSeen);
  };

  // Close floating announcement box on Escape
  useEffect(() => {
    if (!showFloatingBox) return undefined;
    const onKey = (e) => {
      if (e.key === 'Escape') setPopupItems([]);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [showFloatingBox]);

  const closeFloatingBox = () => {
    setPopupItems([]);
  };

  const togglePanel = () => {
    const next = !open;
    setOpen(next);
    if (next) {
      setPopupItems([]);
      if (unseenCount > 0) markAnnouncementsSeen(visible);
    }
  };

  const handleDismiss = (id) => {
    const next = new Set(dismissed);
    next.add(id);
    setDismissed(next);
    if (DISMISSED_KEY) saveIdSet(DISMISSED_KEY, next);
  };

  return (
    <div className="notif-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`notif-bell ${open ? 'is-open' : ''}`}
        onClick={togglePanel}
        aria-label={badgeCount > 0 ? `Notifications (${badgeCount} new)` : 'Notifications'}
        aria-expanded={open}
        aria-haspopup="dialog"
      >
        <Bell size={18} />
        {badgeCount > 0 && <span className="notif-badge">{badgeCount}</span>}
      </button>

      {open && (
        <div className="notif-panel" role="dialog" aria-label="Notifications">
          <div className="notif-panel-header">
            <strong>Notifications</strong>
            <button
              type="button"
              className="notif-close"
              onClick={() => setOpen(false)}
              aria-label="Close notifications"
            >
              <X size={16} />
            </button>
          </div>

          {needsPermission && (
            <div className="notif-permission">
              <BellRing size={18} />
              <div className="notif-permission-text">
                <strong>Turn on reminders</strong>
                <span>Get a reminder before booking closes.</span>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={onEnable}
                disabled={enabling}
              >
                {enabling ? 'Turning on…' : 'Turn on'}
              </button>
            </div>
          )}

          {permission === 'denied' && (
            <p className="notif-muted">
              Notifications are blocked. You can allow them in your browser settings.
            </p>
          )}

          {visible.length === 0 ? (
            <p className="notif-muted">No announcements right now.</p>
          ) : (
            <ul className="notif-list">
              {visible.map((a) => (
                <li key={a.id} className="notif-item">
                  <Megaphone size={16} className="notif-item-icon" />
                  <div className="notif-item-body">
                    <div className="notif-item-title">
                      <strong>{a.title}</strong>
                      <span>{formatDate(a.timestamp)}</span>
                    </div>
                    <p>{a.message}</p>
                  </div>
                  <button
                    type="button"
                    className="notif-dismiss"
                    onClick={() => handleDismiss(a.id)}
                    aria-label="Dismiss announcement"
                    title="Dismiss"
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          )}

          {onSendTest && permission === 'granted' && (
            <button
              type="button"
              className="btn btn-secondary btn-sm notif-dev-test"
              onClick={onSendTest}
              disabled={testLoading}
            >
              {testLoading ? 'Sending…' : 'Send test notification (dev)'}
            </button>
          )}
        </div>
      )}

      {showFloatingBox && (
        <div
          className="announcement-float-overlay"
          onClick={closeFloatingBox}
          role="dialog"
          aria-modal="true"
          aria-label="New announcement"
        >
          <div className="announcement-float-card" onClick={(e) => e.stopPropagation()}>
            <div className="announcement-float-header">
              <div className="announcement-float-badge">
                <Megaphone size={18} />
                <span>
                  {popupItems.length > 1
                    ? `${popupItems.length} New Announcements`
                    : 'New Announcement'}
                </span>
              </div>
              <button
                type="button"
                className="notif-close"
                onClick={closeFloatingBox}
                aria-label="Close announcement"
              >
                <X size={18} />
              </button>
            </div>

            <div className="announcement-float-list">
              {popupItems.map((a) => (
                <article key={a.id} className="announcement-float-item">
                  <div className="announcement-float-title-row">
                    <h3>{a.title}</h3>
                    <span>{formatDate(a.timestamp)}</span>
                  </div>
                  <p>{a.message}</p>
                </article>
              ))}
            </div>

            <div className="announcement-float-footer">
              <span className="announcement-float-hint">
                You can view this anytime in Notifications.
              </span>
              <button
                type="button"
                className="btn btn-primary"
                onClick={closeFloatingBox}
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default NotificationsPanel;
