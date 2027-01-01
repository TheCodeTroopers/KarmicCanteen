# Karmic Canteen

Karmic Canteen manages employee meal bookings and canteen operations. The React application uses Firebase Authentication, Firestore and Firebase Cloud Messaging. Vercel serves the web build and Node.js API handlers.

## Web routes

| Route | Access and features |
| --- | --- |
| `/login` | Email and password sign-in |
| `/employee` | Monthly calendar, single-day and bulk bookings, order history, cancellations and notifications |
| `/admin` | Analytics, menus, weekday defaults, reports, meal participation, announcements and settings |
| `/super-admin` | Employee and administrator accounts, including bulk employee imports and participation reports |

The web app reads the role from `users/{uid}`. Each booking in `mealSelections/{date}/users/{uid}` records breakfast, lunch, snacks and dinner. Sundays are closed. The booking cutoff is the previous day at the configured time in India, defaulting to 9 PM.

## How to use Karmic Canteen

[Employees](#employee-bookings) · [Canteen admins](#canteen-administration) · [Super admins](#account-management) · [Local setup](#run-locally) · [Testing](#test-and-troubleshoot) · [API reference](madhwa-hackathon/README.md) · [Deployment and rollback](DEPLOYMENT.md)

### Sign in and manage notifications

1. Open `/login`. For a new account, follow the password setup link sent to your registered email. Sign in with that address and password. Use **Forgot password** to request another link. Check spam if it does not arrive.
2. The app opens the dashboard for your role. If your account opens the wrong dashboard, ask a super admin to check the profile associated with your Firebase Auth UID.
3. To receive push notifications, allow notifications when prompted on the device you use. If previously blocked, allow them in the browser's site permissions and reload. Check the in-app notifications for updates.
4. On a supported browser, use **Install** or **Add to Home Screen** for quick access. Connect to the internet and verify saved orders before relying on them. Sign out from the navigation bar on shared devices.

### Employee bookings

**Book one day**. Open **Meal Booking**, move to the desired month and select an open day. Review the menu, select the available meals you want and confirm. Check the saved choices in **My Orders**. Sunday is closed. For a Wednesday meal with the default cutoff, finish before Tuesday at 9 PM India time.

**Change or cancel**. Find the date under **My Orders → Upcoming** or reopen the calendar day. Edit and save the complete selection, or use the cancellation action and confirm. Recheck the order status. Locked days cannot be changed. **Past** and **All** let you review history. Removing a cancelled entry from the local view only hides it there.

**Book several days**

1. Open **Book a date range** from the meal calendar. **From** starts at the first bookable day. Set **To** to the last day you want, inclusive.
2. Choose dates with the calendar icons or enter **DD/MM/YY**. For example, `04/05/27` means 4 May 2027. You can also type `040527`. The two-digit year refers to 2000–2099. A range can span at most 92 calendar days, including skipped days.
3. Select any combination of breakfast, lunch, snacks and dinner. Leave **Also change days I've already booked** off to preserve existing bookings. Turning it on replaces the meal choices on eligible booked days.
4. Read the preview. Sundays, closed dates and days without a usable menu are skipped. On days with limited availability only the available choices are booked.
5. Check the count on the booking button and confirm once. Each date saves separately. Review the result and **My Orders** before retrying any failed days.

### Canteen administration

| Task | How to do it |
| --- | --- |
| Set the recurring menu | Open **Default Menu**, select the weekday, enter items under the relevant meals and save. Check an upcoming date without an override. |
| Change one date | Open **Menu**, choose the date, enter the day's meals and save. Reopen that date to verify the override. Check the employee calendar before announcing the change. |
| Set the cutoff | Open **Settings**, enter the previous day's hour (0–23) and minute (0–59), then save. For 8:30 PM use `20` and `30`. Tell employees before shortening a booking window. |
| Plan quantities | Open **Analytics** to check tomorrow's meal counts. Compare each meal separately. One employee can choose several meals. |
| Produce a daily report | Open **Reports**, choose the meal date, generate the report and review participant details. Choose **Export CSV** for a spreadsheet. Select a recent report to return to its date. |
| Review participation | In **Meal Participation**, select the meal date and review employee totals. Download Excel or PDF. Check the full export before sharing it, since the on-screen search can show fewer employees. |
| Publish an announcement | Open **Announcements**, enter a title and message, check the wording and send. Use the delete control to remove an entry from the list. Already delivered notifications may remain on devices. |

### Account management

- **Add an employee**. In **Employee Management**, open the add form. Enter their name, email, employee ID and department. Save and check the directory. If password setup email delivery fails, check whether the account exists before retrying. Use password reset for an existing account.
- **Import employees**. Open bulk upload, download the CSV template and replace its sample rows. Keep the headers for name, email, employee ID and department. Use unique emails and IDs. Upload the CSV, correct flagged rows and review the valid records before confirming. Compare results with the directory and retry only missing records.
- **Correct or remove a profile**. Search for the employee, verify their email and employee ID, then open details. Save edits and reopen the profile to check them. For deletion, verify the identity again before confirming. Treat deletion as permanent.
- **Manage administrators**. Open **Admin Management** to add or remove a canteen administrator. Verify the address before confirming. Removing an admin permanently deletes the login and profile while preserving historical meal records. Use **Meal Participation** for the same reporting workflow described above.

### Run locally

Use Node.js 22.12 or newer, npm and an isolated Firebase development project. Local servers still talk to the Firebase project you configure. Use test accounts and test data.

1. From the repository root, enter `madhwa-hackathon`. In Firebase, register a web app, enable Email/Password authentication and create a Firestore database. Review [Firestore rules](madhwa-hackathon/firestore.rules) for the development project. Configure a Web Push certificate for FCM.
2. Copy [frontend/.env.example](madhwa-hackathon/frontend/.env.example) to `frontend/.env`. Match the web app config fields to the `VITE_FIREBASE_*` entries and put the public Web Push key in `VITE_FIREBASE_VAPID_KEY`.
3. Copy [server/.env.example](madhwa-hackathon/server/.env.example) to `server/.env`. Set `FIREBASE_WEB_API_KEY` and supply `FIREBASE_SERVICE_ACCOUNT_KEY` as single-line JSON or base64 JSON. Alternatively use application default credentials and `FIREBASE_PROJECT_ID`. Keep credentials out of Git and browser variables.
4. For an empty project, create the first operator in Firebase Authentication. Copy the UID and create `users/{uid}` in Firestore with the string field `role` set to `super_admin`. After starting both services, sign in and provision an admin and employee through the dashboard. Use the admin account to configure weekday menus.
5. Run each block in a separate terminal starting at the repository root.

~~~sh
cd madhwa-hackathon/server
npm ci
npm run dev
~~~

~~~sh
cd madhwa-hackathon/frontend
npm ci
npm run dev
~~~

Open the URL printed by Vite. Visit [API health](http://localhost:5001/api/health) and [Firestore readiness](http://localhost:5001/api/v1/ready). The default development API is `http://localhost:5001`. For a different host set `VITE_ADMIN_API_URL` to the origin without `/api` and configure `CORS_ORIGINS` on the server. Restart after environment changes. Restart the API after source changes to recompile TypeScript. Stop each process with Ctrl+C.

### Test and troubleshoot

Run from `madhwa-hackathon/` after installing dependencies.

~~~sh
node --test frontend/tests/*.test.mjs
npm --prefix frontend run lint -- --max-warnings 0
npm --prefix frontend run build
npm --prefix server test
~~~

For the [Firestore transaction test](madhwa-hackathon/README.md#testing-booking-transactions), install Java 21 and the Firebase CLI. Run the following after the server suite builds the API.

~~~sh
firebase emulators:exec --only firestore --project demo-canteen-bookings "node --test server/tests/emulator/bookings.test.js"
~~~

In staging, set a menu, book and edit a day, preview a range across Sunday, confirm it, then cancel one day. Compare **My Orders**, admin counts and exports for the same dates. Verify that employee accounts cannot open admin tools. Test notifications with a dedicated test recipient.

| Symptom | Check |
| --- | --- |
| Login succeeds but the dashboard fails | Match Auth UID and Firestore profile ID, role and Firebase project. Check browser permissions errors against the deployed rules. |
| A day is unavailable | Check Sunday, cutoff and menu availability. For weekday defaults the lookup order is `menus/default`, `defaultMenu/config`, then `dailyStaples/config`. |
| API fails or returns HTML | Check the server terminal, API origin and proxy routing. See the [deployment checks](DEPLOYMENT.md#verify-a-release). |
| Notifications are missing | Check site permission, HTTPS or localhost, public VAPID key and messaging service worker registration in the browser. |
| A prior build still appears | Reload after closing other app tabs. Check the active service worker and cached assets in browser developer tools. |

## Backend migration

Development continues on `backend/overhaul`. Vercel remains the production host. The standalone API has been tested locally with Firebase. Deployment to a company staging server is pending.

| Phase | Progress |
| --- | --- |
| 1. Server foundation | Express and TypeScript startup, configuration validation, health and readiness checks, request logging, graceful shutdown and compatibility with the eight original POST routes |
| 2. Identity and access | Shared Firebase token verification, role checks, revoked and disabled account handling, and the `/api/v1/auth/me` and `/api/v1/auth/session` endpoints |
| 3. User management | Super admin directory, versioned account operations, transactional profile and audit writes, and recovery tests |
| 4. Menus and settings | Standalone API for daily and weekday menus and deadline settings. Calendar, editor and reports now use the same default document priority. |
| 5. Employee bookings | Standalone employee reads, creation, edits, cancellation, bulk preview and execution. Transactions recheck deadlines and availability. Version checks protect against stale edits. |
| 6. Reports and analytics | Express dashboard totals, employee participation, saved daily reports and paginated history. React continues to render PDF, CSV and Excel exports. |
| 7. Notifications and announcements | Device registration and removal, shared delivery limits, post-commit notifications and announcement APIs. Real-device FCM verification remains pending. |
| 8. React integration | Global and per-feature API switches. Both modes tested locally in Chrome with Firebase emulators. Staging verification pending. |
| 9. Ubuntu deployment | [Native systemd and Nginx templates](madhwa-hackathon/deploy/ubuntu/) and release checks prepared. [Staging installation](DEPLOYMENT.md#deploy-to-a-company-server), reboot and rollback tests pending. |

See the [reports API guide](madhwa-hackathon/README.md#standalone-reports-and-analytics-api) for the role matrix, emulator test and steps to reconcile the same meal date across all views. Verify with staging data before switching the React screens.

Use the [Phase 8 guide](madhwa-hackathon/PHASE8.md) to repeat the Chrome tests and resume at staging verification. For Express staging, set `VITE_USE_BACKEND_API=true` in the frontend build environment. Blank feature overrides inherit this setting. Restart Vite or rebuild and redeploy to apply changes. For Vercel or full rollback, use `false` and clear every override.

### Resuming development

1. Check `git status -sb` and `git log -3 --oneline`. Keep any unfinished work on the same branch.
2. Follow the [setup guide](madhwa-hackathon/README.md). Run `npm ci` on a fresh checkout and `npm test` in `madhwa-hackathon/server`. Tests use simulated Firebase services.
3. Use an isolated staging project for account mutations. Verify the Firebase project, server credentials and password setup email key before switching traffic.

The [booking API guide](madhwa-hackathon/README.md#standalone-employee-booking-api) covers the new contracts and isolated transaction test. Live checks used read-only directory, menu and settings requests. Verify booking and account writes on staging before switching callers. The updated browser calendar still needs a staging smoke test. Node may print a `punycode` deprecation warning from a transitive Firebase dependency.

The default and rollback modes require direct Firestore access. Keep existing rules in place through staging verification. LDAP and database replacement remain deferred.

## Repository layout

All application paths below are relative to `madhwa-hackathon/`.

- `frontend/` contains the React/Vite PWA and the FCM service worker.
- `api/` contains Vercel endpoints for identity, user management and notifications.
- `server/src/` contains the standalone Express application, middleware and TypeScript startup code.
- `server/core/` contains Firebase Admin SDK logic shared by Express and Vercel.
- `server/tests/` contains API contract and authorization tests.
- `firebase.json` selects `firestore.rules` and the callable functions in `functions/`.

On-premises hosting and LDAP sign-in are future requirements.
