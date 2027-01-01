// src/utils/mealSelectionUtils.js
//
// Shared helpers for employee meal selections stored at
// mealSelections/{date}/users/{uid}.
//
// Employees choose per meal only (yes/no). The admin's menu decides what is
// served, so selections are stored as booleans: { breakfast: true, lunch: false, ... }.
// Older records may hold arrays of item names; a non-empty array counts as "yes".

export const MEAL_KEYS = ['breakfast', 'lunch', 'snacks', 'dinner'];

export const createEmptyMealChoices = () => ({
  breakfast: false,
  lunch: false,
  snacks: false,
  dinner: false
});

/** True when a stored meal value means the employee wants that meal. */
export const isMealSelected = (value) => {
  if (Array.isArray(value)) return value.length > 0;
  return value === true;
};

/** True when the selection document has been cancelled by the employee. */
export const isCancelledSelection = (data) =>
  String(data?.status || '').trim().toLowerCase() === 'cancelled';

/** True when the employee is actually eating this meal (selected and not cancelled). */
export const isMealActive = (data, mealKey) =>
  Boolean(data) && !isCancelledSelection(data) && isMealSelected(data[mealKey]);

/** Current yes/no choices for every meal; all false for a cancelled booking. */
export const getMealChoicesFromSelection = (data) => {
  const choices = createEmptyMealChoices();
  if (!data || isCancelledSelection(data)) return choices;
  MEAL_KEYS.forEach((key) => {
    choices[key] = isMealSelected(data[key]);
  });
  return choices;
};

/**
 * Normalizes raw menu items into { name, available } objects for display.
 */
export const normalizeMealItemsForSelection = (raw) => {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : typeof raw === 'object' ? Object.values(raw) : [];
  const seen = new Set();
  const result = [];

  for (const item of list) {
    const name = typeof item === 'string' ? item.trim() : String(item?.name || '').trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const available = typeof item === 'string' ? true : item?.available !== false;
    result.push({ name, available });
  }

  return result;
};

/**
 * Builds the mealSelections/{date}/users/{uid} payload from yes/no meal choices.
 */
export const buildBookingPayload = ({ uid, email = '', dateStr, meals, isModified = false, previousTimestamp = null }) => {
  const now = new Date().toISOString();
  const payload = {
    employeeId: uid,
    userId: uid,
    email,
    date: dateStr,
    status: 'Confirmed',
    timestamp: isModified && previousTimestamp ? previousTimestamp : now,
    modified: Boolean(isModified),
    ...(isModified ? { updatedAt: now } : {})
  };
  MEAL_KEYS.forEach((key) => {
    payload[key] = meals?.[key] === true;
  });
  return payload;
};

/**
 * Builds the payload for cancelling a booking. All meals are set to false so
 * no report can count a cancelled order; what was booked is kept in
 * cancelledMeals for the order history.
 */
export const buildCancelledPayload = (raw = {}, { uid, email = '', dateStr, now = new Date() }) => {
  const cancellationTimestamp = now.toISOString();
  const cancelledMeals = {};
  MEAL_KEYS.forEach((key) => {
    cancelledMeals[key] = isMealSelected(raw[key]) || raw.cancelledMeals?.[key] === true;
  });

  const payload = {
    ...raw,
    employeeId: uid,
    userId: uid,
    email,
    date: dateStr,
    status: 'cancelled',
    cancelledAt: cancellationTimestamp,
    cancellationTimestamp,
    cancellationDate: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    cancellationTime: now.toLocaleTimeString('en-US', {
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }),
    cancelledMeals
  };
  MEAL_KEYS.forEach((key) => {
    payload[key] = false;
  });
  return payload;
};

/** Labels of the meals marked true in a choices/cancelledMeals map. */
export const getSelectedMealLabels = (choices = {}) => {
  const labels = { breakfast: 'Breakfast', lunch: 'Lunch', snacks: 'Snacks', dinner: 'Dinner' };
  return MEAL_KEYS.filter((key) => choices[key] === true).map((key) => labels[key]);
};
