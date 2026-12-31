import { selection } from '../bookings/policy';
import { meals, type Menu } from '../menus';

type Fields = Record<string, unknown>;
type Meal = typeof meals[number];
type Participant = { name: string; email: string } & Record<Meal, boolean | string[]>;
type Counts = Record<Meal, number>;

function text(value: unknown) {
  return typeof value === 'string' ? value : '';
}

function name(profile: Fields) {
  return text(profile.name) || text(profile.fullName) || text(profile.displayName);
}

function counts(): Counts {
  return { breakfast: 0, lunch: 0, snacks: 0, dinner: 0 };
}

// Keep historical item names for CSV, stripping any other fields from legacy objects.
function participant(data: Fields, profile: Fields = {}): Participant {
  const row = { name: name(profile) || text(data.name), email: text(data.email) || 'Unknown' } as Participant;
  for (const key of meals) {
    const value = data[key];
    if (!Array.isArray(value)) {
      row[key] = value === true;
      continue;
    }
    const names = value.map(item => text(item?.name ?? item)).filter(Boolean);
    // Even an unnamed item in a non-empty historical list was an opt-in.
    row[key] = value.length && !names.length ? true : names;
  }
  return row;
}

export function dailyData(date: string, profiles: Map<string, Fields>, bookings: Map<string, Fields>) {
  const employees = [];
  const directory = new Set<string>();
  const opted = counts();
  for (const [uid, profile] of profiles) {
    if (!['employee', 'student'].includes(text(profile.role).toLowerCase())) continue;
    directory.add(uid);
    const email = text(profile.email);
    const chosen = selection(bookings.get(uid)).meals;
    for (const key of meals) if (chosen[key]) opted[key]++;
    employees.push({
      uid, name: name(profile) || email || 'Unnamed employee', email,
      employeeId: text(profile.employeeId), department: text(profile.department),
      submitted: bookings.has(uid), meals: chosen
    });
  }
  employees.sort((a, b) => a.name.localeCompare(b.name));

  const totals = counts();
  const participants: Participant[] = [];
  let outsideDirectory = 0;
  for (const [uid, data] of bookings) {
    const booking = selection(data);
    if (!booking.active) continue;
    if (!directory.has(uid)) outsideDirectory++;
    for (const key of meals) if (booking.meals[key]) totals[key]++;
    participants.push(participant(data, profiles.get(uid)));
  }

  const totalParticipants = participants.length;
  const totalEmployees = employees.length;
  const totalMealsOrdered = Object.values(totals).reduce((sum, n) => sum + n, 0);
  const notSubmitted = employees.filter(employee => !employee.submitted).length;
  const mealCounts = {} as Record<Meal, { opted: number; notOpted: number; notSubmitted: number; outsideDirectory: number }>;
  for (const key of meals) {
    mealCounts[key] = { opted: opted[key], notOpted: totalEmployees - opted[key], notSubmitted,
      outsideDirectory: totals[key] - opted[key] };
  }
  return {
    dashboard: {
      date, totalEmployees, todayParticipants: totalParticipants, totalMealsOrdered,
      participationRate: totalEmployees ? (100 * totalParticipants / totalEmployees).toFixed(1) : 0,
      breakfastOrders: totals.breakfast, lunchOrders: totals.lunch,
      snacksOrders: totals.snacks, dinnerOrders: totals.dinner
    },
    participation: { date, totalEmployees, totalParticipants, outsideDirectory, mealCounts, employees },
    report: { ...totals, totalParticipants, participants, hasData: bookings.size > 0 }
  };
}

// An opt-in covers every available menu item. Legacy lists count only their named items.
export function countItems(participants: Participant[], menu: Menu | null) {
  const result = {} as Record<Meal, { name: string; count: number }[]>;
  for (const key of meals) {
    const tally = new Map<string, { name: string; count: number }>();
    function add(raw: string, count: number) {
      const name = raw.trim();
      if (!name || !count) return;
      const id = name.toLowerCase();
      const entry = tally.get(id) ?? { name, count: 0 };
      entry.count += count;
      tally.set(id, entry);
    }
    let orders = 0;
    for (const row of participants) {
      const value = row[key];
      if (value === true) orders++;
      if (Array.isArray(value)) for (const item of value) add(item, 1);
    }
    const seen = new Set<string>();
    for (const item of menu?.[key] ?? []) {
      const id = item.name.toLowerCase();
      if (!seen.has(id) && item.available) add(item.name, orders);
      seen.add(id);
    }
    result[key] = [...tally.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  }
  return result;
}

function number(value: unknown) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

export function summary(date: string, data: Fields) {
  return { date, generatedAt: text(data.generatedAt), hasData: data.hasData === true,
    totalParticipants: number(data.totalParticipants), breakfast: number(data.breakfast),
    lunch: number(data.lunch), snacks: number(data.snacks), dinner: number(data.dinner) };
}

export function savedReport(date: string, data: Fields, menu: Menu | null) {
  const participants = Array.isArray(data.participants)
    ? data.participants.filter(row => row && typeof row === 'object').map(row => participant(row)) : [];
  return { ...summary(date, data), participants, itemCounts: countItems(participants, menu) };
}
