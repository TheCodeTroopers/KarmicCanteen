// src/utils/bulkBooking.js
// Helpers for booking meals over a date range in one go.
// Each date is still its own mealSelections document, so the same rules
// as single-day booking apply: no Sundays, and no dates past their cutoff.
import { getLocalDateString, isSundayDate, parseLocalDate } from './dateUtils';
import {
  MEAL_KEYS,
  isCancelledSelection,
  getMealChoicesFromSelection,
  normalizeMealItemsForSelection,
} from './mealSelectionUtils';

// Longest range one booking can cover (about three months).
export const MAX_RANGE_DAYS = 92;

/**
 * True when booking for dateStr is closed: past dates, today, and tomorrow
 * once today's cutoff time has passed. Matches the Firestore rule.
 */
export const isBookingClosed = (dateStr, deadlineHour = 21, deadlineMinute = 0, now = new Date()) => {
  const todayStr = getLocalDateString(now);
  if (dateStr <= todayStr) return true;

  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (dateStr === getLocalDateString(tomorrow)) {
    const currentMinutes = now.getHours() * 60 + now.getMinutes();
    return currentMinutes >= deadlineHour * 60 + deadlineMinute;
  }
  return false;
};

/** First date that can still be booked right now (YYYY-MM-DD). */
export const getFirstBookableDate = (deadlineHour = 21, deadlineMinute = 0, now = new Date()) => {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  while (isBookingClosed(getLocalDateString(d), deadlineHour, deadlineMinute, now) || d.getDay() === 0) {
    d.setDate(d.getDate() + 1);
  }
  return getLocalDateString(d);
};

/** Adds days to a YYYY-MM-DD date. */
export const addDays = (dateStr, days) => {
  const d = parseLocalDate(dateStr);
  d.setDate(d.getDate() + days);
  return getLocalDateString(d);
};

/**
 * Every date from `from` to `to`, inclusive. Returns [] when the range is
 * invalid (missing, reversed) and null when it is longer than MAX_RANGE_DAYS.
 */
export const listDatesInRange = (from, to) => {
  const start = parseLocalDate(from);
  const end = parseLocalDate(to);
  if (!start || !end || start > end) return [];

  const dates = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    dates.push(getLocalDateString(cursor));
    if (dates.length > MAX_RANGE_DAYS) return null;
    cursor.setDate(cursor.getDate() + 1);
  }
  return dates;
};

/** True when the menu has at least one available item for the meal. */
export const mealHasMenu = (menu, mealKey) =>
  Boolean(menu && normalizeMealItemsForSelection(menu[mealKey]).some((item) => item.available));

/** True when a saved selection is an active booking with at least one meal. */
export const isActiveBooking = (data) =>
  Boolean(data) &&
  !isCancelledSelection(data) &&
  MEAL_KEYS.some((key) => getMealChoicesFromSelection(data)[key]);

/**
 * Decides what happens to each date in the range.
 *
 * @param {string[]} dates          Dates in the range
 * @param {object}   meals          { breakfast: bool, lunch: bool, ... } wanted meals
 * @param {function} resolveMenu    dateStr -> menu object or null
 * @param {function} isClosed       dateStr -> true when booking is closed
 * @param {object}   existing       dateStr -> saved selection data (or undefined)
 * @param {boolean}  replaceExisting  Rebook dates that are already booked
 * @returns {{ toBook, sundays, closed, alreadyBooked, noMenu, partial }}
 *   toBook items: { date, meals, isModified, missing } where missing lists the
 *   wanted meals that have no menu that day.
 */
export const planBulkBooking = ({
  dates,
  meals,
  resolveMenu,
  isClosed,
  existing = {},
  replaceExisting = false,
}) => {
  const plan = { toBook: [], sundays: [], closed: [], alreadyBooked: [], noMenu: [], partial: [] };
  const wanted = MEAL_KEYS.filter((key) => meals?.[key]);

  dates.forEach((date) => {
    if (isSundayDate(date)) {
      plan.sundays.push(date);
      return;
    }
    if (isClosed(date)) {
      plan.closed.push(date);
      return;
    }

    const active = isActiveBooking(existing[date]);
    if (active && !replaceExisting) {
      plan.alreadyBooked.push(date);
      return;
    }

    const menu = resolveMenu(date);
    const served = wanted.filter((key) => mealHasMenu(menu, key));
    if (served.length === 0) {
      plan.noMenu.push(date);
      return;
    }

    const dayMeals = {};
    MEAL_KEYS.forEach((key) => {
      dayMeals[key] = served.includes(key);
    });
    const missing = wanted.filter((key) => !served.includes(key));
    plan.toBook.push({ date, meals: dayMeals, isModified: active, missing });
    if (missing.length > 0) plan.partial.push(date);
  });

  return plan;
};
