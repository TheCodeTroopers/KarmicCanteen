import { AppError } from '../../../core/identity';
import { dateRange, deadline, meals, weekday, type Menu } from '../menus';

type Meal = typeof meals[number];
type Choices = Record<Meal, boolean>;
type Fields = Record<string, unknown>;
type Settings = ReturnType<typeof deadline>;

export function invalid(message: string): never {
  throw new AppError(400, 'invalid-argument', message);
}

export function fields(value: unknown, keys: readonly string[]): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) invalid('Unexpected request fields.');
  return value as Fields;
}

export function preferences(value: unknown, patch = false): Partial<Choices> {
  const input = fields(value, meals);
  const values = Object.values(input);
  if (!values.length || values.some(v => typeof v !== 'boolean')) invalid('Provide boolean meal choices.');
  if (!patch && !values.includes(true)) invalid('Select at least one meal.');
  return input as Partial<Choices>;
}

export function version(value: unknown): string {
  if (typeof value !== 'string' || !/^\d+\.\d{9}$/.test(value)) invalid('Provide the booking version from the latest read.');
  return value;
}

export function bulkRequest(value: unknown, preview: boolean) {
  const input = fields(value, ['from', 'to', 'meals', 'replaceExisting', ...(preview ? [] : ['versions'])]);
  const dates = dateRange(input.from, input.to);
  if (input.replaceExisting !== undefined && typeof input.replaceExisting !== 'boolean') {
    invalid('replaceExisting must be boolean.');
  }
  const versions: Record<string, string> = {};
  if (input.versions !== undefined) {
    for (const [date, token] of Object.entries(fields(input.versions, dates))) versions[date] = version(token);
  }
  return { dates, wanted: preferences(input.meals), replace: input.replaceExisting === true,
    versions, fromPreview: input.versions !== undefined };
}

const indiaOffset = 330 * 60000;
export function indiaDate(now: number) {
  return new Date(now + indiaOffset).toISOString().slice(0, 10);
}

// Match the Firestore rule exactly. Midnight on the preceding day is a valid cutoff.
export function closure(date: string, settings: Settings, now: number) {
  if (weekday(date) === 'sunday') return 'sunday';
  const minutes = settings.deadlineHour * 60 + settings.deadlineMinute;
  const cutoff = Date.parse(date) - 86400000 - indiaOffset + minutes * 60000;
  return now >= cutoff ? 'closed' : null;
}

function selected(value: unknown) {
  return value === true || (Array.isArray(value) && value.length > 0);
}

export function choices(data: Fields = {}): Choices {
  return {
    breakfast: selected(data.breakfast), lunch: selected(data.lunch),
    snacks: selected(data.snacks), dinner: selected(data.dinner)
  };
}

export function selection(data: Fields | undefined) {
  const cancelled = String(data?.status ?? '').trim().toLowerCase() === 'cancelled';
  const stored = choices(data);
  const previous = choices((data?.cancelledMeals ?? {}) as Fields);
  for (const key of meals) previous[key] ||= stored[key];
  return {
    cancelled, active: !cancelled && Object.values(stored).some(Boolean),
    meals: cancelled ? choices() : stored,
    cancelledMeals: cancelled ? previous : undefined
  };
}

export function available(wanted: Partial<Choices>, menu: Menu | null) {
  const served = choices();
  const missing: Meal[] = [];
  for (const key of meals) {
    if (!wanted[key]) continue;
    if (menu?.[key].some(item => item.available)) served[key] = true;
    else missing.push(key);
  }
  return { meals: served, missing };
}

export function cancellation(now: number, previous: Choices) {
  const stamp = new Date(now).toISOString();
  return {
    ...choices(), status: 'cancelled', cancelledMeals: previous,
    cancelledAt: stamp, cancellationTimestamp: stamp, cancellationDate: indiaDate(now),
    cancellationTime: new Date(now).toLocaleTimeString('en-US', {
      timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true
    })
  };
}
