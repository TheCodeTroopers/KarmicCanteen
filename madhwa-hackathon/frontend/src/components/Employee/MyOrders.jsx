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
  Utensils, X, Pencil, Info, Clock, CalendarDays,
  Search, ChevronLeft, ChevronRight, ArrowUpDown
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

const formatDateTime = (value) => {
  if (!value) return null;
  let date = null;
  if (value instanceof Date) date = value;
  else if (typeof value?.toDate === 'function') date = value.toDate();
  else if (typeof value === 'object' && typeof value.seconds === 'number') date = new Date(value.seconds * 1000);
  else date = new Date(value);

  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
};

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
  const [activeTab, setActiveTab] = useState('all'); // 'all' | 'upcoming' | 'past' | 'cancelled'
  const [searchQuery, setSearchQuery] = useState('');
  const [mealFilter, setMealFilter] = useState('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [sortOrder, setSortOrder] = useState('desc'); // 'desc' | 'asc'
  const [pageSize, setPageSize] = useState(10);
  const [currentPage, setCurrentPage] = useState(1);
  const [bannerMessage, setBannerMessage] = useState({ type: '', text: '' });
  const [offline, setOffline] = useState(false);
  const [dismissedDates, setDismissedDates] = useState(() => loadDismissedOrders(currentUser?.uid));
  const [orderToRemove, setOrderToRemove] = useState(null);
  const [orderToCancel, setOrderToCancel] = useState(null);
  const [selectedOrder, setSelectedOrder] = useState(null);

  // Ref that is true while a cancellation Firestore write is in progress.
  // Any fetchOrders() triggered during this window is skipped — the optimistic
  // setOrders update is already correct and a stale re-fetch would undo it.
  const cancellingRef = useRef(false);
  const fromDateRef = useRef(null);
  const toDateRef = useRef(null);

  const openDatePicker = (ref) => {
    const input = ref.current;
    if (!input) return;
    if (typeof input.showPicker === 'function') {
      try {
        input.showPicker();
        return;
      } catch {
        // Fallback below if browser blocks showPicker
      }
    }
    input.focus();
    input.click();
  };

  const formatChipDate = (dateStr, label) => {
    if (!dateStr) return label;
    const [y, m, d] = dateStr.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  };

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

  const fetchOrders = useCallback(async (isManualRefresh = false) => {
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
      const pastDaysCount = 90;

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
            updatedAt: data.updatedAt || null,
            modified: Boolean(data.modified),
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
  }, [currentUser?.uid]);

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

  useEffect(() => {
    if (!selectedOrder) return;
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setSelectedOrder(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedOrder]);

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
    if (dateStr < todayStr) {
      setOrderToRemove(null);
      setBannerMessage({ type: 'error', text: 'Past orders cannot be removed.' });
      return;
    }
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
            modified: true,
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

  // Summary counts for tabs and cards
  const isOrderCancelled = (order) => order.status === 'Cancelled' || order.status === 'cancelled';
  const upcomingOrders = visibleOrders.filter((order) => order.date >= todayStr && !isOrderCancelled(order));
  const pastOrders = visibleOrders.filter((order) => order.date < todayStr && !isOrderCancelled(order));
  const cancelledOrders = visibleOrders.filter(isOrderCancelled);

  // Apply tab, meal, date range, search and sort filters
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const filteredOrders = visibleOrders
    .filter((order) => {
      if (activeTab === 'upcoming' && !(order.date >= todayStr && !isOrderCancelled(order))) return false;
      if (activeTab === 'past' && !(order.date < todayStr && !isOrderCancelled(order))) return false;
      if (activeTab === 'cancelled' && !isOrderCancelled(order)) return false;
      if (mealFilter !== 'all' && !(order.meals?.[mealFilter] || []).length) return false;
      if (dateFrom && order.date < dateFrom) return false;
      if (dateTo && order.date > dateTo) return false;
      if (normalizedQuery) {
        const mealText = MEAL_KEYS
          .filter((key) => (order.meals?.[key] || []).length > 0)
          .map((key) => `${MEAL_LABELS[key]} ${(order.meals[key] || []).join(' ')}`)
          .join(' ')
          .toLowerCase();
        const haystack = `${order.date} ${formatDate(order.date)} ${mealText} ${order.status}`.toLowerCase();
        if (!haystack.includes(normalizedQuery)) return false;
      }
      return true;
    })
    .sort((a, b) => sortOrder === 'asc'
      ? a.date.localeCompare(b.date)
      : b.date.localeCompare(a.date));

  const totalPages = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const shownOrders = filteredOrders.slice(startIndex, startIndex + pageSize);
  const hasActiveFilters = activeTab !== 'all' || mealFilter !== 'all' || Boolean(dateFrom) || Boolean(dateTo) || Boolean(normalizedQuery);

  const clearFilters = () => {
    setActiveTab('all');
    setMealFilter('all');
    setDateFrom('');
    setDateTo('');
    setSearchQuery('');
    setCurrentPage(1);
  };

  const getPageNumbers = () => {
    if (totalPages <= 7) return Array.from({ length: totalPages }, (_, i) => i + 1);
    const pages = [1];
    const start = Math.max(2, safePage - 1);
    const end = Math.min(totalPages - 1, safePage + 1);
    if (start > 2) pages.push('…');
    for (let i = start; i <= end; i++) pages.push(i);
    if (end < totalPages - 1) pages.push('…');
    pages.push(totalPages);
    return pages;
  };

  const TABS = [
    { key: 'all', label: 'All', count: visibleOrders.length },
    { key: 'upcoming', label: 'Upcoming', count: upcomingOrders.length },
    { key: 'past', label: 'Past', count: pastOrders.length },
    { key: 'cancelled', label: 'Cancelled', count: cancelledOrders.length },
  ];

  return (
    <div className="my-orders-section is-history-page">
      <div className="history-stats-grid" aria-label="Meal booking summary">
        <div className="history-stat-card">
          <span className="history-stat-label">Total Bookings</span>
          <strong className="history-stat-value">{visibleOrders.length}</strong>
        </div>
        <div className="history-stat-card is-upcoming">
          <span className="history-stat-label">Upcoming</span>
          <strong className="history-stat-value">{upcomingOrders.length}</strong>
        </div>
        <div className="history-stat-card is-done">
          <span className="history-stat-label">Completed</span>
          <strong className="history-stat-value">{pastOrders.length}</strong>
        </div>
        <div className="history-stat-card is-cancelled">
          <span className="history-stat-label">Cancelled</span>
          <strong className="history-stat-value">{cancelledOrders.length}</strong>
        </div>
      </div>

      <div className="my-orders-card is-slim is-history-card">
        <div className="slim-orders-header">
          <div>
            <h2 className="slim-orders-title">Meal History</h2>
            <p className="history-subtitle">Track when you booked, updated, or cancelled your meals.</p>
          </div>
          <div className="history-header-actions">
            <button
              type="button"
              className={`slim-refresh-btn ${refreshing ? 'spinning' : ''}`}
              onClick={() => fetchOrders(true)}
              title="Refresh"
              aria-label="Refresh meal history"
              disabled={refreshing || loading}
            >
              <RefreshCw size={15} />
            </button>
          </div>
        </div>

        <div className="history-controls">
          <div className="slim-orders-tabs" role="tablist" aria-label="Order status filter">
            {TABS.map((tab) => (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                className={`slim-tab ${activeTab === tab.key ? 'active' : ''}`}
                onClick={() => {
                  setActiveTab(tab.key);
                  setCurrentPage(1);
                }}
              >
                {tab.label}
                <span className="slim-tab-count">{tab.count}</span>
              </button>
            ))}
          </div>

          <div className="history-filters-row">
            <div className="history-search-wrap">
              <Search size={15} className="history-search-icon" />
              <input
                type="search"
                className="history-search-input"
                placeholder="Search date, meal, or item…"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                aria-label="Search meal history"
              />
            </div>

            <select
              className="history-filter-select"
              value={mealFilter}
              onChange={(e) => {
                setMealFilter(e.target.value);
                setCurrentPage(1);
              }}
              aria-label="Filter by meal"
            >
              <option value="all">All meals</option>
              {MEAL_KEYS.map((key) => (
                <option key={key} value={key}>{MEAL_LABELS[key]}</option>
              ))}
            </select>

            <div className={`history-date-chip ${dateFrom ? 'is-set' : ''}`}>
              <button
                type="button"
                className="history-date-btn"
                onClick={() => openDatePicker(fromDateRef)}
                title="Pick start date"
                aria-label={dateFrom ? `From ${formatChipDate(dateFrom, 'From date')}` : 'Pick From date'}
              >
                <CalendarDays size={14} className="history-date-icon" />
                <span>{dateFrom ? `From: ${formatChipDate(dateFrom, 'From')}` : 'From date'}</span>
              </button>
              {dateFrom && (
                <button
                  type="button"
                  className="history-date-clear"
                  onClick={() => { setDateFrom(''); setCurrentPage(1); }}
                  aria-label="Clear From date"
                  title="Clear From date"
                >
                  <X size={12} />
                </button>
              )}
              <input
                ref={fromDateRef}
                type="date"
                className="history-date-hidden"
                value={dateFrom}
                max={dateTo || undefined}
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setCurrentPage(1);
                }}
              />
            </div>

            <div className={`history-date-chip ${dateTo ? 'is-set' : ''}`}>
              <button
                type="button"
                className="history-date-btn"
                onClick={() => openDatePicker(toDateRef)}
                title="Pick end date"
                aria-label={dateTo ? `To ${formatChipDate(dateTo, 'To date')}` : 'Pick To date'}
              >
                <CalendarDays size={14} className="history-date-icon" />
                <span>{dateTo ? `To: ${formatChipDate(dateTo, 'To')}` : 'To date'}</span>
              </button>
              {dateTo && (
                <button
                  type="button"
                  className="history-date-clear"
                  onClick={() => { setDateTo(''); setCurrentPage(1); }}
                  aria-label="Clear To date"
                  title="Clear To date"
                >
                  <X size={12} />
                </button>
              )}
              <input
                ref={toDateRef}
                type="date"
                className="history-date-hidden"
                value={dateTo}
                min={dateFrom || undefined}
                tabIndex={-1}
                aria-hidden="true"
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setCurrentPage(1);
                }}
              />
            </div>

            <button
              type="button"
              className="history-sort-btn"
              onClick={() => {
                setSortOrder((prev) => prev === 'desc' ? 'asc' : 'desc');
                setCurrentPage(1);
              }}
              title={`Sort: ${sortOrder === 'desc' ? 'Newest first' : 'Oldest first'}`}
            >
              <ArrowUpDown size={14} />
              <span>{sortOrder === 'desc' ? 'Newest' : 'Oldest'}</span>
            </button>

            {hasActiveFilters && (
              <button type="button" className="history-clear-btn" onClick={clearFilters}>
                Clear
              </button>
            )}
          </div>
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
          <p className="slim-orders-empty">Loading your meal history…</p>
        ) : filteredOrders.length === 0 ? (
          <div className="history-empty-state">
            <p className="slim-orders-empty">
              {hasActiveFilters
                ? 'No bookings match your current filters.'
                : 'No meal bookings found in this date range.'}
            </p>
            {hasActiveFilters && (
              <button type="button" className="history-clear-btn" onClick={clearFilters}>
                Reset filters
              </button>
            )}
          </div>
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

              const bookedLabel = formatDateTime(order.timestamp);
              const cancelledLabel = formatDateTime(order.cancelledAt)
                || (order.cancellationDate ? `${formatDate(order.cancellationDate)}${order.cancellationTime ? `, ${order.cancellationTime}` : ''}` : null);
              const trackingText = isCancelled && cancelledLabel
                ? `Cancelled ${cancelledLabel}`
                : bookedLabel
                  ? `Booked ${bookedLabel}${order.modified ? ' · Edited' : ''}`
                  : (order.modified ? 'Edited' : null);

              return (
                <li key={order.date} className={`slim-order-row ${isCancelled ? 'is-cancelled' : ''}`}>
                  <button
                    type="button"
                    className="slim-order-summary"
                    onClick={() => setSelectedOrder(order)}
                    aria-label={`View booking details for ${formatDate(order.date)}`}
                  >
                    <span className="slim-order-date">
                      <strong>{formatDate(order.date).replace(/, \d{4}$/, '')}</strong>
                      {(relativeBadge.label === 'Today' || relativeBadge.label === 'Tomorrow') && (
                        <span className={`relative-badge ${relativeBadge.className}`}>{relativeBadge.label}</span>
                      )}
                    </span>
                    <span className="slim-order-meta">
                      <span className="slim-order-meals">
                        {mealLabels.length > 0 ? mealLabels.join(', ') : '—'}
                      </span>
                      {trackingText && (
                        <span className="slim-order-timestamp">
                          <Clock size={11} />
                          {trackingText}
                        </span>
                      )}
                    </span>
                  </button>
                  <span
                    className={`slim-order-status ${status.className}`}
                    title={!eligible && !isCancelled && !isPastCompleted ? reason : undefined}
                  >
                    {status.className === 'is-locked' && <Lock size={11} />}
                    {status.label}
                  </span>
                  <div className="slim-order-actions">
                    <button
                      type="button"
                      className="slim-icon-btn"
                      onClick={() => setSelectedOrder(order)}
                      title="View booking details"
                      aria-label={`View details for ${formatDate(order.date)}`}
                    >
                      <Info size={14} />
                    </button>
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
                    {isCancelled && order.date >= todayStr && (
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

        {!loading && filteredOrders.length > 0 && (
          <div className="history-pagination">
            <div className="history-pagination-info">
              <span>
                Showing <strong>{startIndex + 1}–{Math.min(startIndex + pageSize, filteredOrders.length)}</strong> of <strong>{filteredOrders.length}</strong>
              </span>
              <select
                className="history-page-size"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                aria-label="Orders per page"
              >
                <option value={10}>10 / page</option>
                <option value={20}>20 / page</option>
                <option value={50}>50 / page</option>
              </select>
            </div>

            {totalPages > 1 && (
              <div className="history-pagination-controls" role="navigation" aria-label="Pagination">
                <button
                  type="button"
                  className="history-page-btn"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                >
                  <ChevronLeft size={15} />
                </button>
                {getPageNumbers().map((page, index) => (
                  page === '…' ? (
                    <span key={`ellipsis-${index}`} className="history-page-ellipsis">…</span>
                  ) : (
                    <button
                      key={page}
                      type="button"
                      className={`history-page-btn ${safePage === page ? 'is-active' : ''}`}
                      onClick={() => setCurrentPage(page)}
                      aria-current={safePage === page ? 'page' : undefined}
                    >
                      {page}
                    </button>
                  )
                ))}
                <button
                  type="button"
                  className="history-page-btn"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                  aria-label="Next page"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Booking Details Modal */}
      {selectedOrder && (() => {
        const isCancelled = selectedOrder.status === 'Cancelled' || selectedOrder.status === 'cancelled';
        const isEmpty = selectedOrder.status === 'empty';
        const isPastCompleted = !isCancelled && !isEmpty && selectedOrder.date < todayStr;
        const { eligible } = checkEligibility(selectedOrder);
        const bookedLabel = formatDateTime(selectedOrder.timestamp);
        const updatedLabel = formatDateTime(selectedOrder.updatedAt || selectedOrder.rawDoc?.updatedAt);
        const cancelledLabel = formatDateTime(selectedOrder.cancelledAt)
          || (selectedOrder.cancellationDate ? `${formatDate(selectedOrder.cancellationDate)}${selectedOrder.cancellationTime ? `, ${selectedOrder.cancellationTime}` : ''}` : null);
        const selectedMeals = MEAL_KEYS.filter((key) => (selectedOrder.meals?.[key] || []).length > 0);

        let badge = { label: 'Booked', className: 'is-booked' };
        if (isCancelled) badge = { label: 'Cancelled', className: 'is-cancelled' };
        else if (isEmpty) badge = { label: 'No meals', className: 'is-muted' };
        else if (isPastCompleted) badge = { label: 'Done', className: 'is-muted' };
        else if (!eligible) badge = { label: 'Locked', className: 'is-locked' };

        return (
          <div className="popup-overlay" onClick={() => setSelectedOrder(null)}>
            <div
              className="popup-modal edit-order-modal order-details-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="order-details-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="edit-order-header">
                <div className="edit-order-header-title">
                  <div className="edit-order-icon-wrap">
                    <CalendarDays size={20} style={{ color: 'var(--accent-primary)' }} />
                  </div>
                  <div>
                    <h2 id="order-details-title">{formatDate(selectedOrder.date)}</h2>
                    <p className="edit-order-subtitle">
                      <span className={`slim-order-status ${badge.className}`}>
                        {badge.className === 'is-locked' && <Lock size={11} />}
                        {badge.label}
                      </span>
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="edit-order-close-btn"
                  onClick={() => setSelectedOrder(null)}
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <div className="order-details-body">
                <div className="order-details-section">
                  <h3>{isCancelled ? 'Previously booked meals' : 'Meals booked'}</h3>
                  {selectedMeals.length === 0 ? (
                    <p className="no-items-text">No meals selected.</p>
                  ) : (
                    <ul className="order-details-meals">
                      {selectedMeals.map((key) => {
                        const MealIcon = MEAL_ICONS[key] || Utensils;
                        const items = selectedOrder.meals[key] || [];
                        const showItems = items.length > 0 && !(items.length === 1 && items[0] === 'Interested');
                        return (
                          <li key={key} className={`order-details-meal-item ${isCancelled ? 'is-cancelled' : ''}`}>
                            <MealIcon size={15} className="order-meal-icon" />
                            <div>
                              <strong>{MEAL_LABELS[key]}</strong>
                              {showItems && (
                                <span className="order-details-meal-items">{items.join(', ')}</span>
                              )}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                <div className="order-details-section">
                  <h3>Booking timeline</h3>
                  <dl className="order-details-timeline">
                    <div>
                      <dt>Meal date</dt>
                      <dd>{formatDate(selectedOrder.date)}</dd>
                    </div>
                    <div>
                      <dt>Booked on</dt>
                      <dd>{bookedLabel || 'Not recorded'}</dd>
                    </div>
                    {(updatedLabel || selectedOrder.modified) && (
                      <div>
                        <dt>Last updated</dt>
                        <dd>{updatedLabel || 'Modified (time not recorded)'}</dd>
                      </div>
                    )}
                    {isCancelled && (
                      <div>
                        <dt>Cancelled on</dt>
                        <dd>{cancelledLabel || 'Not recorded'}</dd>
                      </div>
                    )}
                    {selectedOrder.rawDoc?.email && (
                      <div>
                        <dt>Account</dt>
                        <dd>{selectedOrder.rawDoc.email}</dd>
                      </div>
                    )}
                  </dl>
                </div>
              </div>

              <div className="edit-order-footer">
                <div className="edit-total-badge">
                  <Utensils size={14} />
                  <span>{selectedMeals.length} of 4 meals</span>
                </div>
                <div className="edit-order-actions">
                  {eligible && (
                    <>
                      <button
                        type="button"
                        className="btn-modal-cancel"
                        onClick={() => {
                          const target = selectedOrder;
                          setSelectedOrder(null);
                          setOrderToCancel(target);
                        }}
                      >
                        Cancel Order
                      </button>
                      <button
                        type="button"
                        className="btn-modal-save"
                        onClick={() => {
                          const target = selectedOrder;
                          setSelectedOrder(null);
                          handleStartEditOrder(target);
                        }}
                      >
                        Edit Meals
                      </button>
                    </>
                  )}
                  {!eligible && (
                    <button
                      type="button"
                      className="btn-modal-cancel"
                      onClick={() => setSelectedOrder(null)}
                    >
                      Close
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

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
                  <div key={mealKey} className={`edit-meal-section is-toggle-row ${selected ? 'is-selected' : ''}`}>
                    <div className="edit-meal-title">
                      <MealIcon size={16} className="order-meal-icon" />
                      <span>{MEAL_LABELS[mealKey]}</span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selected}
                      aria-label={MEAL_LABELS[mealKey]}
                      className={`meal-toggle-switch ${selected ? 'is-on' : ''}`}
                      onClick={() => handleEditMealToggle(mealKey)}
                      disabled={savingEdit}
                    >
                      <span className="meal-toggle-thumb" />
                    </button>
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

