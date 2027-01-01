import { bookingApiEnabled, bookings } from '../../utils/bookingApi';
// src/components/Employee/MonthlyMealCalendar.jsx
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { 
  collection, 
  doc, 
  onSnapshot 
} from 'firebase/firestore';
import { db } from '../../firebase/config';
import { menuApiEnabled, menuSnapshot } from '../../utils/menuApi';
import { pollApi } from '../../utils/pollApi';
import { useAuth } from '../../context/useAuth';
import { getDocWithCache, docCacheKey } from '../../utils/indexedDbCache';
import { getLocalDateString, isSundayDate, resolveDefaultMenuForDate } from '../../utils/dateUtils';
import { ChevronLeft, ChevronRight, AlertTriangle, RefreshCw, CalendarRange } from 'lucide-react';
import MonthlyDateDetailPanel from './MonthlyDateDetailPanel';
import BulkBookingPanel from './BulkBookingPanel';
import './MonthlyMealCalendar.css';

const MEAL_DOTS = [
  { key: 'breakfast', label: 'Breakfast' },
  { key: 'lunch', label: 'Lunch' },
  { key: 'snacks', label: 'Snacks' },
  { key: 'dinner', label: 'Dinner' }
];

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
];

const WEEKDAY_HEADERS = [
  { short: 'Mon', letter: 'Mo', name: 'Monday', isWeekend: false },
  { short: 'Tue', letter: 'Tu', name: 'Tuesday', isWeekend: false },
  { short: 'Wed', letter: 'We', name: 'Wednesday', isWeekend: false },
  { short: 'Thu', letter: 'Th', name: 'Thursday', isWeekend: false },
  { short: 'Fri', letter: 'Fr', name: 'Friday', isWeekend: false },
  { short: 'Sat', letter: 'Sa', name: 'Saturday', isWeekend: true }
];


/**
 * MonthlyMealCalendar - compact one-month calendar for employees.
 * - One month at a time with previous/next and Today
 * - Real-time menus, deadline and the employee's bookings
 * - Green (menu), blue (booked), orange (closed) dots; past dates greyed out
 * - Tapping a date opens the booking panel (right drawer on desktop,
 *   bottom sheet on mobile)
 * - `openRequest` ({ date, nonce }) lets the dashboard open a date directly
 */
