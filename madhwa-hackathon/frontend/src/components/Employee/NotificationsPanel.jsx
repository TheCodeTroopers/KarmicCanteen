// src/components/Employee/NotificationsPanel.jsx
// Bell button with a small dropdown holding canteen announcements and the
// "turn on notifications" prompt, so they don't crowd the main page.
import { useState, useEffect, useRef } from 'react';
import { collection, getDocs, query, where, orderBy, limit } from 'firebase/firestore';
import { auth, db } from '../../firebase/config';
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

const formatDate = (dateStr) =>
  new Date(dateStr).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

const NotificationsPanel = ({
  permission,          // 'default' | 'granted' | 'denied' | 'unsupported'
  enabling = false,
  onEnable,
  onSendTest = null,   // development only
  testLoading = false,
}) => {
  const [open, setOpen] = useState(false);
  const DISMISSED_KEY = 'dismissedAnnouncements:' + auth.currentUser?.uid;
  const SEEN_KEY = 'seenAnnouncements:' + auth.currentUser?.uid;
  const [announcements, setAnnouncements] = useState([]);
  const [dismissed, setDismissed] = useState(() => loadIdSet(DISMISSED_KEY));
  const [seen, setSeen] = useState(() => loadIdSet(SEEN_KEY));
  const wrapRef = useRef(null);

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
    const fetchAnnouncements = async () => {
      try {
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - MAX_AGE_DAYS);
        // timestamp is an ISO string, so string comparison orders by time
        const q = query(
          collection(db, 'announcements'),
          where('timestamp', '>=', cutoff.toISOString()),
          orderBy('timestamp', 'desc'),
          limit(MAX_ANNOUNCEMENTS)
        );
        const snapshot = await getDocs(q);
        setAnnouncements(snapshot.docs.map((d) => ({ id: d.id, ...d.data() })));
      } catch (error) {
        console.error('Error fetching announcements:', error);
      }
    };
    fetchAnnouncements();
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

  const visible = announcements.filter((a) => !dismissed.has(a.id));
  const unseenCount = visible.filter((a) => !seen.has(a.id)).length;
  const needsPermission = permission === 'default';
  const badgeCount = unseenCount + (needsPermission ? 1 : 0);

  const togglePanel = () => {
    const next = !open;
    setOpen(next);
    // Opening the panel marks the current announcements as read
    if (next && unseenCount > 0) {
      const nextSeen = new Set(seen);
      visible.forEach((a) => nextSeen.add(a.id));
      setSeen(nextSeen);
      saveIdSet(SEEN_KEY, nextSeen);
    }
  };

  const handleDismiss = (id) => {
    const next = new Set(dismissed);
    next.add(id);
    setDismissed(next);
    saveIdSet(DISMISSED_KEY, next);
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
    </div>
  );
};

export default NotificationsPanel;
