import { createRoot } from 'react-dom/client';
import App from './src/App.jsx';
import { auth } from './src/firebase/config';
import { signInWithEmailAndPassword } from 'firebase/auth';

const find = selector => document.querySelector(selector);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(read, label) {
  for (let i = 0; i < 150; i++) {
    if (read()) return;
    await delay(100);
  }
  throw new Error(label + ' on ' + location.pathname + ' ' + document.body.innerText.slice(0, 180));
}
async function click(selector) {
  await waitFor(() => find(selector) && !find(selector).disabled, selector);
  find(selector).click();
  await delay(100);
}

async function signIn(role) {
  await waitFor(() => find('#login-password'), 'login');
  await signInWithEmailAndPassword(auth, role + '@example.test', 'emulator-test');
  await waitFor(() => find('.navbar-actions button'), 'navbar');
}
async function selectDate(selector, date) {
  await waitFor(() => find(selector) && !find(selector).disabled, selector);
  const input = find(selector);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, date);
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await delay(100);
}

async function captureDownload(selector) {
  const create = URL.createObjectURL;
  let file;
  URL.createObjectURL = blob => {
    file = blob;
    return create.call(URL, blob);
  };
  try {
    await click(selector);
    await waitFor(() => file, selector + ' file');
    return file;
  } finally {
    URL.createObjectURL = create;
  }
}

async function book() {
  await signIn('employee');
  await waitFor(() => find('.bulk-open-btn'), 'employee calendar');
  await click('.bulk-open-btn');
  await waitFor(() => find('#bulk-from'), 'bulk date fields');
  const from = find('#bulk-from').value;
  const to = find('#bulk-to');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(to, from);
  to.dispatchEvent(new Event('input', { bubbles: true }));
  await click('.bulk-meals .booking-pop-meal');
  await click('.bulk-pop .is-primary');
  await waitFor(() => find('.bulk-pop .booking-pop-message.success'), 'save');
  await click('.bulk-pop .is-ghost');
  await waitFor(() => find('.slim-order-row'), 'order history');
  const [day, month, year] = from.split(/\D/);
  sessionStorage.setItem('booked', [year.length === 2 ? '20' + year : year, month, day].join('-'));
  location.reload();
}

async function run() {
  createRoot(find('#root')).render(<App />);
  const date = sessionStorage.getItem('booked');
  if (!date) {
    await book();
    return;
  }
  await waitFor(() => find('.slim-order-row'), 'restored order');
  window.dispatchEvent(new Event('online'));
  await delay(300);
  await waitFor(() => find('.slim-order-row'), 'order after reconnect');
  await click('.navbar-actions button');
  await signIn('admin');
  await waitFor(() => find('.stat-value')?.textContent === '1', 'analytics');
  await click('a[href="/admin/meal-participation"]');
  await selectDate('.mpr-date-control input', date);
  await waitFor(() => find('.mpr-summary-card strong')?.textContent.trim().startsWith('1'), 'breakfast count');
  await waitFor(() => document.body.innerText.includes('Test Employee'), 'participation');
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) originalClick.call(this);
  };
  const excel = await captureDownload('[title="Download Excel report"]');
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(await excel.arrayBuffer(), { type: 'array' });
  if (!JSON.stringify(workbook.Sheets).includes('Test Employee')) throw new Error('Missing employee in workbook');
  const pdf = await captureDownload('[title="Download PDF report"]');
  if (await pdf.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF header');
  await click('a[href="/admin/reports"]');
  await selectDate('.report-controls input[type=date]', date);
  await click('.control-buttons .btn-primary');
  const csv = await (await captureDownload('.control-buttons button:nth-child(2)')).text();
  if (!csv.includes('Total Meals,1') || !csv.includes('Breakfast,"Bread",1')) throw new Error(csv);
  await click('.navbar-actions button');
  await signIn('super_admin');
  await waitFor(() => find('.header-stats-pill')?.textContent.includes('3 Registered'), 'directory');
  await click('.navbar-actions button');
  await waitFor(() => find('#login-password'), 'logout');
  await fetch('/done', { method: 'POST', body: 'ok' });
}
run().catch(error => fetch('/done', { method: 'POST', body: error.message }));
