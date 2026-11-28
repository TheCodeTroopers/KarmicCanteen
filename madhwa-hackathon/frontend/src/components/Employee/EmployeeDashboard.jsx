// src/components/Employee/EmployeeDashboard.jsx
import React, { useState, useEffect, useRef } from 'react';
import { doc, setDoc, onSnapshot } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { getDocWithCache, cacheDocument, docCacheKey } from '../../utils/indexedDbCache';
import { useAuth } from '../../context/AuthContext';
import { getLocalDateString, isSundayDate, resolveDefaultMenuForDate } from '../../utils/dateUtils';
import {
  Clock, Bell, Calendar, Coffee, Soup, Cookie, ChefHat,
  Info, CheckCircle2, AlertTriangle, Utensils, Check, ClipboardCheck, ClipboardList
} from 'lucide-react';
import notificationService from '../../utils/notificationService';
import { sendEmployeeTestNotification, sendEmployeeEventNotification } from '../../utils/adminApi';
import MonthlyMealCalendar from './MonthlyMealCalendar';
import EmployeeAnnouncements from './EmployeeAnnouncements';
import MyOrders from './MyOrders';
import './EmployeeDashboard.css';

const MEAL_TYPES = [
  { key: 'breakfast', label: 'Breakfast', icon: Coffee },
  { key: 'lunch', label: 'Lunch', icon: Soup },
  { key: 'snacks', label: 'Snacks', icon: Cookie },
  { key: 'dinner', label: 'Dinner', icon: ChefHat },
];

const EMPTY_SELECTIONS = {
  breakfast: false,
  lunch: false,
  snacks: false,
  dinner: false
};

