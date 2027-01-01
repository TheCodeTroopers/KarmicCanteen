import { bookingApiEnabled, bookings } from '../../utils/bookingApi';
// src/components/Employee/MyOrders.jsx
import { useState, useEffect, useCallback, useRef } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { getDocWithCache, cacheDocument, docCacheKey } from '../../utils/indexedDbCache';
import { useAuth } from '../../context/useAuth';
import { getLocalDateString } from '../../utils/dateUtils';
import { buildCancelledPayload, getSelectedMealLabels } from '../../utils/mealSelectionUtils';
import { sendEmployeeEventNotification } from '../../utils/adminApi';
import {
  CheckCircle2, XCircle,
  Coffee, Soup, Cookie, ChefHat, RefreshCw, Lock, AlertTriangle,
  Utensils, X, Pencil
} from 'lucide-react';
import { MAX_RANGE_DAYS } from '../../utils/bulkBooking';
import './MyOrders.css';

const MEAL_ICONS = {
  breakfast: Coffee,
  lunch: Soup,
  snacks: Cookie,
  dinner: ChefHat,
};

const MEAL_LABELS = {
  breakfast: 'Breakfast',
  lunch: 'Lunch',
  snacks: 'Snacks',
  dinner: 'Dinner',
};

const MEAL_KEYS = ['breakfast', 'lunch', 'snacks', 'dinner'];

// Supports both the new boolean format and historical array-based records.
const toMealPreference = (value) => {
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.length > 0;
  return false;
};

// Keep historical food-item names visible. New boolean records display a simple
// Interested label because employees no longer select individual menu items.
const toDisplayItems = (value, originalValue) => {
  if (typeof value === 'boolean') return value ? ['Interested'] : [];

  const source = Array.isArray(value) && value.length > 0
    ? value
    : (Array.isArray(originalValue) ? originalValue : []);

  return source.map(item => {
    if (typeof item === 'string') return item;
    if (item && typeof item === 'object') return item.name || '';
    return '';
  }).filter(Boolean);
};

// Display items per meal. A cancelled booking has all meals set to false, so
// show what was booked from cancelledMeals instead.
const getDisplayMeals = (data = {}) => {
  const result = {};
  MEAL_KEYS.forEach((key) => {
    const value = data[key];
    result[key] = value === false && data.cancelledMeals?.[key] === true
      ? ['Interested']
      : toDisplayItems(value, data.originalSelections?.[key]);
  });
  return result;
};

const toMealPreferences = (data = {}) => ({
  breakfast: toMealPreference(data.breakfast),
  lunch: toMealPreference(data.lunch),
  snacks: toMealPreference(data.snacks),
  dinner: toMealPreference(data.dinner),
});

const getDismissedOrdersKey = (uid) => `dismissed_orders_${uid || 'anonymous'}`;

const loadDismissedOrders = (uid) => {
  try {
    const raw = localStorage.getItem(getDismissedOrdersKey(uid));
    return new Set(JSON.parse(raw || '[]'));
  } catch {
    return new Set();
  }
};

