// Calendar keys are local days. Parsing them as UTC can move a booking back a day.
export function formatAdminDate(value, fallback = '—', includeTime = false) {
  if (value == null || value === '') return fallback;
  const dayKey = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = dayKey ? new Date(value + 'T00:00:00')
    : typeof value.toDate === 'function' ? value.toDate()
    : typeof value.seconds === 'number' ? new Date(value.seconds * 1000)
    : new Date(value);
  if (!Number.isFinite(date.getTime())) return fallback;
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const year = String(date.getFullYear()).padStart(4, '0');
  if (dayKey && value !== `${year}-${month}-${day}`) return fallback;
  const label = `${day}/${month}/${year}`;
  if (!includeTime) return label;
  return label + ' ' + date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
}
