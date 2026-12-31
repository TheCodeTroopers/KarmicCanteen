// Only the form uses a two-digit year. Booking keys stay YYYY-MM-DD.
export function formatBulkDate(iso) {
  const [year, month, day] = iso.split('-');
  return [day, month, year.slice(-2)].join('/');
}

export function parseBulkDate(text) {
  const match = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(text);
  if (!match) return '';
  const [, day, month, year] = match;
  const iso = `20${year}-${month}-${day}`;
  const date = new Date(iso + 'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : '';
}