const MyOrders = ({
  deadlineHour = 21,
  deadlineMinute = 0,
  onOrderCancelled,
  onOrderUpdated,
  refreshTrigger = 0
}) => {
  const { currentUser } = useAuth();
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [cancellingDate, setCancellingDate] = useState(null);
  const [activeTab, setActiveTab] = useState('upcoming'); // 'upcoming' | 'past' | 'all'
  const [showAllOrders, setShowAllOrders] = useState(false);
  const [bannerMessage, setBannerMessage] = useState({ type: '', text: '' });
  const [offline, setOffline] = useState(false);
  const [showExtendedHistory, setShowExtendedHistory] = useState(false);
  const [dismissedDates, setDismissedDates] = useState(() => loadDismissedOrders(currentUser?.uid));
  const [orderToRemove, setOrderToRemove] = useState(null);
  const [orderToCancel, setOrderToCancel] = useState(null);

  // Ref that is true while a cancellation Firestore write is in progress.
  // Any fetchOrders() triggered during this window is skipped — the optimistic
  // setOrders update is already correct and a stale re-fetch would undo it.
  const cancellingRef = useRef(false);

  // Edit Order state
  const [editingOrder, setEditingOrder] = useState(null);
  const [editSelections, setEditSelections] = useState({
    breakfast: false,
    lunch: false,
    snacks: false,
    dinner: false,
  });
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    setDismissedDates(loadDismissedOrders(currentUser?.uid));
  }, [currentUser?.uid]);

  const fetchOrders = useCallback(async (isManualRefresh = false, extended = showExtendedHistory) => {
    // Skip re-fetch while a cancellation write is still in progress to prevent
    // a stale Firestore read from overwriting the optimistic UI update.
    if (cancellingRef.current && !isManualRefresh) return;

    const uid = currentUser?.uid;
    if (!uid) return;
    if (isManualRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    setOffline(false);

    try {
      const datesToScan = [];
      const today = new Date();

      // Scan past days: 14 days standard, or 30 days if extended
      const pastDaysCount = extended ? 30 : 14;
      for (let i = pastDaysCount; i >= 1; i--) {
        const d = new Date(today);
        d.setDate(today.getDate() - i);
        datesToScan.push(getLocalDateString(d));
      }

      // Today
      datesToScan.push(getLocalDateString(today));

      // Scan upcoming days as far ahead as a date-range booking can reach,
      // so every booked day shows up here
      for (let i = 1; i <= MAX_RANGE_DAYS; i++) {
        const d = new Date(today);
        d.setDate(today.getDate() + i);
        datesToScan.push(getLocalDateString(d));
      }

      const lookup = bookingApiEnabled ? await bookings.read(uid, datesToScan) : null;
      const fetchPromises = datesToScan.map(async (dateStr) => {
        try {
          const docRef = doc(db, 'mealSelections', dateStr, 'users', uid);
          const cacheKey = docCacheKey('mealSelections', dateStr, 'users', uid);
          const result = lookup ? lookup(dateStr) : await getDocWithCache(docRef, cacheKey);

          if (result.fromCache) {
            setOffline(true);
          }

          if (!result.exists || !result.data) {
            return null;
          }

          const data = result.data;
          const isCancelled = String(data.status || '').toLowerCase() === 'cancelled';

          const displayMeals = getDisplayMeals(data);

          // Count meal types for boolean records (including what a cancelled
          // booking had), or individual food items for historical array records.
          const isBooleanFormat = MEAL_KEYS.some(key => typeof data[key] === 'boolean');
          const totalItemsCount = isBooleanFormat
            ? MEAL_KEYS.filter(key => displayMeals[key].length > 0).length
            : MEAL_KEYS.reduce((total, key) => total + displayMeals[key].length, 0);

          const hasNoMeals = totalItemsCount === 0;
          const effectiveStatus = isCancelled
            ? 'cancelled'
            : hasNoMeals
              ? 'empty'
              : (data.status || 'Confirmed');

          return {
            date: dateStr,
            status: effectiveStatus,
            timestamp: data.timestamp || null,
            cancelledAt: data.cancelledAt || data.cancellationTimestamp || null,
            cancellationTimestamp: data.cancellationTimestamp || data.cancelledAt || null,
            cancellationDate: data.cancellationDate || null,
            cancellationTime: data.cancellationTime || null,
            meals: displayMeals,
            totalItemsCount,
            rawDoc: data,
          };
        } catch (fetchErr) {
          console.warn(`[MyOrders] Failed reading order for ${dateStr}:`, fetchErr);
          return null;
        }
      });

      const results = await Promise.all(fetchPromises);
      const validOrders = results.filter(Boolean);

      setOrders(validOrders);
    } catch (err) {
      console.error('[MyOrders] Error fetching orders:', err);
      setBannerMessage({ type: 'error', text: 'Failed to load your orders. Please try again.' });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  // Use uid string (not the whole currentUser object) so the callback reference
  // only changes when the user actually logs in/out — not on every Auth token refresh.
  }, [currentUser?.uid, showExtendedHistory]);

  // Initial load and when the user changes
  useEffect(() => {
    fetchOrders();
    if (!bookingApiEnabled) return;
    const refresh = () => fetchOrders();
    window.addEventListener('online', refresh);
    return () => window.removeEventListener('online', refresh);
  }, [fetchOrders]);

  // Explicit refresh requested by the parent (e.g. after saving new selections)
  const prevRefreshTrigger = useRef(refreshTrigger);
  useEffect(() => {
    if (prevRefreshTrigger.current !== refreshTrigger) {
      prevRefreshTrigger.current = refreshTrigger;
      fetchOrders();
    }
  }, [refreshTrigger, fetchOrders]);

  useEffect(() => {
    if (bannerMessage.text) {
      const timer = setTimeout(() => {
        setBannerMessage({ type: '', text: '' });
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [bannerMessage]);

  const todayStr = getLocalDateString();
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowStr = getLocalDateString(tomorrow);

  const formatDate = (dateStr) => {
    if (!dateStr) return '';
    const [year, month, day] = dateStr.split('-').map(Number);
    const date = new Date(year, month - 1, day);
    return date.toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  };

  const formatDeadlineTime = () => {
    const h = parseInt(deadlineHour, 10);
    const m = parseInt(deadlineMinute, 10);
    const period = h >= 12 ? 'PM' : 'AM';
    const displayHour = h === 0 ? 12 : h > 12 ? h - 12 : h;
    return `${displayHour}:${m.toString().padStart(2, '0')} ${period}`;
  };

  // Cutoff is the day before the meal date
  const formatCancelCutoffDay = (dateStr) => {
    const [year, month, day] = dateStr.split('-').map(Number);
    const cutoffStr = getLocalDateString(new Date(year, month - 1, day - 1));
    if (cutoffStr === todayStr) return 'today';
    if (cutoffStr === tomorrowStr) return 'tomorrow';
    return `on ${formatDate(cutoffStr)}`;
  };

  const getRelativeBadge = (dateStr) => {
    if (dateStr === tomorrowStr) return { label: 'Tomorrow', className: 'badge-tomorrow' };
    if (dateStr === todayStr) return { label: 'Today', className: 'badge-today' };
    if (dateStr > tomorrowStr) return { label: 'Upcoming', className: 'badge-upcoming' };
    return { label: 'Past', className: 'badge-past' };
  };

  const checkEligibility = (order) => {
    if (String(order.status || '').toLowerCase() === 'cancelled') {
      return { eligible: false, reason: 'Already cancelled' };
    }

    // Today's order or past orders cannot be cancelled (deadlines were previous day)
    if (order.date <= todayStr) {
      return { eligible: false, reason: 'Order date has arrived or passed' };
    }

    const now = new Date();

    // Tomorrow's order: deadline is today at deadlineHour:deadlineMinute
    if (order.date === tomorrowStr) {
      const deadlineToday = new Date();
      deadlineToday.setHours(deadlineHour, deadlineMinute, 0, 0);

      if (now >= deadlineToday) {
        return { eligible: false, reason: 'Deadline passed' };
      }
      return { eligible: true };
    }

    // Future orders: deadline is day before the meal date at deadlineHour:deadlineMinute
    const [year, month, day] = order.date.split('-').map(Number);
    const cutoffDate = new Date(year, month - 1, day - 1, deadlineHour, deadlineMinute, 0, 0);

    if (now >= cutoffDate) {
      return { eligible: false, reason: 'Deadline passed' };
    }

    return { eligible: true };
  };

  const handleCancelOrder = async (order) => {
    const { eligible, reason } = checkEligibility(order);
    if (!eligible) {
      setBannerMessage({ type: 'error', text: `Cannot cancel: ${reason}.` });
      return;
    }

    // Guard: block any background re-fetches while we write + apply the optimistic update.
    // Cleared after 4 s — enough for Firestore to propagate the write so the next
    // manual or trigger-based fetch reads the correct cancelled status.
    cancellingRef.current = true;

    try {
      setCancellingDate(order.date);
      const selectionRef = doc(db, 'mealSelections', order.date, 'users', currentUser.uid);

      // All meals become false so no report counts a cancelled order;
      // what was booked is kept in cancelledMeals for the history.
      let cancelledDoc = buildCancelledPayload(order.rawDoc || {}, {
        uid: currentUser.uid,
        email: currentUser.email || '',
        dateStr: order.date
      });

      if (bookingApiEnabled) {
        cancelledDoc = await bookings.save(currentUser.uid, order.date, cancelledDoc, order.rawDoc);
      } else {
        await setDoc(selectionRef, cancelledDoc, { merge: true });
        await cacheDocument(docCacheKey('mealSelections', order.date, 'users', currentUser.uid), cancelledDoc);
      }

      // Keep the cancelled order visible in My Orders with 'cancelled' status
      setOrders(prev => prev.map(o => {
        if (o.date === order.date) {
          return {
            ...o,
            status: 'cancelled',
            cancelledAt: cancelledDoc.cancelledAt,
            cancellationTimestamp: cancelledDoc.cancellationTimestamp,
            cancellationDate: cancelledDoc.cancellationDate,
            cancellationTime: cancelledDoc.cancellationTime,
            meals: getDisplayMeals(cancelledDoc),
            rawDoc: cancelledDoc,
          };
        }
        return o;
      }));

      // Tell admins about the cancellation (best effort)
      if (!bookingApiEnabled) sendEmployeeEventNotification({
        type: 'meal_cancelled',
        date: order.date,
        meals: getSelectedMealLabels(cancelledDoc.cancelledMeals)
      }).catch((err) => {
        console.warn('[MyOrders] Cancellation push skipped:', err?.message || err);
      });

      // Switch to All tab so the cancelled order is immediately visible with its badge
      setActiveTab('all');

      setBannerMessage({
        type: 'success',
        text: `Order for ${formatDate(order.date)} was cancelled. It has moved to the All tab — use × to hide it.`,
      });

      if (onOrderCancelled) {
        onOrderCancelled(order.date);
      }
    } catch (err) {
      console.error('[MyOrders] Error cancelling order:', err);
      setBannerMessage({
        type: 'error',
        text: bookingApiEnabled ? err.message : err?.code === 'permission-denied'
          ? 'Cancellation is closed for this date.'
          : 'Failed to cancel order. Please check your connection and try again.',
      });
    } finally {
      setCancellingDate(null);
      // Allow re-fetches again after 4 s — by then Firestore has propagated the write
      // and any subsequent fetch will correctly read status: 'cancelled'.
      setTimeout(() => { cancellingRef.current = false; }, 4000);
    }
  };

  const handleConfirmRemove = (dateStr) => {
    const next = new Set(dismissedDates);
    next.add(dateStr);
    setDismissedDates(next);
    try {
      localStorage.setItem(getDismissedOrdersKey(currentUser?.uid), JSON.stringify(Array.from(next)));
    } catch (err) {
      console.warn('Failed to save dismissed order to localStorage:', err);
    }
    setOrderToRemove(null);
    setBannerMessage({
      type: 'success',
      text: `Removed cancelled order for ${formatDate(dateStr)} from your view.`,
    });
  };

  const handleStartEditOrder = (order) => {
    const { eligible, reason } = checkEligibility(order);
    if (!eligible) {
      setBannerMessage({ type: 'error', text: `Cannot edit order: ${reason}.` });
      return;
    }

    setEditingOrder(order);
    setEditSelections(toMealPreferences(order.rawDoc || {}));
  };

  const handleEditMealToggle = (mealType) => {
    setEditSelections(prev => ({
      ...prev,
      [mealType]: !prev[mealType],
    }));
  };

  const getEditSelectedCount = () =>
    MEAL_KEYS.filter(key => editSelections[key] === true).length;

  const handleSaveEditedOrder = async () => {
    if (!editingOrder || !currentUser) return;

    const { eligible, reason } = checkEligibility(editingOrder);
    if (!eligible) {
      setBannerMessage({ type: 'error', text: `Cannot save changes: ${reason}.` });
      setEditingOrder(null);
      return;
    }

    try {
      setSavingEdit(true);
      const selectionRef = doc(db, 'mealSelections', editingOrder.date, 'users', currentUser.uid);
      const now = new Date();
      const updatedAt = now.toISOString();

      let updatedDoc = {
        ...(editingOrder.rawDoc || {}),
        employeeId: currentUser.uid,
        userId: currentUser.uid,
        email: currentUser.email || '',
        date: editingOrder.date,
        status: 'Confirmed',
        breakfast: editSelections.breakfast === true,
        lunch: editSelections.lunch === true,
        snacks: editSelections.snacks === true,
        dinner: editSelections.dinner === true,
        timestamp: editingOrder.rawDoc?.timestamp || updatedAt,
        updatedAt,
        modified: true,
      };

      if (bookingApiEnabled) {
        updatedDoc = await bookings.save(currentUser.uid, editingOrder.date, updatedDoc, editingOrder.rawDoc);
      } else {
        await setDoc(selectionRef, updatedDoc);
        await cacheDocument(
          docCacheKey('mealSelections', editingOrder.date, 'users', currentUser.uid),
          updatedDoc
        );
      }

      const displayMeals = {
        breakfast: updatedDoc.breakfast ? ['Interested'] : [],
        lunch: updatedDoc.lunch ? ['Interested'] : [],
        snacks: updatedDoc.snacks ? ['Interested'] : [],
        dinner: updatedDoc.dinner ? ['Interested'] : [],
      };
      const totalItems = getEditSelectedCount();

      setOrders(prev => prev.map(order => order.date === editingOrder.date
        ? {
            ...order,
            status: totalItems === 0 ? 'empty' : 'Confirmed',
            meals: displayMeals,
            totalItemsCount: totalItems,
            updatedAt,
            rawDoc: updatedDoc,
          }
        : order
      ));

      setBannerMessage({
        type: 'success',
        text: `Meal preferences for ${formatDate(editingOrder.date)} were successfully updated!`,
      });

      if (onOrderUpdated) {
        onOrderUpdated(editingOrder.date, { ...editSelections });
      }

      setEditingOrder(null);
    } catch (err) {
      console.error('[MyOrders] Error updating meal preferences:', err);
      setBannerMessage({
        type: 'error',
        text: bookingApiEnabled ? err.message : err?.code === 'permission-denied'
          ? 'Booking for this date is closed.'
          : 'Failed to update meal preferences. Please try again.',
      });
    } finally {
      setSavingEdit(false);
    }
  };

  // Filter out cancelled orders that the employee chose to dismiss from their screen
  const visibleOrders = orders.filter((order) => {
    const isCancelled = order.status === 'Cancelled' || order.status === 'cancelled';
    return !(isCancelled && dismissedDates.has(order.date));
  });

  // Group and sort orders
  // Upcoming: future/today orders that are NOT cancelled (cancelled ones move to All only)
  const upcomingOrders = visibleOrders
    .filter(order => {
      const isCancelled = order.status === 'Cancelled' || order.status === 'cancelled';
      return order.date >= todayStr && !isCancelled;
    })
    .sort((a, b) => a.date.localeCompare(b.date)); // Earliest upcoming first

  // Past: orders with a past date (including cancelled past orders)
  const pastOrders = visibleOrders
    .filter(order => order.date < todayStr)
    .sort((a, b) => b.date.localeCompare(a.date)); // Most recent past first

  // All: every visible order (including cancelled future orders)
  const allOrders = [...visibleOrders].sort((a, b) => b.date.localeCompare(a.date));

  const displayedOrders = activeTab === 'upcoming'
    ? upcomingOrders
    : activeTab === 'past'
      ? pastOrders
      : allOrders;

  // Keep the list short; the rest is one tap away
  const ROWS_SHOWN = 3;
  const shownOrders = showAllOrders ? displayedOrders : displayedOrders.slice(0, ROWS_SHOWN);
  const hiddenCount = displayedOrders.length - shownOrders.length;

  const TABS = [
    { key: 'upcoming', label: 'Upcoming', count: upcomingOrders.length },
    { key: 'past', label: 'Past', count: pastOrders.length },
    { key: 'all', label: 'All', count: allOrders.length },
  ];

  return (
    <div className="my-orders-section">
      <div className="my-orders-card is-slim">
        <div className="slim-orders-header">
          <h2 className="slim-orders-title">My Orders</h2>
          <div className="slim-orders-tabs" role="tablist" aria-label="Order filter">
            {TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={`slim-tab ${activeTab === tab.key ? 'active' : ''}`}
                onClick={() => {
                  setActiveTab(tab.key);
                  setShowAllOrders(false);
                }}
              >
                {tab.label}
                <span className="slim-tab-count">{tab.count}</span>
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`slim-refresh-btn ${refreshing ? 'spinning' : ''}`}
            onClick={() => fetchOrders(true)}
            title="Refresh"
            aria-label="Refresh my orders"
            disabled={refreshing || loading}
          >
            <RefreshCw size={15} />
          </button>
        </div>

        {bannerMessage.text && (
          <div className={`my-orders-message ${bannerMessage.type}`}>
            {bannerMessage.type === 'success' ? <CheckCircle2 size={16} /> : <AlertTriangle size={16} />}
            <span>{bannerMessage.text}</span>
          </div>
        )}

        {offline && (
          <div className="my-orders-message error">
            <AlertTriangle size={16} />
            <span>You're offline — showing saved orders. Changes may not be up to date.</span>
          </div>
        )}

        {loading ? (
          <p className="slim-orders-empty">Loading your orders…</p>
        ) : displayedOrders.length === 0 ? (
          <p className="slim-orders-empty">
            {activeTab === 'upcoming'
              ? 'No upcoming orders. Tap a date in the calendar to book.'
              : activeTab === 'past'
                ? 'No past orders in the last few weeks.'
                : 'No orders yet.'}
          </p>
        ) : (
          <ul className="slim-orders-list">
            {shownOrders.map((order) => {
              const { eligible, reason } = checkEligibility(order);
              const relativeBadge = getRelativeBadge(order.date);
              const isCancelled = order.status === 'Cancelled' || order.status === 'cancelled';
              const isEmpty = order.status === 'empty';
              const isPastCompleted = !isCancelled && !isEmpty && order.date < todayStr;
              const isCancelling = cancellingDate === order.date;
              const mealLabels = MEAL_KEYS
                .filter((key) => (order.meals?.[key] || []).length > 0)
                .map((key) => MEAL_LABELS[key]);

              let status = { label: 'Booked', className: 'is-booked' };
              if (isCancelled) status = { label: 'Cancelled', className: 'is-cancelled' };
              else if (isEmpty) status = { label: 'No meals', className: 'is-muted' };
              else if (isPastCompleted) status = { label: 'Done', className: 'is-muted' };
              else if (!eligible) status = { label: 'Locked', className: 'is-locked' };

              return (
                <li key={order.date} className={`slim-order-row ${isCancelled ? 'is-cancelled' : ''}`}>
                  <div className="slim-order-date">
                    <strong>{formatDate(order.date).replace(/, \d{4}$/, '')}</strong>
                    {(relativeBadge.label === 'Today' || relativeBadge.label === 'Tomorrow') && (
                      <span className={`relative-badge ${relativeBadge.className}`}>{relativeBadge.label}</span>
                    )}
                  </div>
                  <span className="slim-order-meals">
                    {mealLabels.length > 0 ? mealLabels.join(', ') : '—'}
                  </span>
                  <span
                    className={`slim-order-status ${status.className}`}
                    title={!eligible && !isCancelled && !isPastCompleted ? reason : undefined}
                  >
                    {status.className === 'is-locked' && <Lock size={11} />}
                    {status.label}
                  </span>
                  <div className="slim-order-actions">
                    {eligible && (
                      <>
                        <button
                          type="button"
                          className="slim-icon-btn"
                          onClick={() => handleStartEditOrder(order)}
                          title={`Edit — open until ${formatDeadlineTime()} ${formatCancelCutoffDay(order.date)}`}
                          aria-label={`Edit order for ${formatDate(order.date)}`}
                        >
                          <Pencil size={14} />
                        </button>
                        <button
                          type="button"
                          className="slim-icon-btn is-danger"
                          onClick={() => setOrderToCancel(order)}
                          disabled={isCancelling}
                          title={`Cancel — open until ${formatDeadlineTime()} ${formatCancelCutoffDay(order.date)}`}
                          aria-label={`Cancel order for ${formatDate(order.date)}`}
                        >
                          <XCircle size={15} />
                        </button>
                      </>
                    )}
                    {isCancelled && (
                      <button
                        type="button"
                        className="slim-icon-btn"
                        onClick={() => setOrderToRemove(order)}
                        title="Remove from My Orders"
                        aria-label="Remove from My Orders"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {(hiddenCount > 0 || showAllOrders) && displayedOrders.length > ROWS_SHOWN && (
          <button
            type="button"
            className="slim-show-more"
            onClick={() => setShowAllOrders((prev) => !prev)}
          >
            {showAllOrders ? 'Show less' : `Show all (${displayedOrders.length})`}
          </button>
        )}

        {activeTab === 'past' && showAllOrders && !showExtendedHistory && pastOrders.length > 0 && (
          <button
            type="button"
            className="slim-show-more"
            onClick={() => {
              setShowExtendedHistory(true);
            }}
          >
            Load older orders (last 30 days)
          </button>
        )}
      </div>

      {/* Confirmation Dialog before cancelling an order */}
      {orderToCancel && (
        <div className="popup-overlay" onClick={() => setOrderToCancel(null)}>
          <div
            className="popup-modal remove-confirm-modal"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="cancel-order-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="remove-confirm-icon-wrap">
              <AlertTriangle size={32} style={{ color: 'var(--error, #dc2626)' }} />
            </div>
            <h2 className="popup-title" id="cancel-order-title">Cancel this order?</h2>
            <p className="popup-message">
              Your meals for <strong>{formatDate(orderToCancel.date)}</strong> will be cancelled.
              You can book again before the cutoff ({formatDeadlineTime()} the day before).
            </p>
            <div className="remove-modal-actions">
              <button
                type="button"
                className="btn-modal-cancel"
                onClick={() => setOrderToCancel(null)}
              >
                Keep Order
              </button>
              <button
                type="button"
                className="btn-modal-confirm-remove"
                onClick={() => {
                  const order = orderToCancel;
                  setOrderToCancel(null);
                  handleCancelOrder(order);
                }}
              >
                Yes, Cancel Order
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog before removing cancelled order from My Orders */}
      {orderToRemove && (
        <div className="popup-overlay" onClick={() => setOrderToRemove(null)}>
          <div className="popup-modal remove-confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="remove-confirm-icon-wrap">
              <AlertTriangle size={32} style={{ color: 'var(--error, #dc2626)' }} />
            </div>
            <h2 className="popup-title">Remove Cancelled Order?</h2>
            <p className="popup-message">
              Are you sure you want to remove the cancelled order for <strong>{formatDate(orderToRemove.date)}</strong> from your My Orders view?
            </p>
            <p className="remove-disclaimer-note">
              This only removes it from your My Orders screen. It does not permanently delete the Firestore order or affect admin records.
            </p>
            <div className="remove-modal-actions">
              <button
                type="button"
                className="btn-modal-cancel"
                onClick={() => setOrderToRemove(null)}
              >
                Keep Order
              </button>
              <button
                type="button"
                className="btn-modal-confirm-remove"
                onClick={() => handleConfirmRemove(orderToRemove.date)}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Meal Preferences Modal */}
      {editingOrder && (
        <div className="popup-overlay" onClick={() => !savingEdit && setEditingOrder(null)}>
          <div className="popup-modal edit-order-modal" onClick={(e) => e.stopPropagation()}>
            <div className="edit-order-header">
              <div className="edit-order-header-title">
                <div className="edit-order-icon-wrap">
                  <Pencil size={20} style={{ color: 'var(--accent-primary)' }} />
                </div>
                <div>
                  <h2>Edit Meal Preferences – {formatDate(editingOrder.date)}</h2>
                  <p className="edit-order-subtitle">
                    Choose which meals you want before the deadline ({formatDeadlineTime()}). Menu items are managed by the admin.
                  </p>
                </div>
              </div>
              <button
                type="button"
                className="edit-order-close-btn"
                onClick={() => setEditingOrder(null)}
                aria-label="Close"
                disabled={savingEdit}
              >
                <X size={18} />
              </button>
            </div>

            <div className="edit-order-meals-container">
              {MEAL_KEYS.map((mealKey) => {
                const MealIcon = MEAL_ICONS[mealKey] || Utensils;
                const selected = editSelections[mealKey] === true;

                return (
                  <div key={mealKey} className="edit-meal-section">
                    <div className="edit-meal-section-header">
                      <div className="edit-meal-title">
                        <MealIcon size={16} className="order-meal-icon" />
                        <span>{MEAL_LABELS[mealKey]}</span>
                      </div>
                      <span className="edit-meal-badge">
                        {selected ? 'Interested' : 'Not Interested'}
                      </span>
                    </div>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: savingEdit ? 'not-allowed' : 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={selected}
                        onChange={() => handleEditMealToggle(mealKey)}
                        disabled={savingEdit}
                      />
                      <span>{selected ? 'I want this meal' : 'I do not want this meal'}</span>
                    </label>
                  </div>
                );
              })}
            </div>

            <div className="edit-order-footer">
              <div className="edit-total-badge">
                <Utensils size={14} />
                <span>{getEditSelectedCount()} of 4 meals requested</span>
              </div>

              <div className="edit-order-actions">
                <button
                  type="button"
                  className="btn-modal-cancel"
                  onClick={() => setEditingOrder(null)}
                  disabled={savingEdit}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn-modal-save"
                  onClick={handleSaveEditedOrder}
                  disabled={savingEdit || getEditSelectedCount() === 0}
                  title={getEditSelectedCount() === 0 ? 'Choose at least one meal, or use Cancel Order instead' : undefined}
                >
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default MyOrders;

