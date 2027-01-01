import { bookingApiEnabled, bookings } from '../../utils/bookingApi';
// src/components/Employee/MonthlyDateDetailPanel.jsx
import { useState, useEffect, useMemo } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { useAuth } from '../../context/useAuth';
import { cacheDocument, docCacheKey } from '../../utils/indexedDbCache';
import { getLocalDateString, isSundayDate } from '../../utils/dateUtils';
import { sendEmployeeEventNotification } from '../../utils/adminApi';
import {
  MEAL_KEYS,
  createEmptyMealChoices,
  getMealChoicesFromSelection,
  normalizeMealItemsForSelection,
  buildBookingPayload,
  buildCancelledPayload,
  getSelectedMealLabels
} from '../../utils/mealSelectionUtils';
import {
  X,
  Clock,
  Coffee,
  Soup,
  Cookie,
  ChefHat,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  AlertCircle,
  Ban,
  Check,
  History
} from 'lucide-react';
import './MonthlyDateDetailPanel.css';

const MEAL_CONFIG = [
  { key: 'breakfast', label: 'Breakfast', icon: Coffee, timing: '8:30 AM – 10:00 AM' },
  { key: 'lunch', label: 'Lunch', icon: Soup, timing: '1:00 PM – 2:30 PM' },
  { key: 'snacks', label: 'Snacks', icon: Cookie, timing: '5:00 PM – 6:30 PM' },
  { key: 'dinner', label: 'Dinner', icon: ChefHat, timing: '8:00 PM – 9:30 PM' }
];

/**
 * MonthlyDateDetailPanel Component - Phase 4
 * Displays full date details, published menus, employee booking status,
 * historical booking records for past dates, and enforces strict booking/cancellation restrictions.
 */
