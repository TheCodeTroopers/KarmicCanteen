import { bookingApiEnabled, bookings } from '../../utils/bookingApi';
// src/components/Employee/EmployeeDashboard.jsx
// Simple employee home: slim header (deadline + notifications bell), a strip
// for tomorrow's booking, a one-month calendar and My Orders.
import { useState, useEffect, useRef, useCallback } from 'react';
import { Routes, Route, NavLink, Navigate } from 'react-router-dom';
import { doc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { api } from '../../utils/api';
import { menuApiEnabled } from '../../utils/menuApi';
import { pollApi } from '../../utils/pollApi';
import { getCachedDocument } from '../../utils/indexedDbCache';
import { getDocWithCache, docCacheKey } from '../../utils/indexedDbCache';
import { useAuth } from '../../context/useAuth';
import { getLocalDateString, isSundayDate } from '../../utils/dateUtils';
import {
  getMealChoicesFromSelection,
  getSelectedMealLabels,
  isCancelledSelection,
} from '../../utils/mealSelectionUtils';
import { Clock, CheckCircle2, AlertTriangle, CalendarDays, History } from 'lucide-react';
import notificationService from '../../utils/notificationService';
import { sendEmployeeTestNotification, sendEmployeeEventNotification } from '../../utils/adminApi';
import MonthlyMealCalendar from './MonthlyMealCalendar';
import NotificationsPanel from './NotificationsPanel';
import MyOrders from './MyOrders';
import './EmployeeDashboard.css';

const getTomorrowDate = () => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return getLocalDateString(tomorrow);
};

const formatShortDate = (dateStr) => {
  const [year, month, day] = dateStr.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
};