const MonthlyMealCalendar = ({
  selectedDate: initialSelectedDate,
  onSelectDate,
  onBookingChanged,
  openRequest = null,
  refreshTrigger = 0
}) => {
  const { currentUser } = useAuth();
  const todayStr = getLocalDateString(new Date());
  const todayDate = useMemo(() => new Date(), []);

  // The month shown in the calendar (one month at a time)
  const [viewMonth, setViewMonth] = useState(() => {
    const base = initialSelectedDate || todayStr;
    const [y, m] = base.split('-').map(Number);
    return { year: y, month: m - 1 };
  });
  const currentYear = viewMonth.year;

  const [selectedDate, setSelectedDate] = useState(() => {
    return initialSelectedDate || todayStr;
  });

  // Keep selectedDate in sync if parent passes a new initialSelectedDate
  useEffect(() => {
    if (initialSelectedDate) {
      setSelectedDate(initialSelectedDate);
    }
  }, [initialSelectedDate]);

  // The dashboard asked to open a specific date (e.g. "Book now" for tomorrow)
  useEffect(() => {
    if (!openRequest?.date) return;
    const [y, m] = openRequest.date.split('-').map(Number);
    setViewMonth({ year: y, month: m - 1 });
    setSelectedDate(openRequest.date);
    setIsDetailPanelOpen(true);
  }, [openRequest]);

  // Firestore Real-Time Data States
  const [menusMap, setMenusMap] = useState({});
  const [bookingsMap, setBookingsMap] = useState({});
  const [deadlineHour, setDeadlineHour] = useState(21);
  const [deadlineMinute, setDeadlineMinute] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [offline, setOffline] = useState(false);
  const [isDetailPanelOpen, setIsDetailPanelOpen] = useState(false);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  // State for default menu document (supports weekday-specific + legacy generic fallback)
  const [defaultMenu, setDefaultMenu] = useState(null);

  // In-flight read tracking to optimize Firestore reads and eliminate duplicate requests
  const loadingBookingsRef = useRef(null);
  const [bookingError, setBookingError] = useState(null);

  const selectedMonthIndex = viewMonth.month;

  // 1. Real-time Firestore Listener for Menus collection
  useEffect(() => {
    if (menuApiEnabled) {
      return pollApi({
        read: menuSnapshot,
        interval: 60000,
        onData({ menus, defaults, settings, offline }) {
          const next = Object.fromEntries(menus.map(menu => [menu.date, { ...menu, id: menu.date }]));
          setMenusMap(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next);
          setDefaultMenu(defaults);
          setDeadlineHour(settings.deadlineHour);
          setDeadlineMinute(settings.deadlineMinute);
          setOffline(offline);
          setLoading(false);
          setError(null);
        },
        onError(err) {
          setError(err.message);
          setLoading(false);
        }
      }).stop;
    }
    // Listen to date‑specific menus (skip the generic "default" doc)
    setLoading(true);
    const menusRef = collection(db, 'menus');

    const unsubscribe = onSnapshot(
      menusRef,
      { includeMetadataChanges: true },
      (snapshot) => {
        const nextMenus = {};
        const isBrowserOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        if (!snapshot.metadata.fromCache) {
          setOffline(false);
        } else if (isBrowserOffline) {
          setOffline(true);
        }

        snapshot.forEach((docSnap) => {
          const docId = docSnap.id;
          if (docId === 'default') return; // ignore generic default doc – we load it separately below

          const data = docSnap.data();
          const hasItems = ['breakfast', 'lunch', 'snacks', 'dinner'].some((meal) => {
            const val = data[meal];
            if (Array.isArray(val)) return val.length > 0;
            if (val && typeof val === 'object') return Object.keys(val).length > 0;
            return Boolean(val);
          });

          if (hasItems || docSnap.exists()) {
            nextMenus[docId] = {
              id: docId,
              date: data.date || docId,
              breakfast: data.breakfast || [],
              lunch: data.lunch || [],
              snacks: data.snacks || [],
              dinner: data.dinner || [],
              fromCache: snapshot.metadata.fromCache
            };
          }
        });

        setMenusMap(nextMenus);
        setLoading(false);
        setError(null);
      },
      (err) => {
        console.error('[MonthlyMealCalendar] Error listening to menus:', err);
        setError('Failed to sync menus from Firestore. Showing cached data if available.');
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, []);



  // Listen live to menus/default so admin menu updates reflect immediately without reloading.
  useEffect(() => {
    if (menuApiEnabled) return;
    const unsubscribe = onSnapshot(
      doc(db, 'menus', 'default'),
      async (snap) => {
        if (snap.exists()) {
          setDefaultMenu(snap.data());
          return;
        }
        // Fallback to secondary legacy locations if menus/default doesn't exist
        for (const [collectionName, id] of [['defaultMenu', 'config'], ['dailyStaples', 'config']]) {
          const { data, exists } = await getDocWithCache(
            doc(db, collectionName, id), docCacheKey(collectionName, id)
          );
          if (exists) {
            setDefaultMenu(data);
            return;
          }
        }
        setDefaultMenu(null);
      },
      (e) => {
        console.error('[MonthlyMealCalendar] Error listening to default menu:', e);
      }
    );
    return () => unsubscribe();
  }, []);

  // Resolve menu for any dateStr: Sunday -> null; Date-specific -> priority; Else -> weekday/legacy default
  const resolveMenuForDate = useCallback(
    (dateStr) => {
      if (!dateStr || isSundayDate(dateStr)) {
        return { menu: null, isDefault: false, isHoliday: isSundayDate(dateStr) };
      }
      const specific = menusMap[dateStr];
      if (specific) {
        return { menu: specific, isDefault: false, isHoliday: false };
      }
      const fallback = resolveDefaultMenuForDate(defaultMenu, dateStr);
      return { menu: fallback, isDefault: Boolean(fallback), isHoliday: false };
    },
    [menusMap, defaultMenu]
  );

  const { menu: selectedMenuData } = useMemo(
    () => resolveMenuForDate(selectedDate),
    [resolveMenuForDate, selectedDate]
  );

  // 3. When a date is clicked, select the date and open the detail panel
  const handleDateClick = (dateStr) => {
    // Past dates are greyed out and cannot be selected
    if (!dateStr || dateStr < todayStr) return;
    setSelectedDate(dateStr);
    if (onSelectDate) onSelectDate(dateStr);
    setIsDetailPanelOpen(true);
  };

  // 2. Real-time Firestore Listener for Deadline settings
  useEffect(() => {
    if (menuApiEnabled) return;
    const settingsRef = doc(db, 'settings', 'deadline');

    const unsubscribe = onSnapshot(
      settingsRef,
      (docSnap) => {
        if (docSnap.exists()) {
          const data = docSnap.data();
          setDeadlineHour(data.deadlineHour ?? 21);
          setDeadlineMinute(data.deadlineMinute ?? 0);
        }
      },
      (err) => {
        console.warn('[MonthlyMealCalendar] Error listening to deadline settings:', err);
      }
    );

    return () => unsubscribe();
  }, []);



  // 3. Fetch employee bookings (optimized read with IndexedDB cache)
  const loadEmployeeBookings = useCallback(async () => {
    if (!currentUser?.uid) return;
    loadingBookingsRef.current?.abort();
    const controller = new AbortController();
    loadingBookingsRef.current = controller;
    try {
      const datesToScan = new Set();

      // All days of the selected month in currentYear
      const daysInMonth = new Date(currentYear, selectedMonthIndex + 1, 0).getDate();
      for (let day = 1; day <= daysInMonth; day++) {
        const mStr = String(selectedMonthIndex + 1).padStart(2, '0');
        const dStr = String(day).padStart(2, '0');
        datesToScan.add(`${currentYear}-${mStr}-${dStr}`);
      }

      // Dates in menusMap for currentYear
      Object.keys(menusMap).forEach((dateKey) => {
        if (dateKey.startsWith(String(currentYear))) {
          datesToScan.add(dateKey);
        }
      });

      // Recent window around today (past 14 days, upcoming 14 days)
      for (let i = -14; i <= 14; i++) {
        const d = new Date(todayDate);
        d.setDate(todayDate.getDate() + i);
        const dateStr = getLocalDateString(d);
        if (dateStr.startsWith(String(currentYear))) {
          datesToScan.add(dateStr);
        }
      }

      const results = {};
      const lookup = bookingApiEnabled ? await bookings.read(currentUser.uid, datesToScan, controller.signal) : null;
      const promises = Array.from(datesToScan).map(async (dateStr) => {
        try {
          const selectionRef = doc(db, 'mealSelections', dateStr, 'users', currentUser.uid);
          const cacheKey = docCacheKey('mealSelections', dateStr, 'users', currentUser.uid);
          const res = lookup ? lookup(dateStr) : await getDocWithCache(selectionRef, cacheKey);

          if (res.fromCache) setOffline(true);

          if (res.exists && res.data) {
            const data = res.data;
            const isCancelled = String(data.status || '').toLowerCase() === 'cancelled';

            if (!isCancelled) {
              const bookedMeals = ['breakfast', 'lunch', 'snacks', 'dinner'].filter((mealKey) => {
                const val = data[mealKey];
                return val === true || (Array.isArray(val) && val.length > 0);
              });

              if (bookedMeals.length > 0) {
                results[dateStr] = {
                  date: dateStr,
                  count: bookedMeals.length,
                  meals: bookedMeals,
                  status: data.status || 'Confirmed',
                  raw: data
                };
              }
            } else {
              results[dateStr] = {
                date: dateStr,
                count: 0,
                meals: [],
                status: 'cancelled',
                raw: data
              };
            }
          }
        } catch (fetchErr) {
          console.warn(`[MonthlyMealCalendar] Failed reading booking for ${dateStr}:`, fetchErr);
        }
      });

      await Promise.all(promises);
      if (controller.signal.aborted) return;
      setBookingsMap(results);
      setBookingError(null);
    } catch (err) {
      if (controller.signal.aborted) return;
      if (bookingApiEnabled) setBookingError(err.message);
      console.error('[MonthlyMealCalendar] Error loading bookings:', err);
    }
  }, [currentUser?.uid, currentYear, selectedMonthIndex, menusMap, todayDate]);

  useEffect(() => {
    loadEmployeeBookings();
    if (bookingApiEnabled) window.addEventListener('online', loadEmployeeBookings);
    return () => {
      loadingBookingsRef.current?.abort();
      window.removeEventListener('online', loadEmployeeBookings);
    };
  }, [loadEmployeeBookings, refreshTrigger]);

  // Month navigation
  const goToMonth = (delta) => {
    setViewMonth(({ year, month }) => {
      const d = new Date(year, month + delta, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const handleToday = () => {
    setViewMonth({ year: todayDate.getFullYear(), month: todayDate.getMonth() });
  };

  const isViewingTodayMonth =
    viewMonth.year === todayDate.getFullYear() && viewMonth.month === todayDate.getMonth();

  // Calculate days for the shown month (Mon–Sat, excluding Sundays)
  const getMonthDays = (monthIndex) => {
    const daysInMonth = new Date(currentYear, monthIndex + 1, 0).getDate();
    const firstDayIndex = new Date(currentYear, monthIndex, 1).getDay();
    const leadingBlanks = firstDayIndex === 0 ? 0 : firstDayIndex - 1;

    const blanks = Array.from({ length: leadingBlanks }, (_, i) => i);
    const days = Array.from({ length: daysInMonth }, (_, i) => i + 1)
      .filter((day) => new Date(currentYear, monthIndex, day).getDay() !== 0);

    return { blanks, days };
  };

  const monthIndex = viewMonth.month;
  const monthName = MONTH_NAMES[monthIndex];
  const { blanks, days } = getMonthDays(monthIndex);

  return (
    <div className="monthly-meal-calendar">
      {offline && (
        <div className="calendar-offline-banner">
          <AlertTriangle size={15} />
          <span>You're offline — showing saved menus and bookings.</span>
        </div>
      )}

      {(error || bookingError) && (
        <div className="calendar-error-banner">
          <AlertTriangle size={15} />
          <span>{error || bookingError}</span>
          <button
            type="button"
            className="btn-retry"
            onClick={loadEmployeeBookings}
          >
            <RefreshCw size={13} /> Retry
          </button>
        </div>
      )}

      <div className="compact-calendar-card">
        <div className="compact-calendar-header">
          <h2 className="compact-month-title">
            {monthName} {currentYear}
            {loading && <span className="calendar-syncing-tag">Syncing…</span>}
          </h2>
          <div className="compact-calendar-controls">
            {!isViewingTodayMonth && (
              <button
                type="button"
                className="compact-today-btn"
                onClick={handleToday}
              >
                Today
              </button>
            )}
            <button
              type="button"
              className="compact-nav-btn"
              onClick={() => goToMonth(-1)}
              aria-label="Previous month"
            >
              <ChevronLeft size={18} />
            </button>
            <button
              type="button"
              className="compact-nav-btn"
              onClick={() => goToMonth(1)}
              aria-label="Next month"
            >
              <ChevronRight size={18} />
            </button>
          </div>
        </div>

        <div className="weekdays-row" role="row">
          {WEEKDAY_HEADERS.map((header) => (
            <div
              key={header.short}
              className={`weekday-cell ${header.isWeekend ? 'is-weekend' : ''}`}
              title={header.name}
              role="columnheader"
            >
              <span className="weekday-letter">{header.short}</span>
            </div>
          ))}
        </div>

        <div className="days-grid" role="grid">
          {blanks.map((blankIndex) => (
            <div
              key={`blank-${blankIndex}`}
              className="day-cell-empty"
              aria-hidden="true"
            />
          ))}

          {days.map((day) => {
            const monthNum = String(monthIndex + 1).padStart(2, '0');
            const dayNum = String(day).padStart(2, '0');
            const dateStr = `${currentYear}-${monthNum}-${dayNum}`;

            const isToday = dateStr === todayStr;
            const isPast = dateStr < todayStr;
            const isSelected = !isPast && dateStr === selectedDate;
            const isSunday = new Date(currentYear, monthIndex, day).getDay() === 0;

            const dayBooking = bookingsMap[dateStr];
            const bookedMeals = !isPast && dayBooking && dayBooking.status !== 'cancelled'
              ? (dayBooking.meals || [])
              : [];
            const hasBooking = bookedMeals.length > 0;
            const bookedLabels = MEAL_DOTS
              .filter((meal) => bookedMeals.includes(meal.key))
              .map((meal) => meal.label);

            return (
              <button
                key={dateStr}
                type="button"
                className={`day-cell-btn ${isToday ? 'is-today' : ''} ${isSelected ? 'is-selected' : ''} ${isSunday ? 'is-sunday' : ''} ${isPast ? 'is-past' : ''} ${hasBooking ? 'is-booked' : ''}`}
                onClick={() => handleDateClick(dateStr)}
                disabled={isPast}
                title={isPast ? 'Past date' : hasBooking ? `Booked: ${bookedLabels.join(', ')}` : undefined}
                aria-label={`${monthName} ${day}, ${currentYear}${isPast ? ' (Past date)' : ''}${isToday ? ' (Today)' : ''}${isSelected ? ' (Selected)' : ''}${hasBooking ? ` (Booked: ${bookedLabels.join(', ')})` : ''}`}
                aria-pressed={isSelected}
              >
                <span className="day-number">{day}</span>

                <div className="day-indicators-container">
                  {MEAL_DOTS.map((meal) => (
                    bookedMeals.includes(meal.key) && (
                      <span
                        key={meal.key}
                        className={`indicator-dot dot-meal-${meal.key}`}
                        title={meal.label}
                      />
                    )
                  ))}
                </div>
              </button>
            );
          })}
        </div>

        <div className="compact-legend">
          {MEAL_DOTS.map((meal) => (
            <span key={meal.key}>
              <span className={`legend-dot dot-meal-${meal.key}`} />
              {meal.label}
            </span>
          ))}
          <span className="compact-legend-hint">Tap a date to book</span>
        </div>

        <button
          type="button"
          className="bulk-open-btn"
          onClick={() => setIsBulkOpen(true)}
        >
          <CalendarRange size={16} /> Book a date range
        </button>
      </div>

      {/* Date Details & Meal Booking Panel (Right-side drawer on desktop, bottom sheet on mobile) */}
      <MonthlyDateDetailPanel
        isOpen={isDetailPanelOpen}
        onClose={() => setIsDetailPanelOpen(false)}
        dateStr={selectedDate}
        menuData={selectedMenuData}
        bookingData={bookingsMap[selectedDate]}
        deadlineHour={deadlineHour}
        deadlineMinute={deadlineMinute}
        onBookingUpdated={(dateStr) => {
          loadEmployeeBookings();
          // Let the dashboard refresh My Orders too
          if (onBookingChanged) onBookingChanged(dateStr);
        }}
      />

      {/* Book the same meals for a whole date range */}
      <BulkBookingPanel
        isOpen={isBulkOpen}
        onClose={() => setIsBulkOpen(false)}
        resolveMenu={(dateStr) => resolveMenuForDate(dateStr).menu}
        deadlineHour={deadlineHour}
        deadlineMinute={deadlineMinute}
        onBooked={() => {
          loadEmployeeBookings();
          if (onBookingChanged) onBookingChanged();
        }}
      />
    </div>
  );
};

export default MonthlyMealCalendar;
