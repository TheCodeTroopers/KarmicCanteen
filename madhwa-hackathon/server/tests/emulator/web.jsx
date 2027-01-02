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
  await waitFor(() => find('#bulk-from + input')?.value, 'bulk date fields');
  const from = find('#bulk-from + input').value;
  await selectDate('#bulk-to + input', from);
  await click('.bulk-meals .booking-pop-meal');
  await click('.bulk-pop .is-primary');
  await waitFor(() => find('.bulk-pop .booking-pop-message.success'), 'save');
  await click('.bulk-pop .is-ghost');
  await click('a[href="/employee/history"]');
  await waitFor(() => find('.slim-order-row'), 'order history');
  sessionStorage.setItem('booked', from);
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
  const displayDate = date.split('-').reverse().join('/');
  await selectDate('.mpr-date-stepper input', date);
  await waitFor(() => find('.mpr-date-display-btn').textContent.trim() === displayDate, 'participation date');
  await waitFor(() => find('.mpr-summary-card strong')?.textContent.trim().startsWith('1'), 'breakfast count');
  await waitFor(() => document.body.innerText.includes('Test Employee'), 'participation');
  const originalClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) originalClick.call(this);
  };
  const excel = await captureDownload('[title="Download Excel report"]');
  const XLSX = await import('xlsx');
  const workbook = XLSX.read(await excel.arrayBuffer(), { type: 'array' });
  for (const name of workbook.SheetNames) {
    const cell = name === 'Summary' ? 'B2' : 'B1';
    if (workbook.Sheets[name][cell]?.v !== displayDate) throw new Error('Wrong date on ' + name);
  }
  if (!JSON.stringify(workbook.Sheets).includes('Test Employee')) throw new Error('Missing employee in workbook');
  const pdf = await captureDownload('[title="Download PDF report"]');
  if (await pdf.slice(0, 5).text() !== '%PDF-') throw new Error('Invalid PDF header');
  const contents = await pdf.text();
  const pages = contents.match(/\/Type\s*\/Page\b/g)?.length;
  if (!pages || contents.split('Meal Participation Report | ' + displayDate).length - 1 !== pages) {
    throw new Error('Expected one dated footer per PDF page');
  }
  await click('a[href="/admin/reports"]');
  await selectDate('.report-controls input[type=date]', date);
  await waitFor(() => find('.report-controls .admin-date-picker button').textContent.trim() === displayDate, 'report date');
  await click('.control-buttons .btn-primary');
  const csv = await (await captureDownload('.control-buttons button:nth-child(2)')).text();
  if (!csv.includes('Meal date,' + displayDate)) throw new Error('Incorrect CSV date');
  if (!csv.includes('Total Meals,1') || !csv.includes('Breakfast,"Bread",1')) throw new Error(csv);
  await click('.navbar-actions button');
  await signIn('super_admin');
  await waitFor(() => find('.header-stats-pill')?.textContent.includes('3 Registered'), 'directory');
  await click('.navbar-actions button');
  await waitFor(() => find('#login-password'), 'logout');
  await fetch('/done', { method: 'POST', body: 'ok' });
}
run().catch(error => fetch('/done', { method: 'POST', body: error.message }));