const MonthlyDateDetailPanel = ({
  isOpen,
  onClose,
  dateStr,
  menuData,
  bookingData,
  deadlineHour = 21,
  deadlineMinute = 0,
  onBookingUpdated
}) => {
  const { currentUser } = useAuth();
  const todayStr = getLocalDateString(new Date());
  const isPastDate = Boolean(dateStr && dateStr < todayStr);
  const isSunday = Boolean(dateStr && isSundayDate(dateStr));

  // Employees only choose whether they want each meal (yes/no).
  // The admin's menu decides what is served.
  const [mealChoices, setMealChoices] = useState(createEmptyMealChoices);

  const [saving, setSaving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [message, setMessage] = useState({ type: '', text: '' });
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);

  // Start from the employee's saved booking (all "no" when cancelled or none)
  const savedChoices = useMemo(
    () => getMealChoicesFromSelection(bookingData?.raw),
    [bookingData]
  );

  useEffect(() => {
    setMealChoices(savedChoices);
    setMessage({ type: '', text: '' });
    setShowCancelConfirm(false);
  }, [savedChoices, dateStr]);

  // Close drawer on Escape key press
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  // Format date details
  const dateInfo = useMemo(() => {
    if (!dateStr) return { formatted: '', weekday: '', relative: '' };
    const [y, m, d] = dateStr.split('-').map(Number);
    const dateObj = new Date(y, m - 1, d);

    const weekday = dateObj.toLocaleDateString('en-US', { weekday: 'long' });
    const formatted = dateObj.toLocaleDateString('en-US', {
      month: 'long',
      day: 'numeric',
      year: 'numeric'
    });

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = getLocalDateString(tomorrow);

    let relative = '';
    if (dateStr === todayStr) relative = 'Today';
    else if (dateStr === tomorrowStr) relative = 'Tomorrow';
    else if (dateStr > tomorrowStr) relative = 'Upcoming';
    else relative = 'Past';

    return { formatted, weekday, relative };
  }, [dateStr, todayStr]);

  // Deadline calculation
  const deadlineInfo = useMemo(() => {
    if (!dateStr) return { passed: false, text: '' };
    if (isSunday) {
      return { passed: true, text: 'Holiday – No Meals (Sunday).' };
    }

    const h = parseInt(deadlineHour, 10);
    const m = parseInt(deadlineMinute, 10);
    const period = h >= 12 ? 'PM' : 'AM';
    const displayHour = h === 0 ? 12 : h > 12 ? h - 12 : h;
    const timeStr = `${displayHour}:${m.toString().padStart(2, '0')} ${period}`;

    // Past dates
    if (dateStr < todayStr) {
      return { passed: true, text: 'Date is in the past — booking closed.' };
    }

    // Today
    if (dateStr === todayStr) {
      return { passed: true, text: `Booking closed yesterday at ${timeStr}.` };
    }

    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStr = getLocalDateString(tomorrow);

    // Tomorrow
    if (dateStr === tomorrowStr) {
      const now = new Date();
      const currentMinutes = now.getHours() * 60 + now.getMinutes();
      const deadlineMinutes = h * 60 + m;

      if (currentMinutes >= deadlineMinutes) {
        return { passed: true, text: `Booking deadline passed at ${timeStr} today.` };
      }
      return { passed: false, text: `Booking closes today at ${timeStr}.` };
    }

    // Future dates
    return { passed: false, text: `Booking closes 1 day prior at ${timeStr}.` };
  }, [dateStr, todayStr, deadlineHour, deadlineMinute, isSunday]);

  // Extract published items for each meal (preserving available flag so unavailable items are non-selectable)
  const publishedMealItems = useMemo(() => {
    const result = {};
    MEAL_CONFIG.forEach(({ key }) => {
      if (isSunday || !menuData || !menuData[key]) {
        result[key] = [];
        return;
      }
      result[key] = normalizeMealItemsForSelection(menuData[key]);
    });
    return result;
  }, [menuData, isSunday]);

  // Overall employee booking status
  const bookingStatus = useMemo(() => {
    if (isSunday) {
      return {
        key: 'holiday',
        label: 'Holiday – No Meals',
        className: 'status-badge-cancelled',
        icon: Ban,
        description: 'Sunday is a permanent weekly holiday. Meal selection and booking are disabled.'
      };
    }
    if (bookingData?.status === 'cancelled') {
      return {
        key: 'cancelled',
        label: 'Cancelled',
        className: 'status-badge-cancelled',
        icon: XCircle,
        description: 'You previously cancelled this booking.'
      };
    }
    if (bookingData && bookingData.count > 0) {
      return {
        key: 'booked',
        label: isPastDate ? 'Historical Booking' : 'Booked',
        className: 'status-badge-booked',
        icon: isPastDate ? History : CheckCircle2,
        description: `${bookingData.count} meal${bookingData.count > 1 ? 's' : ''} confirmed: ${bookingData.meals.join(', ')}`
      };
    }
    if (deadlineInfo.passed) {
      return {
        key: 'deadline_passed',
        label: isPastDate ? 'Past Date' : 'Deadline Passed',
        className: 'status-badge-deadline',
        icon: AlertTriangle,
        description: isPastDate ? 'Historical date — no active booking was made.' : 'Selection window closed for this date.'
      };
    }
    return {
      key: 'not_booked',
      label: 'Not Booked',
      className: 'status-badge-not-booked',
      icon: AlertCircle,
      description: 'No meals booked yet. Selection is currently open.'
    };
  }, [bookingData, deadlineInfo, isPastDate, isSunday]);

  // Cancellation eligibility check
  const cancellationEligible = useMemo(() => {
    if (!bookingData || bookingData.status === 'cancelled' || bookingData.count === 0) {
      return { eligible: false, reason: 'No active booking to cancel' };
    }
    if (dateStr <= todayStr) {
      return { eligible: false, reason: 'Cannot cancel on or after meal date' };
    }
    if (deadlineInfo.passed) {
      return { eligible: false, reason: 'Cancellation deadline has passed' };
    }
    return { eligible: true };
  }, [bookingData, dateStr, todayStr, deadlineInfo]);

  // Has changes compared to the saved booking
  const hasFormChanges = useMemo(() => {
    if (isPastDate || isSunday) return false;
    return MEAL_KEYS.some((key) => mealChoices[key] !== savedChoices[key]);
  }, [mealChoices, savedChoices, isPastDate, isSunday]);

  // Toggle whether the employee wants a meal (yes/no)
  const handleToggleMeal = (mealKey) => {
    if (isSunday) {
      showMessage('error', 'Sunday is a weekly holiday — meal selection is disabled.');
      return;
    }
    if (isPastDate) {
      showMessage('error', 'Cannot modify selection: This date has already occurred.');
      return;
    }
    if (deadlineInfo.passed) {
      showMessage('error', 'Cannot modify selection: Deadline has passed.');
      return;
    }
    if (!publishedMealItems[mealKey].some((i) => i.available)) {
      showMessage('error', 'No menu has been set for this meal.');
      return;
    }

    setMealChoices((prev) => ({ ...prev, [mealKey]: !prev[mealKey] }));
  };

  const showMessage = (type, text) => {
    setMessage({ type, text });
    setTimeout(() => setMessage({ type: '', text: '' }), 5000);
  };

  // Save / Update booking from the yes/no meal choices
  const handleSaveBooking = async () => {
    if (isSunday) {
      showMessage('error', 'Sunday is a weekly holiday — meal booking is disabled.');
      return;
    }
    if (isPastDate) {
      showMessage('error', 'Cannot book meals for past dates.');
      return;
    }
    if (deadlineInfo.passed) {
      showMessage('error', 'Booking deadline has passed.');
      return;
    }
    if (!currentUser) {
      showMessage('error', 'Please log in to book meals.');
      return;
    }

    const selectedMealLabels = getSelectedMealLabels(mealChoices);
    if (selectedMealLabels.length === 0) {
      showMessage(
        'error',
        bookingData && bookingData.count > 0
          ? 'Choose at least one meal, or use Cancel Booking to cancel this date.'
          : 'Choose at least one meal to book.'
      );
      return;
    }

    try {
      setSaving(true);
      const selectionRef = doc(db, 'mealSelections', dateStr, 'users', currentUser.uid);

      let payload = buildBookingPayload({
        uid: currentUser.uid,
        email: currentUser.email || '',
        dateStr,
        meals: mealChoices,
        isModified: Boolean(bookingData && bookingData.count > 0)
      });

      if (bookingApiEnabled) {
        payload = await bookings.save(currentUser.uid, dateStr, payload, bookingData?.raw);
      } else {
        await setDoc(selectionRef, payload);
        await cacheDocument(
          docCacheKey('mealSelections', dateStr, 'users', currentUser.uid),
          payload
        );
      }

      showMessage('success', 'Meal preferences saved successfully!');
      if (!bookingApiEnabled) sendEmployeeEventNotification({
        type: 'meal_submitted',
        date: dateStr,
        meals: selectedMealLabels
      }).catch((err) => {
        console.warn('[MonthlyDateDetailPanel] Meal submission push skipped:', err?.message || err);
      });

      if (onBookingUpdated) {
        onBookingUpdated(dateStr, payload);
      }
    } catch (err) {
      console.error('[MonthlyDateDetailPanel] Error saving booking:', err);
      showMessage(
        'error',
        bookingApiEnabled ? err.message : err?.code === 'permission-denied'
          ? 'Booking for this date is closed.'
          : 'Failed to save booking. Please try again.'
      );
    } finally {
      setSaving(false);
    }
  };

  // Cancel booking (Firestore rules reject cancellations after the cutoff)
  const handleCancelBooking = async () => {
    if (cancelling) return;

    if (!currentUser) {
      showMessage('error', 'Please log in to cancel meals.');
      return;
    }

    if (!bookingData || bookingData.status === 'cancelled' || bookingData.count === 0) {
      showMessage('error', 'No active booking found to cancel.');
      return;
    }

    try {
      setCancelling(true);

      const selectionRef = doc(db, 'mealSelections', dateStr, 'users', currentUser.uid);

      // All meals become false so no report counts a cancelled order;
      // what was booked is kept in cancelledMeals for the history.
      let cancelledPayload = buildCancelledPayload(bookingData?.raw || {}, {
        uid: currentUser.uid,
        email: currentUser.email || '',
        dateStr
      });

      if (bookingApiEnabled) {
        cancelledPayload = await bookings.save(currentUser.uid, dateStr, cancelledPayload, bookingData?.raw);
      } else {
        await setDoc(selectionRef, cancelledPayload, { merge: true });

        await cacheDocument(
          docCacheKey('mealSelections', dateStr, 'users', currentUser.uid),
          cancelledPayload
        );
      }

      setMealChoices(createEmptyMealChoices());
      setShowCancelConfirm(false);
      showMessage('success', 'Booking cancelled successfully.');

      if (!bookingApiEnabled) sendEmployeeEventNotification({
        type: 'meal_cancelled',
        date: dateStr,
        meals: getSelectedMealLabels(cancelledPayload.cancelledMeals)
      }).catch((err) => {
        console.warn('[MonthlyDateDetailPanel] Cancellation push skipped:', err?.message || err);
      });

      if (onBookingUpdated) {
        onBookingUpdated(dateStr, cancelledPayload);
      }
    } catch (err) {
      console.error('[MonthlyDateDetailPanel] Error cancelling booking:', err);
      let errorMsg = 'Failed to cancel booking. Please try again.';
      if (err?.code === 'permission-denied') {
        errorMsg = 'Cancellation is closed for this date.';
      } else if (err?.code === 'functions/failed-precondition' || err?.code === 'failed-precondition') {
        errorMsg = err.message || 'Cancellation deadline has passed.';
      } else if (err?.code === 'functions/unauthenticated' || err?.code === 'unauthenticated') {
        errorMsg = 'You must be signed in to cancel a booking.';
      } else if (err?.code === 'functions/not-found' || err?.code === 'not-found') {
        errorMsg = err.message || 'No active meal booking found for this date.';
      } else if (err?.code === 'functions/unavailable' || err?.code === 'unavailable') {
        errorMsg = 'Network error: Service temporarily unavailable. Please check your connection.';
      } else if (err?.message) {
        errorMsg = err.message;
      }
      showMessage('error', errorMsg);
    } finally {
      setCancelling(false);
    }
  };

  if (!isOpen) return null;

  const isLocked = isPastDate || isSunday || deadlineInfo.passed;
  const shortDate = (() => {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric'
    });
  })();

  return (
    <div className="booking-pop-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label={`Meals for ${dateInfo.weekday}, ${dateInfo.formatted}`}>
      <div className="booking-pop" onClick={(e) => e.stopPropagation()}>
        <div className="booking-pop-header">
          <div className="booking-pop-heading">
            <h2>
              {shortDate}
              {dateInfo.relative === 'Tomorrow' && <span className="booking-pop-relative">Tomorrow</span>}
            </h2>
            <span className={`booking-pop-status status-${bookingStatus.key}`}>{bookingStatus.label}</span>
          </div>
          <button
            type="button"
            className="booking-pop-close"
            onClick={onClose}
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        <p className="booking-pop-deadline">
          <Clock size={12} /> {deadlineInfo.text}
        </p>

        {message.text && (
          <div className={`booking-pop-message ${message.type}`} role="status">
            {message.type === 'success' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{message.text}</span>
          </div>
        )}

        {isSunday ? (
          <p className="booking-pop-note"><Ban size={14} /> Sunday is a holiday — no meals.</p>
        ) : (
          <ul className="booking-pop-meals">
            {MEAL_CONFIG.map((meal) => {
              const { key, label } = meal;
              const availableItems = publishedMealItems[key].filter((i) => i.available);
              const isPublished = availableItems.length > 0;
              const isChosen = mealChoices[key] === true;
              const canToggle = isPublished && !isLocked && !saving && !cancelling;

              return (
                <li key={key}>
                  <button
                    type="button"
                    className={`booking-pop-meal ${isChosen ? 'is-chosen' : ''} ${!isPublished ? 'is-empty' : ''}`}
                    onClick={() => handleToggleMeal(key)}
                    disabled={!canToggle}
                    aria-pressed={isChosen}
                  >
                    <meal.icon size={18} className="booking-pop-meal-icon" />
                    <span className="booking-pop-meal-text">
                      <strong>{label}</strong>
                      <span className="booking-pop-items">
                        {isPublished
                          ? availableItems.map((i) => i.name).join(', ')
                          : 'No menu set'}
                      </span>
                    </span>
                    <span className="booking-pop-check" aria-hidden="true">
                      {isChosen && <Check size={14} strokeWidth={3} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {!isSunday && (
          <div className="booking-pop-footer">
            {showCancelConfirm ? (
              <div className="booking-pop-confirm">
                <span>Cancel your meals for {shortDate}?</span>
                <div className="booking-pop-actions">
                  <button
                    type="button"
                    className="booking-pop-btn is-ghost"
                    onClick={() => setShowCancelConfirm(false)}
                    disabled={cancelling}
                  >
                    Keep
                  </button>
                  <button
                    type="button"
                    className="booking-pop-btn is-danger"
                    onClick={handleCancelBooking}
                    disabled={cancelling}
                  >
                    {cancelling ? 'Cancelling…' : 'Yes, cancel'}
                  </button>
                </div>
              </div>
            ) : isLocked ? (
              <p className="booking-pop-locked">
                {isPastDate ? 'This date has passed.' : 'Booking is closed for this date.'}
              </p>
            ) : (
              <div className="booking-pop-actions">
                {cancellationEligible.eligible && (
                  <button
                    type="button"
                    className="booking-pop-btn is-ghost is-danger-text"
                    onClick={() => setShowCancelConfirm(true)}
                    disabled={saving || cancelling}
                  >
                    Cancel booking
                  </button>
                )}
                <button
                  type="button"
                  className="booking-pop-btn is-primary"
                  onClick={handleSaveBooking}
                  disabled={saving || cancelling || !hasFormChanges}
                >
                  {saving
                    ? 'Saving…'
                    : bookingData && bookingData.count > 0
                      ? 'Save changes'
                      : 'Book meals'}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default MonthlyDateDetailPanel;