const EmployeeDashboard = () => {
  const { currentUser } = useAuth();
  const [tomorrowStr, setTomorrowStr] = useState(getTomorrowDate);
  // Labels of the meals booked for tomorrow; null = not booked
  const [tomorrowMeals, setTomorrowMeals] = useState(null);
  const [deadlineHour, setDeadlineHour] = useState(21);
  const [deadlineMinute, setDeadlineMinute] = useState(0);
  // True once the deadline setting has been read (or failed to load)
  const [deadlineLoaded, setDeadlineLoaded] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [message, setMessage] = useState({ type: '', text: '' });
  const [offline, setOffline] = useState(false);
  const [notificationPermission, setNotificationPermission] = useState(
    notificationService.isSupported() ? Notification.permission : 'unsupported'
  );
  const [enablingNotifications, setEnablingNotifications] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [showDeadlineWarning, setShowDeadlineWarning] = useState(false);
  const warningShownRef = useRef(false);
  const reminderScheduledRef = useRef(false);
  const [ordersRefreshTrigger, setOrdersRefreshTrigger] = useState(0);
  // Asks the calendar to open a date's booking panel
  const [openRequest, setOpenRequest] = useState(null);

  const showMessage = useCallback((type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 5000);
  }, []);

  // ---------- Deadline ----------
  useEffect(() => {
    if (menuApiEnabled) {
      return pollApi({
        interval: 60000,
        async read(signal) {
          try {
            return await api('/settings', { signal });
          } catch (err) {
            if (!['timeout', 'network'].includes(err.code)) throw err;
            const cached = await getCachedDocument('api:menuSnapshot');
            if (!cached) throw err;
            return cached.settings;
          }
        },
        onData(settings) {
          setDeadlineHour(settings.deadlineHour);
          setDeadlineMinute(settings.deadlineMinute);
          setDeadlineLoaded(true);
        },
        onError: err => showMessage('error', err.message)
      }).stop;
    }
    const fetchDeadlineSettings = async () => {
      try {
        const { data, exists, fromCache } = await getDocWithCache(
          doc(db, 'settings', 'deadline'),
          docCacheKey('settings', 'deadline')
        );
        if (fromCache) setOffline(true);
        if (exists) {
          setDeadlineHour(data.deadlineHour ?? 21);
          setDeadlineMinute(data.deadlineMinute ?? 0);
        }
      } catch (error) {
        console.error('Error fetching deadline settings:', error);
      } finally {
        setDeadlineLoaded(true);
      }
    };
    fetchDeadlineSettings();
  }, [showMessage]);

  const deadlineMinutes = deadlineHour * 60 + deadlineMinute;
  const nowMinutes = now.getHours() * 60 + now.getMinutes();
  const deadlinePassed = nowMinutes >= deadlineMinutes;

  const formatDeadlineTime = () => {
    const period = deadlineHour >= 12 ? 'PM' : 'AM';
    const displayHour = deadlineHour === 0 ? 12 : deadlineHour > 12 ? deadlineHour - 12 : deadlineHour;
    return `${displayHour}:${String(deadlineMinute).padStart(2, '0')} ${period}`;
  };

  const getTimeUntilDeadline = () => {
    const diff = deadlineMinutes - nowMinutes;
    if (diff <= 0) return null;
    const hours = Math.floor(diff / 60);
    const minutes = diff % 60;
    return hours > 0 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
  };

  // ---------- Tomorrow's booking ----------
  const loadTomorrowBooking = useCallback(async () => {
    if (!currentUser) return;
    const dateStr = getTomorrowDate();
    try {
      const { data, exists, fromCache } = bookingApiEnabled
        ? (await bookings.read(currentUser.uid, [dateStr]))(dateStr)
        : await getDocWithCache(
          doc(db, 'mealSelections', dateStr, 'users', currentUser.uid),
          docCacheKey('mealSelections', dateStr, 'users', currentUser.uid)
        );
      if (fromCache) setOffline(true);
      if (exists && data && !isCancelledSelection(data)) {
        const labels = getSelectedMealLabels(getMealChoicesFromSelection(data));
        setTomorrowMeals(labels.length > 0 ? labels : null);
      } else {
        setTomorrowMeals(null);
      }
    } catch (error) {
      console.error('Error loading tomorrow booking:', error);
    }
  }, [currentUser]);

  useEffect(() => {
    loadTomorrowBooking();
    if (!bookingApiEnabled) return;
    window.addEventListener('online', loadTomorrowBooking);
    return () => window.removeEventListener('online', loadTomorrowBooking);
  }, [loadTomorrowBooking, ordersRefreshTrigger, tomorrowStr]);

  // Every minute: refresh the countdown, notice midnight, and warn 10 minutes
  // before the cutoff. Waits for the real deadline so the 9 PM placeholder
  // can't trigger a false warning.
  useEffect(() => {
    if (!deadlineLoaded) return undefined;

    const tick = () => {
      const current = new Date();
      setNow(current);

      const nextTomorrow = getTomorrowDate();
      setTomorrowStr((prev) => {
        if (prev !== nextTomorrow) warningShownRef.current = false;
        return nextTomorrow;
      });

      const minutesNow = current.getHours() * 60 + current.getMinutes();
      const inWarningWindow =
        minutesNow >= deadlineMinutes - 10 && minutesNow < deadlineMinutes;
      if (inWarningWindow && !warningShownRef.current) {
        warningShownRef.current = true;
        setShowDeadlineWarning(true);

        const notifiedKey = `karmic_deadline_notified_${currentUser?.uid}:${nextTomorrow}`;
        let alreadyNotified = false;
        try {
          alreadyNotified = Boolean(localStorage.getItem(notifiedKey));
          localStorage.setItem(notifiedKey, '1');
        } catch {
          // Storage unavailable; may notify again this session
        }
        if (!alreadyNotified) {
          const timeRemaining = `${deadlineMinutes - minutesNow} minutes`;
          sendEmployeeEventNotification({
            type: 'deadline_reminder',
            date: nextTomorrow,
            timeRemaining,
          }).catch((err) => {
            console.warn('Deadline reminder push skipped:', err?.message || err);
          });
        }
      }
    };

    tick();
    const timer = setInterval(tick, 60000);
    return () => clearInterval(timer);
  }, [deadlineLoaded, deadlineMinutes, currentUser?.uid]);

  // ---------- Notifications ----------
  const scheduleMorningReminder = useCallback(() => {
    if (reminderScheduledRef.current) return;
    reminderScheduledRef.current = true;
    notificationService.scheduleMorningReminder(() => {
      notificationService.showMorningReminder(true);
    });
  }, []);

  useEffect(() => {
    if (!currentUser || !notificationService.isSupported()) return;
    if (Notification.permission === 'granted') {
      scheduleMorningReminder();
      notificationService.registerFcmToken();
    }
  }, [currentUser, scheduleMorningReminder]);

  useEffect(() => {
    if (notificationPermission !== 'granted') return undefined;

    let unsubscribe = () => {};
    let active = true;

    notificationService
      .onForegroundMessage((payload) => {
        if (!active) return;
        const title = payload?.notification?.title || payload?.data?.title || 'Karmic Canteen';
        const body = payload?.notification?.body || payload?.data?.body || '';
        notificationService.showNotification(title, {
          body,
          icon: '/icons/pwa-192x192.png',
          tag: payload?.data?.tag || payload?.messageId || undefined,
        });
        if (body) showMessage('info', `${title}: ${body}`);
      })
      .then((unsub) => {
        if (active) unsubscribe = unsub;
        else unsub();
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [notificationPermission, showMessage]);

  const requestNotificationPermission = async () => {
    if (!notificationService.isSupported()) {
      showMessage('error', 'Notifications are not supported in this browser.');
      return;
    }

    setEnablingNotifications(true);
    try {
      const granted = await notificationService.requestPermission();
      setNotificationPermission(Notification.permission);

      if (granted) {
        scheduleMorningReminder();
        const token = await notificationService.registerFcmToken();
        showMessage(
          token ? 'success' : 'error',
          token ? 'Reminders turned on.' : 'Permission granted, but this device could not be registered.'
        );
      } else {
        showMessage('error', 'Notifications blocked. You can allow them in your browser settings.');
      }
    } finally {
      setEnablingNotifications(false);
    }
  };

  // Development only: push a test notification to this employee's devices
  const handleSendTest = async () => {
    setTestLoading(true);
    try {
      const result = await sendEmployeeTestNotification({
        title: 'Test Notification',
        body: 'This is a test push notification from Karmic Canteen.',
      });
      const stats = result?.data || result || {};
      const sentCount = stats.sentCount ?? 0;
      const failureCount = stats.failureCount ?? 0;
      if (sentCount === 0) {
        showMessage('error', failureCount > 0
          ? `Test notification failed (${failureCount} failed).`
          : 'No registered devices found. Turn on reminders first.');
      } else {
        showMessage('success', `Test notification sent to ${sentCount} device(s).`);
      }
    } catch (error) {
      showMessage('error', error?.message || 'Failed to send test notification.');
    } finally {
      setTestLoading(false);
    }
  };

  // ---------- Bookings changed elsewhere ----------
  const refreshBookings = () => setOrdersRefreshTrigger((prev) => prev + 1);

  const openTomorrow = () => {
    setOpenRequest({ date: tomorrowStr, nonce: Date.now() });
  };

  // ---------- Tomorrow strip content ----------
  const isTomorrowSunday = isSundayDate(tomorrowStr);
  const timeLeft = getTimeUntilDeadline();

  let tomorrowStatus;
  if (isTomorrowSunday) {
    tomorrowStatus = <span className="tomorrow-status is-muted">Holiday — no meals</span>;
  } else if (tomorrowMeals) {
    tomorrowStatus = (
      <span className="tomorrow-status is-booked">
        <CheckCircle2 size={15} /> {tomorrowMeals.join(', ')}
      </span>
    );
  } else if (deadlinePassed) {
    tomorrowStatus = <span className="tomorrow-status is-muted">Not booked · booking closed</span>;
  } else {
    tomorrowStatus = <span className="tomorrow-status is-open">Not booked yet</span>;
  }

  const tomorrowAction = isTomorrowSunday
    ? null
    : tomorrowMeals
      ? (deadlinePassed ? 'View' : 'Change')
      : (deadlinePassed ? null : 'Book now');

  return (
    <div className="employee-dashboard is-simple">
      <header className="simple-header">
        <h1 className="simple-title">Karmic Canteen</h1>
        <div className="simple-header-right">
          <span className={`deadline-chip ${deadlinePassed ? 'is-closed' : ''}`}>
            <Clock size={14} />
            {deadlinePassed
              ? `Closed for ${formatShortDate(tomorrowStr)}`
              : <>Closes {formatDeadlineTime()}{timeLeft && <span className="deadline-chip-left"> · {timeLeft}</span>}</>}
          </span>
          <NotificationsPanel
            permission={notificationPermission}
            enabling={enablingNotifications}
            onEnable={requestNotificationPermission}
            onSendTest={import.meta.env.DEV ? handleSendTest : null}
            testLoading={testLoading}
          />
        </div>
      </header>

      <nav className="employee-subnav" aria-label="Employee sections">
        <NavLink
          to="/employee"
          end
          className={({ isActive }) => `employee-subnav-link ${isActive ? 'is-active' : ''}`}
        >
          <CalendarDays size={16} />
          <span>Meal Booking</span>
        </NavLink>
        <NavLink
          to="/employee/history"
          className={({ isActive }) => `employee-subnav-link ${isActive ? 'is-active' : ''}`}
        >
          <History size={16} />
          <span>Meal History</span>
        </NavLink>
      </nav>

      {offline && (
        <div className="offline-banner">
          <AlertTriangle size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} />
          You're offline — showing the last saved data.
        </div>
      )}

      {message.text && (
        <div className={`message ${message.type}`} role="status">
          {message.type === 'success'
            ? <CheckCircle2 size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} />
            : <AlertTriangle size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} />}
          {message.text}
        </div>
      )}

      <Routes>
        <Route
          index
          element={
            <>
              {!isTomorrowSunday && (
                <div className="tomorrow-strip">
                  <div className="tomorrow-strip-info">
                    <span className="tomorrow-label">
                      <CalendarDays size={15} /> Tomorrow · {formatShortDate(tomorrowStr)}
                    </span>
                    {tomorrowStatus}
                  </div>
                  {tomorrowAction && (
                    <button
                      type="button"
                      className="tomorrow-action-btn"
                      onClick={openTomorrow}
                    >
                      {tomorrowAction}
                    </button>
                  )}
                </div>
              )}

              <MonthlyMealCalendar
                selectedDate={tomorrowStr}
                openRequest={openRequest}
                onBookingChanged={refreshBookings}
                refreshTrigger={ordersRefreshTrigger}
              />
            </>
          }
        />
        <Route
          path="history"
          element={
            <MyOrders
              deadlineHour={deadlineHour}
              deadlineMinute={deadlineMinute}
              onOrderCancelled={refreshBookings}
              onOrderUpdated={refreshBookings}
              refreshTrigger={ordersRefreshTrigger}
            />
          }
        />
        <Route path="*" element={<Navigate to="/employee" replace />} />
      </Routes>

      {showDeadlineWarning && (
        <div className="popup-overlay" onClick={() => setShowDeadlineWarning(false)}>
          <div className="popup-modal warning-popup" onClick={(e) => e.stopPropagation()}>
            <div className="popup-icon">
              <div className="warning-icon" style={{ display: 'flex', justifyContent: 'center' }}>
                <Clock size={48} style={{ color: 'var(--warning)' }} />
              </div>
            </div>
            <h2 className="popup-title warning-title">Booking closes soon</h2>
            <p className="popup-message">
              Booking for {formatShortDate(tomorrowStr)} closes at <strong>{formatDeadlineTime()}</strong>.
            </p>
            {!tomorrowMeals && !isTomorrowSunday && (
              <p className="popup-message warning-text">You haven't booked any meals for tomorrow yet.</p>
            )}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
              {!tomorrowMeals && !isTomorrowSunday && (
                <button
                  type="button"
                  className="btn btn-primary popup-close-btn"
                  onClick={() => { setShowDeadlineWarning(false); openTomorrow(); }}
                >
                  Book now
                </button>
              )}
              <button
                type="button"
                className="btn btn-secondary popup-close-btn"
                onClick={() => setShowDeadlineWarning(false)}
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

export default EmployeeDashboard;