const EmployeeDashboard = () => {
  const { currentUser } = useAuth();
  const [menu, setMenu] = useState(null);
  const [showDefaultMenu, setShowDefaultMenu] = useState(false);
  const [viewMode, setViewMode] = useState('monthly');
  const [targetDate, setTargetDate] = useState(() => {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return getLocalDateString(tomorrow);
});
  const menuRef = useRef(null);
  const [defaultMenuDoc, setDefaultMenuDoc] = useState(null);
  const [staples, setStaples] = useState({
    breakfast: [],
    lunch: [],
    snacks: [],
    dinner: []
  });
  const [selections, setSelections] = useState(EMPTY_SELECTIONS);
  const [savedSelections, setSavedSelections] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deadlinePassed, setDeadlinePassed] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [deadlineHour, setDeadlineHour] = useState(21);
  const [deadlineMinute, setDeadlineMinute] = useState(0);
  // True once the deadline setting has been read (or failed to load)
  const [deadlineLoaded, setDeadlineLoaded] = useState(false);
  // "Tomorrow" as of the last check, used to detect midnight
  const tomorrowRef = useRef(getLocalDateString(new Date(Date.now() + 24 * 60 * 60 * 1000)));
  const [notificationPermission, setNotificationPermission] = useState(
    notificationService.isSupported() ? Notification.permission : 'unsupported'
  );
  const [fcmRegistered, setFcmRegistered] = useState(false);
  const [enablingNotifications, setEnablingNotifications] = useState(false);
  const [showNotificationBanner, setShowNotificationBanner] = useState(false);
  const [reminderScheduled, setReminderScheduled] = useState(false);
  const [testLoading, setTestLoading] = useState(false);
  const [showSuccessPopup, setShowSuccessPopup] = useState(false);
  const [showDeadlineWarning, setShowDeadlineWarning] = useState(false);
  const [warningShown, setWarningShown] = useState(false);
  const [offline, setOffline] = useState(false); // True when data was served from IndexedDB cache
  const [ordersRefreshTrigger, setOrdersRefreshTrigger] = useState(0);

  useEffect(() => {
    fetchDeadlineSettings();
    loadStaples();
    initializeNotifications();
  }, []);

  // Keep the assigned menu synchronized with admin changes in Firestore.
  useEffect(() => {
    const menuRef = doc(db, 'menus', targetDate);
    if (viewMode === 'daily') {
      setLoading(true);
    }

    const unsubscribe = onSnapshot(
      menuRef,
      { includeMetadataChanges: true },
      (snapshot) => {
        const menuData = snapshot.exists() ? snapshot.data() : null;
        const isValidMenu = menuData && menuData.date === targetDate;

        setOffline(snapshot.metadata.fromCache);
        setMenu(isValidMenu ? menuData : null);

        if (!isValidMenu && viewMode === 'daily') {
          showMessage(
            'info',
            snapshot.metadata.fromCache
              ? 'You are offline and no saved menu is available for tomorrow yet.'
              : 'No menu available for tomorrow yet. Please check back later.'
          );
        }

        setLoading(false);
      },
      (error) => {
        console.error('Error listening to tomorrow menu:', error);
        setMenu(null);
        setLoading(false);
        if (viewMode === 'daily') {
          showMessage('error', 'Failed to load menu. Please try again later.');
        }
      }
    );

    return () => unsubscribe();
  }, [targetDate, viewMode]);

  useEffect(() => {
    menuRef.current = menu;
  }, [menu]);

  useEffect(() => {
    if (currentUser) {
      loadUserSelections();
      if (notificationService.isSupported() && Notification.permission === 'granted') {
        notificationService.registerFcmToken().then((token) => {
          setFcmRegistered(Boolean(token));
        });
      }
    }
  }, [currentUser]);

  useEffect(() => {
    // Wait for the real deadline setting; checking against the 9:00 PM
    // placeholder could show a false "Deadline Approaching" warning.
    if (!deadlineLoaded) return undefined;

    checkDeadline();

    const timer = setInterval(() => {
      checkDeadline();

      // Only react when the calendar day actually changes (midnight), not
      // whenever the employee is viewing a date other than tomorrow.
      const nextTomorrow = new Date();
      nextTomorrow.setDate(nextTomorrow.getDate() + 1);
      const nextTomorrowStr = getLocalDateString(nextTomorrow);
      const previousTomorrowStr = tomorrowRef.current;

      if (nextTomorrowStr !== previousTomorrowStr) {
        console.log('New day detected - refreshing menu for the next day');
        tomorrowRef.current = nextTomorrowStr;
        // Follow the day change only if the employee was viewing "tomorrow"
        setTargetDate((current) => (current === previousTomorrowStr ? nextTomorrowStr : current));
        loadUserSelections();
      }
    }, 60000);

    return () => clearInterval(timer);
  }, [deadlineLoaded, deadlineHour, deadlineMinute, currentUser, targetDate]);

  const getTomorrowDate = () => {
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dateStr = getLocalDateString(tomorrow);
    console.log('Tomorrow date:', dateStr);
    return dateStr;
  };

  const formatDate = (dateStr) => {
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.toLocaleDateString('en-US', {
      weekday: 'long',
      year: 'numeric',
      month: 'long',
      day: 'numeric'
    });
  };

  const fetchDeadlineSettings = async () => {
    try {
      const settingsRef = doc(db, 'settings', 'deadline');
      const { data, exists, fromCache } = await getDocWithCache(
        settingsRef,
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

  const checkDeadline = () => {
    const now = new Date();
    const hours = now.getHours();
    const minutes = now.getMinutes();
    const currentMinutes = hours * 60 + minutes;
    const deadlineMinutes = deadlineHour * 60 + deadlineMinute;

    setDeadlinePassed(currentMinutes >= deadlineMinutes);

    const tenMinutesBeforeDeadline = deadlineMinutes - 10;
    if (currentMinutes >= tenMinutesBeforeDeadline && currentMinutes < deadlineMinutes && !warningShown && !deadlinePassed) {
      setShowDeadlineWarning(true);
      setWarningShown(true);

      const tomorrow = getTomorrowDate();
      const notifiedKey = `karmic_deadline_notified_${tomorrow}`;
      if (typeof window !== 'undefined' && !localStorage.getItem(notifiedKey)) {
        localStorage.setItem(notifiedKey, '1');
        const timeRemaining = getTimeUntilDeadline();
        if (notificationService.isSupported() && Notification.permission === 'granted') {
          notificationService.showDeadlineWarning(timeRemaining);
        }
        if (currentUser) {
          sendEmployeeEventNotification({
            type: 'deadline_reminder',
            date: tomorrow,
            timeRemaining
          }).catch((err) => {
            console.warn('Deadline reminder push skipped:', err?.message || err);
          });
        }
      }
    }
  };

  const getTimeUntilDeadline = () => {
    const now = new Date();
    const deadline = new Date();
    deadline.setHours(deadlineHour, deadlineMinute, 0, 0);

    if (now > deadline) {
      return 'Deadline passed';
    }

    const diff = deadline - now;
    const hours = Math.floor(diff / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

    return `${hours}h ${minutes}m remaining`;
  };


  const loadStaples = async () => {
    try {
      let ref = doc(db, 'menus', 'default');
      let data;
      let exists = false;
      let fromCache = false;

      // Try menus/default first
      ({ data, exists, fromCache } = await getDocWithCache(
        ref,
        docCacheKey('menus', 'default')
      ));

      if (fromCache) setOffline(true);

      // Try defaultMenu/config if menus/default doesn't exist
      if (!exists) {
        ref = doc(db, 'defaultMenu', 'config');

        ({ data, exists, fromCache } = await getDocWithCache(
          ref,
          docCacheKey('defaultMenu', 'config')
        ));

        if (fromCache) setOffline(true);
      }

      // Try dailyStaples/config as final fallback
      if (!exists) {
        ref = doc(db, 'dailyStaples', 'config');

        ({ data, exists, fromCache } = await getDocWithCache(
          ref,
          docCacheKey('dailyStaples', 'config')
        ));

        if (fromCache) setOffline(true);
      }

      if (exists && data) {
        setDefaultMenuDoc(data);
      }
    } catch (error) {
      console.error('Error loading default menu:', error);
    }
  };

  // Resolve weekday-specific default menu whenever defaultMenuDoc or targetDate changes
  useEffect(() => {
    const resolved = resolveDefaultMenuForDate(defaultMenuDoc, targetDate);
    setStaples(
      resolved || {
        breakfast: [],
        lunch: [],
        snacks: [],
        dinner: [],
      }
    );
  }, [defaultMenuDoc, targetDate]);

  // Normalize menu/staple items while preserving availability (ignores legacy quantity).
  const normalizeMenuItem = (item) => {
    if (typeof item === 'string') return { name: item.trim(), available: true };
    if (item && typeof item === 'object') {
      const name = String(item.name || '').trim();
      return { name, available: item.available !== false };
    }
    return { name: String(item || '').trim(), available: true };
  };

  const isTargetSunday = isSundayDate(targetDate);

  const getAvailableItems = (mealType) => {
    if (isTargetSunday) return [];

    // Date-specific menu takes priority over the recurring weekday default menu.
    const sourceItems = menu
      ? (menu[mealType] || [])
      : (staples[mealType] || []);

    const combined = sourceItems
      .map(normalizeMenuItem)
      .filter(item => item.name && item.available);

    const uniqueItems = [];
    const seen = new Set();

    combined.forEach(item => {
      const key = item.name.toLowerCase();

      if (!seen.has(key)) {
        seen.add(key);
        uniqueItems.push(item);
      }
    });

    return uniqueItems;
  };

  const loadUserSelections = async () => {
    if (!currentUser) return;

    try {
      const tomorrow = getTomorrowDate();
      const selectionRef = doc(db, 'mealSelections', tomorrow, 'users', currentUser.uid);
      const { data, exists, fromCache } = await getDocWithCache(
        selectionRef,
        docCacheKey('mealSelections', tomorrow, 'users', currentUser.uid)
      );

      if (fromCache) setOffline(true);

      if (exists && data) {
        const isCancelled = data.status === 'Cancelled' || data.status === 'cancelled';
        if ((data.date === tomorrow || !data.date) && !isCancelled) {
          const loaded = {
            breakfast: Array.isArray(data.breakfast)
              ? data.breakfast.length > 0
              : data.breakfast === true,

            lunch: Array.isArray(data.lunch)
              ? data.lunch.length > 0
              : data.lunch === true,

            snacks: Array.isArray(data.snacks)
              ? data.snacks.length > 0
              : data.snacks === true,

            dinner: Array.isArray(data.dinner)
              ? data.dinner.length > 0
              : data.dinner === true
          };
          setSelections(loaded);
          setSavedSelections(loaded);
        } else {
          resetSelections();
        }
      } else {
        resetSelections();
      }
    } catch (error) {
      console.error('Error loading selections:', error);
    }
  };

  const formatDeadlineTime = () => {
    const h = parseInt(deadlineHour);
    const m = parseInt(deadlineMinute);
    const period = h >= 12 ? 'PM' : 'AM';
    const displayHour = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${displayHour}:${m.toString().padStart(2, '0')} ${period}`;
  };

  const hasChanges = () => {
    if (!savedSelections) return true;

    return MEAL_TYPES.some(({ key }) =>
      selections[key] !== savedSelections[key]
    );
  };

  const initializeNotifications = async () => {
    if (!notificationService.isSupported()) {
      console.log('Notifications not supported in this browser');
      setNotificationPermission('unsupported');
      setFcmRegistered(false);
      return;
    }

    const currentPermission = Notification.permission;
    setNotificationPermission(currentPermission);

    if (currentPermission === 'default') {
      setShowNotificationBanner(true);
    }

    if (currentPermission === 'granted') {
      scheduleMorningReminder();
      const token = await notificationService.registerFcmToken();
      setFcmRegistered(Boolean(token));
    }
  };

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
        if (body) {
          showMessage('info', `${title}: ${body}`);
        }
      })
      .then((unsub) => {
        if (active) {
          unsubscribe = unsub;
        } else {
          unsub();
        }
      });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [notificationPermission]);

  const requestNotificationPermission = async () => {
    if (!notificationService.isSupported()) {
      showMessage('error', 'Push notifications are not supported in this browser.');
      return;
    }

    setEnablingNotifications(true);
    try {
      const granted = await notificationService.requestPermission();
      setNotificationPermission(Notification.permission);

      if (granted) {
        setShowNotificationBanner(false);
        scheduleMorningReminder();
        const token = await notificationService.registerFcmToken();
        setFcmRegistered(Boolean(token));
        if (token) {
          showMessage('success', 'Notifications enabled and device registered for push updates!');
        } else {
          showMessage('error', 'Notification permission granted, but FCM token registration failed.');
        }
      } else {
        setFcmRegistered(false);
        showMessage('error', 'Notification permission denied. You can enable it in browser settings.');
      }
    } finally {
      setEnablingNotifications(false);
    }
  };

  const scheduleMorningReminder = () => {
    if (reminderScheduled) return;

    notificationService.scheduleMorningReminder(() => {
      const hasMenu = menuRef.current !== null;
      notificationService.showMorningReminder(hasMenu);
    });

    setReminderScheduled(true);
    console.log('Morning reminder scheduled for 8:00 AM daily');
  };

  // Send a test push notification to the logged-in employee's registered devices
  const handleSendTest = async () => {
    if (!currentUser) {
      showMessage('error', 'User not authenticated.');
      return;
    }
    setTestLoading(true);
    try {
      const result = await sendEmployeeTestNotification({
        title: 'Test Notification',
        body: 'This is a test push notification from Karmic Canteen.',
      });
      const stats = result?.data || result || {};
      const sentCount = stats.sentCount ?? 0;
      const failureCount = stats.failureCount ?? 0;

      if (sentCount === 0 && failureCount === 0) {
        showMessage('error', 'No registered FCM tokens found for your account. Click Enable Notifications first.');
      } else if (failureCount > 0 && sentCount === 0) {
        showMessage('error', `Test notification failed (${failureCount} failed).`);
      } else if (failureCount > 0) {
        showMessage('success', `Test notification sent to ${sentCount} device(s) (${failureCount} failed).`);
      } else {
        showMessage('success', `Test notification sent successfully to ${sentCount} device(s)!`);
      }
    } catch (error) {
      console.error('Error sending test notification:', error);
      showMessage('error', error?.message || 'Failed to send test notification.');
    } finally {
      setTestLoading(false);
    }
  };

  const showConfirmationNotification = () => {
    if (notificationPermission === 'granted') {
      notificationService.showConfirmationNotification(selections);
    }
  };


  const handleSubmit = async () => {
    const tomorrow = getTomorrowDate();
    if (isSundayDate(tomorrow)) {
      showMessage('error', 'Sunday is a weekly holiday — meal booking is disabled.');
      return;
    }

    if (deadlinePassed) {
      showMessage(
        'error',
        `Selection deadline has passed (${formatDeadlineTime()}).`
      );
      return;
    }

    if (!currentUser) {
      showMessage('error', 'Please log in again.');
      return;
    }

    try {
      setSaving(true);

      const selectionRef = doc(
        db,
        'mealSelections',
        tomorrow,
        'users',
        currentUser.uid
      );

      // Save only meal-level preferences.
      const selectionData = {
        employeeId: currentUser.uid,
        userId: currentUser.uid,
        email: currentUser.email || '',
        date: tomorrow,

        breakfast: selections.breakfast === true,
        lunch: selections.lunch === true,
        snacks: selections.snacks === true,
        dinner: selections.dinner === true,

        status: 'Confirmed',
        timestamp: new Date().toISOString(),
        modified: savedSelections !== null
      };

      await setDoc(selectionRef, selectionData);

      await cacheDocument(
        docCacheKey(
          'mealSelections',
          tomorrow,
          'users',
          currentUser.uid
        ),
        selectionData
      );

      const updatedSelections = {
        breakfast: selectionData.breakfast,
        lunch: selectionData.lunch,
        snacks: selectionData.snacks,
        dinner: selectionData.dinner
      };

      setSelections(updatedSelections);
      setSavedSelections(updatedSelections);

      setOrdersRefreshTrigger(prev => prev + 1);

      showMessage('success', 'Meal preferences saved successfully!');
      setShowSuccessPopup(true);
      showConfirmationNotification();

      const selectedMealLabels = MEAL_TYPES
        .filter(({ key }) => updatedSelections[key])
        .map(({ label }) => label);
      sendEmployeeEventNotification({
        type: 'meal_submitted',
        date: tomorrow,
        meals: selectedMealLabels
      }).catch((err) => {
        console.warn('Meal submission push skipped:', err?.message || err);
      });

    } catch (error) {
      console.error('Error saving meal preferences:', error);
      showMessage('error', 'Failed to save preferences. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleMealToggle = (mealType) => {
    if (isTargetSunday) {
      showMessage('error', 'Sunday is a weekly holiday — meal booking is disabled.');
      return;
    }

    if (deadlinePassed) {
      showMessage(
        'error',
        'The deadline to select meals for tomorrow has passed.'
      );
      return;
    }

    setSelections(prev => ({
      ...prev,
      [mealType]: !prev[mealType]
    }));
  };


  const handleOrderCancelled = (cancelledDate) => {
    const tomorrow = getTomorrowDate();
    if (cancelledDate === tomorrow) {
      resetSelections();
      setSavedSelections(null);
    }
    // MyOrders calls this after the cancellation write has finished, so a
    // refresh is safe; it updates the calendar's booked markers.
    setOrdersRefreshTrigger(prev => prev + 1);
  };

  const handleOrderUpdated = (orderDate, newSelections) => {
    const tomorrow = getTomorrowDate();
    if (orderDate === tomorrow && newSelections) {
      const normalizedSelections = {
        breakfast: Array.isArray(newSelections.breakfast)
          ? newSelections.breakfast.length > 0
          : newSelections.breakfast === true,
        lunch: Array.isArray(newSelections.lunch)
          ? newSelections.lunch.length > 0
          : newSelections.lunch === true,
        snacks: Array.isArray(newSelections.snacks)
          ? newSelections.snacks.length > 0
          : newSelections.snacks === true,
        dinner: Array.isArray(newSelections.dinner)
          ? newSelections.dinner.length > 0
          : newSelections.dinner === true
      };
      setSelections(normalizedSelections);
      setSavedSelections(normalizedSelections);
    }
    setOrdersRefreshTrigger(prev => prev + 1);
  };

  const showMessage = (type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 5000);
  };

  const getSelectedCount = () => {
    return MEAL_TYPES.filter(({ key }) =>
      selections[key] === true
    ).length;
  };

  const resetSelections = () => {
    setSelections({ ...EMPTY_SELECTIONS });
    setSavedSelections({ ...EMPTY_SELECTIONS });
  };

  const mealTimings = {
    breakfast: { start: '8:30 AM', end: '10:00 AM' },
    lunch: { start: '1:00 PM', end: '2:30 PM' },
    snacks: { start: '5:00 PM', end: '6:30 PM' },
    dinner: { start: '8:00 PM', end: '9:30 PM' }
  };

  if (loading && viewMode === 'daily') {
    return (
      <div className="loading-container">
        <div className="spinner"></div>
        <p>Loading menu...</p>
      </div>
    );
  }

  return (
    <div className="employee-dashboard">
      <div className="dashboard-header">
        <div>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <ClipboardCheck size={28} style={{ color: 'var(--accent-primary)' }} />
            Employee Meal Selection
          </h1>
          <p className="subtitle">Pre-order meal preferences in advance for canteen kitchen preparation</p>
        </div>
        <div className="dashboard-header-right" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '6px' }}>
          <div style={{ fontSize: '13px', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <Calendar size={14} style={{ color: 'var(--accent-primary)' }} />
            <span><strong>Today:</strong> {formatDate(getLocalDateString())}</span>
          </div>
          <div className="deadline-info">
            <span className={`deadline-badge ${deadlinePassed ? 'expired' : 'active'}`} style={{ fontSize: '12px', padding: '4px 12px' }}>
              <Clock size={13} />
              {deadlinePassed ? 'Deadline Passed' : `${getTimeUntilDeadline()}`}
            </span>
          </div>
        </div>
      </div>

      {offline && (
        <div className="offline-banner">
          <AlertTriangle size={16} style={{ marginRight: '6px', verticalAlign: 'middle' }} />
          You're offline — showing the last saved data. Changes can't be synced until you're back online.
        </div>
      )}

      {showNotificationBanner && (
        <div className="notification-banner">
          <div className="notification-banner-content">
            <div className="notification-icon">
              <Bell size={20} style={{ color: 'var(--accent-primary)' }} />
            </div>
            <div className="notification-text">
              <strong>Enable Notifications</strong>
              <p>Get daily meal selection reminders and updates</p>
            </div>
            <div className="notification-actions">
              <button className="btn btn-primary btn-sm" onClick={requestNotificationPermission}>
                Enable
              </button>
              <button className="btn btn-secondary btn-sm" onClick={() => setShowNotificationBanner(false)}>
                Maybe Later
              </button>
            </div>
          </div>
        </div>
      )}

      <EmployeeAnnouncements />

      {/* Developer-only push diagnostics; employees use the Enable Notifications card */}
      {import.meta.env.DEV && (
      <section className="push-notification-card" aria-label="Push Notification Testing">
        <div className="push-notification-info">
          <div className="push-notification-title">
            <Bell size={18} style={{ color: 'var(--accent-primary)' }} />
            <span>Push Notification Testing</span>
          </div>
          <div className="push-notification-statuses">
            <span>
              Permission:{' '}
              <span
                className={`push-status-badge ${
                  notificationPermission === 'granted'
                    ? 'active'
                    : notificationPermission === 'denied' || notificationPermission === 'unsupported'
                    ? 'denied'
                    : ''
                }`}
              >
                {notificationPermission === 'granted'
                  ? 'Granted'
                  : notificationPermission === 'denied'
                  ? 'Denied'
                  : notificationPermission === 'unsupported'
                  ? 'Unsupported'
                  : 'Default'}
              </span>
            </span>
            <span>
              FCM Status:{' '}
              <span className={`push-status-badge ${fcmRegistered ? 'active' : ''}`}>
                {fcmRegistered ? 'Registered' : 'Not Registered'}
              </span>
            </span>
          </div>
        </div>
        <div className="push-notification-actions">
          <button
            className="btn btn-secondary btn-sm"
            onClick={requestNotificationPermission}
            disabled={enablingNotifications || notificationPermission === 'unsupported'}
          >
            {enablingNotifications
              ? 'Enabling...'
              : notificationPermission === 'granted' && fcmRegistered
              ? 'Refresh Registration'
              : 'Enable Notifications'}
          </button>
          <button
            className="btn btn-primary btn-sm"
            onClick={handleSendTest}
            disabled={testLoading || notificationPermission !== 'granted' || !fcmRegistered}
          >
            {testLoading ? 'Sending...' : 'Send Test Notification'}
          </button>
        </div>
      </section>
      )}

      {message.text && (
        <div className={`message ${message.type}`}>
          {message.type === 'success' ? (
            <CheckCircle2 size={16} style={{ marginRight: '6px', verticalAlign: 'middle', display: 'inline-block' }} />
          ) : (
            <AlertTriangle size={16} style={{ marginRight: '6px', verticalAlign: 'middle', display: 'inline-block' }} />
          )}{' '}
          {message.text}
        </div>
      )}

      <div className="date-card">
        <div className="date-card-inner">
          <div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: 'rgba(255, 255, 255, 0.18)', padding: '2px 10px', borderRadius: '12px', fontSize: '11px', fontWeight: '700', letterSpacing: '0.05em', textTransform: 'uppercase', marginBottom: '6px' }}>
              <span>PRE-ORDER FOR TOMORROW</span>
            </div>
            <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
              <Calendar size={22} style={{ color: 'white' }} />
              {formatDate(getTomorrowDate())}
            </h3>
            <p style={{ margin: '4px 0 0 0', fontSize: '13px', opacity: 0.9, display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Info size={14} />
              <span>Orders close at {formatDeadlineTime()} today ({formatDate(getLocalDateString())})</span>
            </p>
          </div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <div className="default-menu-toggle" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <label htmlFor="showDefaultMenu" style={{ fontSize: '13px', fontWeight: '600', color: 'white', cursor: 'pointer' }}>
                Show Default Menu
              </label>
              <input
                id="showDefaultMenu"
                type="checkbox"
                checked={showDefaultMenu}
                onChange={(e) => setShowDefaultMenu(e.target.checked)}
                style={{
                  width: '18px',
                  height: '18px',
                  cursor: 'pointer',
                  accentColor: 'var(--accent-primary)'
                }}
              />
            </div>
            <div className="view-toggle">
              <button
                className={`toggle-btn ${viewMode === 'monthly' ? 'active' : ''}`}
                onClick={() => setViewMode('monthly')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <Calendar size={14} /> Monthly
              </button>
              <button
                className={`toggle-btn ${viewMode === 'daily' ? 'active' : ''}`}
                onClick={() => setViewMode('daily')}
                style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
              >
                <Calendar size={14} /> Daily
              </button>
            </div>
          </div>
        </div>
      </div>

      {viewMode === 'monthly' ? (
        <MonthlyMealCalendar
          selectedDate={targetDate}
          onSelectDate={(dateStr) => setTargetDate(dateStr)}
          onSwitchToDaily={(dateStr) => {
            if (dateStr) setTargetDate(dateStr);
            setViewMode('daily');
          }}
          onBookingChanged={() => setOrdersRefreshTrigger(prev => prev + 1)}
          refreshTrigger={ordersRefreshTrigger}
        />
      ) : (
        <>

      {isTargetSunday ? (
        <div className="no-menu-card">
          <div className="empty-state">
            <span className="empty-icon">
              <AlertTriangle size={40} style={{ color: '#dc2626' }} />
            </span>
            <h3>Holiday – No Meals</h3>
            <p>Sunday is a permanent weekly holiday. No meals are served or bookable.</p>
          </div>
        </div>
      ) : !menu && !resolveDefaultMenuForDate(defaultMenuDoc, targetDate) && (
        <div className="no-menu-card">
          <div className="empty-state">
            <span className="empty-icon">
              <Utensils size={40} style={{ color: 'var(--text-tertiary)' }} />
            </span>
            <h3>No Menu Available</h3>
            <p>The menu for this date hasn't been published yet.</p>
            <p className="small-text">
              You can still select your meal preferences below.
            </p>
          </div>
        </div>
      )}

      <div className="meals-grid">
        {MEAL_TYPES.map(({ key, label, icon: Icon }) => {
          const availableItems = getAvailableItems(key);
          const isInterested = selections[key] === true;

          return (
            <div
              className={`meal-card ${isInterested ? 'selected' : ''}`}
              key={key}
            >
              <div className="meal-header">
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '12px'
                  }}
                >
                  <div className="meal-icon">
                    <Icon
                      size={20}
                      style={{ color: 'var(--accent-primary)' }}
                    />
                  </div>

                  <div>
                    <h3>{label}</h3>
                    <div className="meal-timing">
                      <Clock
                        size={12}
                        style={{
                          marginRight: '4px',
                          verticalAlign: 'middle'
                        }}
                      />
                      {mealTimings[key].start} - {mealTimings[key].end}
                    </div>
                  </div>
                </div>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    cursor: deadlinePassed ? 'not-allowed' : 'pointer'
                  }}
                >
                  <span style={{ fontSize: '13px', fontWeight: 600 }}>
                    {isInterested ? 'Interested' : 'Not Interested'}
                  </span>
                  <input
                    type="checkbox"
                    checked={isInterested}
                    onChange={() => handleMealToggle(key)}
                    disabled={isTargetSunday || deadlinePassed || saving || offline}
                    style={{
                      width: '20px',
                      height: '20px',
                      accentColor: 'var(--accent-primary)'
                    }}
                  />
                </label>
              </div>

              <div className="assigned-menu">
                <strong>Assigned Menu</strong>
                {availableItems.length > 0 ? (
                  <p>{availableItems.map(item => item.name).join(', ')}</p>
                ) : (
                  <p className="no-items">
                    Menu items have not been published yet.
                  </p>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="summary-section">
        <div className="summary-card">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <ClipboardList
              size={20}
              style={{ color: 'var(--accent-primary)' }}
            />
            Meal Preference Summary
          </h3>

          <div className="summary-stats">
            <div className="stat">
              <span className="stat-label">Meals Requested</span>
              <span className="stat-value">{getSelectedCount()} / 4</span>
            </div>

            {savedSelections && (
              <div className="stat">
                <span className="stat-label">Status</span>
                <span
                  className={`stat-value ${hasChanges() ? 'warning' : 'success'
                    }`}
                >
                  {hasChanges() ? 'Unsaved Changes' : 'Saved'}
                </span>
              </div>
            )}
          </div>

          <button
            className="btn btn-primary btn-full save-btn"
            onClick={handleSubmit}
            disabled={isTargetSunday || deadlinePassed || saving || !hasChanges() || offline}
          >
            {isTargetSunday
              ? 'Holiday – No Meals'
              : saving
                ? 'Saving...'
                : hasChanges()
                  ? 'Save Meal Preferences'
                  : 'No Changes'}
          </button>

          <p
            className="help-text"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              justifyContent: 'center'
            }}
          >
            <Info
              size={14}
              style={{ color: 'var(--accent-primary)' }}
            />
            <span>
              Meal selection closes at {formatDeadlineTime()} daily.
            </span>
          </p>
        </div>
      </div>
        </>
      )}

      {/* My Orders Section */}
      <MyOrders
        deadlineHour={deadlineHour}
        deadlineMinute={deadlineMinute}
        onOrderCancelled={handleOrderCancelled}
        onOrderUpdated={handleOrderUpdated}
        refreshTrigger={ordersRefreshTrigger}
      />

      {showSuccessPopup && (
        <div className="popup-overlay" onClick={() => setShowSuccessPopup(false)}>
          <div className="popup-modal" onClick={(e) => e.stopPropagation()}>
            <div className="popup-icon">
              <div className="success-checkmark">
                <div className="check-icon">
                  <span className="icon-line line-tip"></span>
                  <span className="icon-line line-long"></span>
                  <div className="icon-circle"></div>
                  <div className="icon-fix"></div>
                </div>
              </div>
            </div>
            <h2 className="popup-title">Success!</h2>
            <p className="popup-message">Your meal selections have been saved successfully.</p>
            <div className="popup-details">
              <div className="selected-meals-summary">
                <h3>Meals Selected</h3>
                <div className="meals-list">
                  {MEAL_TYPES.map(({ key, label, icon: Icon }) => (
                    <div
                      key={key}
                      className="meal-item-popup"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px'
                      }}
                    >
                      <Icon size={16} />

                      <span>
                        {label}: {selections[key] ? 'Interested' : 'Not Interested'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="popup-info">
                <p style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Check size={14} style={{ color: 'var(--success)' }} />
                  Saved for {formatDate(getTomorrowDate())}
                </p>
                <p style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Check size={14} style={{ color: 'var(--success)' }} />
                  Selection closes at {formatDeadlineTime()}
                </p>
              </div>
            </div>
            <button className="btn btn-primary popup-close-btn" onClick={() => setShowSuccessPopup(false)}>
              Done
            </button>
          </div>
        </div>
      )}

      {showDeadlineWarning && (
        <div className="popup-overlay" onClick={() => setShowDeadlineWarning(false)}>
          <div className="popup-modal warning-popup" onClick={(e) => e.stopPropagation()}>
            <div className="popup-icon">
              <div className="warning-icon" style={{ display: 'flex', justifyContent: 'center' }}>
                <Clock size={48} style={{ color: 'var(--warning)' }} />
              </div>
            </div>
            <h2 className="popup-title warning-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px' }}>
              <AlertTriangle size={24} style={{ color: 'var(--warning)' }} />
              Deadline Approaching!
            </h2>
            <p className="popup-message">
              The meal selection window is closing in <strong>10 minutes</strong>!
            </p>
            <div className="popup-details warning-details">
              <p style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Calendar size={14} />
                <span>Deadline: <strong>{formatDeadlineTime()}</strong></span>
              </p>
              <p style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Utensils size={14} />
                <span>Please complete your meal selection before the deadline.</span>
              </p>
              {getSelectedCount() === 0 && (
                <p className="warning-text" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <AlertTriangle size={14} style={{ color: 'var(--warning)' }} />
                  You haven't chosen any meals yet!
                </p>
              )}
            </div>
            <button className="btn btn-primary popup-close-btn" onClick={() => setShowDeadlineWarning(false)}>
              Got it!
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmployeeDashboard;