// src/components/Employee/BulkBookingPanel.jsx
// Book the same meals for every day in a custom date range (e.g. 1 Dec to
// 26 Jan). Sundays are skipped as the weekly holiday, dates whose booking has
// closed are skipped, and days already booked are kept unless the employee
// chooses to change them. Each day is saved as its own booking.
import { useState, useEffect, useMemo, useRef } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../../firebase/config';
import { bookingApiEnabled, bookings } from '../../utils/bookingApi';
import { useAuth } from '../../context/useAuth';
import { cacheDocument, docCacheKey, getDocWithCache } from '../../utils/indexedDbCache';
import { formatBulkDate, parseBulkDate } from '../../utils/bulkDate';
import { getLocalDateString, parseLocalDate } from '../../utils/dateUtils';
import { buildBookingPayload, createEmptyMealChoices } from '../../utils/mealSelectionUtils';
import {
  MAX_RANGE_DAYS,
  addDays,
  getFirstBookableDate,
  isBookingClosed,
  listDatesInRange,
  planBulkBooking,
} from '../../utils/bulkBooking';
import { X, Coffee, Soup, Cookie, ChefHat, Check, CheckCircle2, AlertTriangle, CalendarRange } from 'lucide-react';
import './MonthlyDateDetailPanel.css';
import './BulkBookingPanel.css';

const MEALS = [
  { key: 'breakfast', label: 'Breakfast', icon: Coffee },
  { key: 'lunch', label: 'Lunch', icon: Soup },
  { key: 'snacks', label: 'Snacks', icon: Cookie },
  { key: 'dinner', label: 'Dinner', icon: ChefHat },
];

const formatReadableDate = (dateStr, fallback) => {
  const d = parseLocalDate(dateStr);
  if (!d) return fallback;
  return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
};

function BulkDateField({ label, value, min, max = '2099-12-31', disabled, placeholder, onChange }) {
  const id = 'bulk-' + label.toLowerCase();
  const inputRef = useRef(null);

  const openPicker = () => {
    if (disabled) return;
    const input = inputRef.current;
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

  return (
    <div className="bulk-field">
      <label htmlFor={id}>{label}</label>
      <div className="bulk-date-control">
        <button
          id={id}
          type="button"
          className={`bulk-date-btn ${value ? '' : 'is-placeholder'}`}
          disabled={disabled}
          onClick={openPicker}
        >
          <CalendarRange size={16} className="bulk-date-btn-icon" aria-hidden="true" />
          <span>{formatReadableDate(value, placeholder)}</span>
        </button>
        <input
          ref={inputRef}
          type="date"
          className="bulk-date-hidden"
          aria-label={`Choose ${label} date from calendar`}
          min={min}
          max={max}
          value={value || ''}
          disabled={disabled}
          tabIndex={-1}
          onChange={(event) => {
            const picker = event.target;
            if (picker.validity.valid) onChange(picker.value ? formatBulkDate(picker.value) : '');
          }}
        />
      </div>
    </div>
  );
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// Up to three dates, then "and N more"
const listDays = (dates) => {
  const shown = dates.slice(0, 3).map(formatBulkDate).join(', ');
  return dates.length > 3 ? `${shown} and ${dates.length - 3} more` : shown;
};

const BulkBookingPanel = ({
  isOpen,
  onClose,
  resolveMenu,
  deadlineHour = 21,
  deadlineMinute = 0,
  onBooked,
}) => {
  const { currentUser } = useAuth();
  const firstBookable = getFirstBookableDate(deadlineHour, deadlineMinute);

  const [fromText, setFrom] = useState(formatBulkDate(firstBookable));
  const [toText, setTo] = useState('');
  const from = parseBulkDate(fromText);
  const to = parseBulkDate(toText);
  const lastDay = from >= firstBookable ? addDays(from, MAX_RANGE_DAYS - 1) : '';
  const [meals, setMeals] = useState(createEmptyMealChoices);
  const [replaceExisting, setReplaceExisting] = useState(false);
  const [existing, setExisting] = useState({});
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState(null); // { type, text }
  // Bumped after a save so the range is checked again
  const [reloadKey, setReloadKey] = useState(0);

  // Fresh form each time it opens
  useEffect(() => {
    if (!isOpen) return;
    setFrom(formatBulkDate(getFirstBookableDate(deadlineHour, deadlineMinute)));
    setTo('');
    setMeals(createEmptyMealChoices());
    setReplaceExisting(false);
    setResult(null);
  }, [isOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (e) => { if (e.key === 'Escape' && !saving) onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose, saving]);

  const dates = useMemo(() => from < firstBookable ? [] : listDatesInRange(from, to), [from, to, firstBookable]);
  const rangeTooLong = dates === null;
  const rangeReversed = Boolean(from && to && from > to);

  // Read the employee's saved bookings for the range
  useEffect(() => {
    if (bookingApiEnabled) return;
    if (!isOpen || !currentUser?.uid || !dates || dates.length === 0) {
      setExisting({});
      setChecking(false);
      return undefined;
    }
    let cancelled = false;
    setChecking(true);
    Promise.all(
      dates.map(async (date) => {
        try {
          const { data, exists } = await getDocWithCache(
            doc(db, 'mealSelections', date, 'users', currentUser.uid),
            docCacheKey('mealSelections', date, 'users', currentUser.uid)
          );
          return [date, exists ? data : undefined];
        } catch {
          return [date, undefined];
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      setExisting(Object.fromEntries(entries));
      setChecking(false);
    });
    return () => { cancelled = true; };
  }, [isOpen, currentUser?.uid, dates, reloadKey]);

  const anyMealChosen = Object.values(meals).some(Boolean);
  const [preview, setPreview] = useState(null);
  const request = useMemo(() => {
    if (!bookingApiEnabled || !isOpen || !dates?.length || !anyMealChosen) return null;
    return { from, to, meals, replaceExisting };
  }, [isOpen, dates, anyMealChosen, from, to, meals, replaceExisting]);

  useEffect(() => {
    if (!request || !currentUser?.uid) return;
    const controller = new AbortController();
    setChecking(true);
    const timer = setTimeout(async () => {
      try {
        const plan = await bookings.preview(currentUser.uid, request, controller.signal);
        if (!controller.signal.aborted) setPreview({ request, plan, reloadKey });
      } catch (error) {
        if (!controller.signal.aborted) setResult({ type: 'error', text: error.message });
      } finally {
        if (!controller.signal.aborted) setChecking(false);
      }
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [currentUser?.uid, request, reloadKey]);

  const plan = useMemo(() => {
    if (bookingApiEnabled) {
      return preview?.request === request && preview.reloadKey === reloadKey ? preview.plan : null;
    }
    if (!dates || dates.length === 0 || !anyMealChosen) return null;
    return planBulkBooking({
      dates,
      meals,
      resolveMenu,
      isClosed: (date) => isBookingClosed(date, deadlineHour, deadlineMinute),
      existing,
      replaceExisting,
    });
  }, [dates, meals, anyMealChosen, resolveMenu, deadlineHour, deadlineMinute, existing, replaceExisting, preview, request, reloadKey]);

  const toggleMeal = (key) => {
    setResult(null);
    setMeals((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const saveDirectly = async () => {
    const outcomes = await Promise.allSettled(
      plan.toBook.map(async ({ date, meals: dayMeals, isModified }) => {
        const payload = buildBookingPayload({
          uid: currentUser.uid,
          email: currentUser.email || '',
          dateStr: date,
          meals: dayMeals,
          isModified,
        });
        await setDoc(doc(db, 'mealSelections', date, 'users', currentUser.uid), payload);
        await cacheDocument(docCacheKey('mealSelections', date, 'users', currentUser.uid), payload);
        return date;
      })
    );

    const failed = plan.toBook
      .filter((_, i) => outcomes[i].status === 'rejected')
      .map((item) => item.date);
    const bookedCount = plan.toBook.length - failed.length;
    return { bookedCount, failed };
  };

  const handleBook = async () => {
    if (!currentUser || !plan?.toBook.length || saving || checking) return;
    setSaving(true);
    setResult(null);
    let outcome;
    try {
      outcome = bookingApiEnabled ? await bookings.bulk(currentUser.uid, request, plan) : await saveDirectly();
    } catch (error) {
      setResult({ type: 'error', text: error.message });
      return;
    } finally {
      setSaving(false);
      setReloadKey(k => k + 1);
    }
    const { bookedCount, failed } = outcome;

    if (failed.length === 0) {
      setResult({ type: 'success', text: `Booked ${plural(bookedCount, 'day')}.` });
    } else if (bookedCount > 0) {
      setResult({
        type: 'error',
        text: `Booked ${plural(bookedCount, 'day')}. Could not book ${listDays(failed)} — please try those again.`,
      });
    } else {
      setResult({ type: 'error', text: 'No days were booked. Review the refreshed preview before retrying.' });
    }

    if (bookedCount > 0) onBooked?.();
  };

  if (!isOpen) return null;

  const missingLabel = (keys) =>
    keys.map((k) => MEALS.find((m) => m.key === k).label.toLowerCase()).join(' or ');

  // Plain-language notes about the days that will be skipped
  const notes = [];
  if (plan) {
    if (plan.closed.length) notes.push(`${plural(plan.closed.length, 'day')} skipped — booking closed (${listDays(plan.closed)})`);
    if (plan.alreadyBooked.length) notes.push(`${plural(plan.alreadyBooked.length, 'day')} already booked, left as they are`);
    const changing = plan.toBook.filter((item) => item.isModified).length;
    if (changing) notes.push(`${plural(changing, 'day')} already booked will be changed to these meals`);
    if (plan.noMenu.length) notes.push(`${plural(plan.noMenu.length, 'day')} skipped — no menu set (${listDays(plan.noMenu)})`);
    if (plan.partial.length) {
      const sample = plan.toBook.find((item) => item.missing.length > 0);
      notes.push(`On ${plural(plan.partial.length, 'day')}, no ${missingLabel(sample.missing)} is served, so only the other meals are booked`);
    }
  }

  const bookCount = plan ? plan.toBook.length : 0;
  let hint = '';
  if (!from || (toText && !to)) hint = 'Enter a valid date in DD/MM/YY format.';
  else if (from < firstBookable) hint = `Start on or after ${formatBulkDate(firstBookable)}.`;
  else if (!to) hint = 'Pick the last day you want meals.';
  else if (rangeReversed) hint = 'The end date is before the start date.';
  else if (rangeTooLong) hint = `Pick a range of up to ${MAX_RANGE_DAYS} days.`;
  else if (!anyMealChosen) hint = 'Choose at least one meal.';

  return (
    <div className="booking-pop-overlay" onClick={() => !saving && onClose?.()} role="dialog" aria-modal="true" aria-label="Book a date range">
      <div className="booking-pop bulk-pop" onClick={(e) => e.stopPropagation()}>
        <div className="booking-pop-header">
          <div className="booking-pop-heading">
            <h2><CalendarRange size={18} /> Book a date range</h2>
          </div>
          <button type="button" className="booking-pop-close" onClick={onClose} disabled={saving} aria-label="Close">
            <X size={18} />
          </button>
        </div>
        <p className="booking-pop-deadline">Book the same meals for every day.</p>

        <div className="bulk-presets" role="group" aria-label="Quick date ranges">
          {[
            {
              label: 'This week',
              compute: () => {
                const start = parseLocalDate(firstBookable) || new Date();
                const day = start.getDay();
                const daysToSat = day === 0 ? 6 : 6 - day;
                const end = new Date(start);
                end.setDate(start.getDate() + daysToSat);
                return [firstBookable, getLocalDateString(end)];
              }
            },
            { label: '1 week', compute: () => [firstBookable, addDays(firstBookable, 6)] },
            { label: '2 weeks', compute: () => [firstBookable, addDays(firstBookable, 13)] },
            {
              label: 'This month',
              compute: () => {
                const start = parseLocalDate(firstBookable) || new Date();
                const end = new Date(start.getFullYear(), start.getMonth() + 1, 0);
                return [firstBookable, getLocalDateString(end)];
              }
            }
          ].map((preset) => {
            const [pFrom, pTo] = preset.compute();
            const isActive = from === pFrom && to === pTo;
            return (
              <button
                key={preset.label}
                type="button"
                className={`bulk-preset-btn ${isActive ? 'active' : ''}`}
                disabled={saving}
                onClick={() => {
                  setResult(null);
                  setFrom(formatBulkDate(pFrom));
                  setTo(formatBulkDate(pTo));
                }}
              >
                {preset.label}
              </button>
            );
          })}
        </div>

        <div className="bulk-range">
          <BulkDateField
            label="From"
            value={from}
            min={firstBookable}
            placeholder="Pick start date"
            onChange={(text) => { setResult(null); setFrom(text); }}
            disabled={saving}
          />
          <BulkDateField
            label="To"
            value={to}
            min={from > firstBookable ? from : firstBookable}
            max={lastDay.startsWith('20') ? lastDay : undefined}
            placeholder="Pick end date"
            onChange={(text) => { setResult(null); setTo(text); }}
            disabled={saving}
          />
        </div>

        <p className="bulk-section-label">Meals</p>
        <ul className="booking-pop-meals bulk-meals">
          {MEALS.map((meal) => (
            <li key={meal.key}>
              <button
                type="button"
                className={`booking-pop-meal ${meals[meal.key] ? 'is-chosen' : ''}`}
                onClick={() => toggleMeal(meal.key)}
                disabled={saving}
                aria-pressed={meals[meal.key]}
              >
                <meal.icon size={18} className="booking-pop-meal-icon" />
                <span className="booking-pop-meal-text"><strong>{meal.label}</strong></span>
                <span className="booking-pop-check" aria-hidden="true">
                  {meals[meal.key] && <Check size={14} strokeWidth={3} />}
                </span>
              </button>
            </li>
          ))}
        </ul>

        <label className="bulk-replace">
          <input
            type="checkbox"
            checked={replaceExisting}
            onChange={(e) => { setResult(null); setReplaceExisting(e.target.checked); }}
            disabled={saving}
          />
          <span>Also change days I've already booked</span>
        </label>

        {result && (
          <div className={`booking-pop-message ${result.type}`} role="status">
            {result.type === 'success' ? <CheckCircle2 size={14} /> : <AlertTriangle size={14} />}
            <span>{result.text}</span>
          </div>
        )}

        {hint ? (
          <p className="bulk-hint">{hint}</p>
        ) : checking ? (
          <p className="bulk-hint">Checking your bookings…</p>
        ) : plan && (
          <div className="bulk-summary">
            <p className="bulk-summary-main">
              {bookCount > 0
                ? <>{plural(bookCount, 'day')} will be booked</>
                : 'No days to book in this range'}
            </p>
            {notes.length > 0 && (
              <ul className="bulk-summary-notes">
                {notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
            )}
          </div>
        )}

        <div className="booking-pop-footer">
          <div className="booking-pop-actions">
            <button type="button" className="booking-pop-btn is-ghost" onClick={onClose} disabled={saving}>
              {result?.type === 'success' ? 'Done' : 'Close'}
            </button>
            <button
              type="button"
              className="booking-pop-btn is-primary"
              onClick={handleBook}
              disabled={saving || checking || Boolean(hint) || bookCount === 0}
            >
              {saving
                ? 'Booking…'
                : !checking && !hint && bookCount > 0
                  ? `Book ${plural(bookCount, 'day')}`
                  : 'Book'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default BulkBookingPanel;
