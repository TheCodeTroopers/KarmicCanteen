# Web application setup

See the [user and developer guide](../README.md#how-to-use-karmic-canteen) for daily workflows and the [deployment guide](../DEPLOYMENT.md) for Vercel, standalone hosting, verification and rollback.

Use Node.js 22.12 or newer. Run the commands below from the directory containing this file.

## Configuration

1. Copy `frontend/.env.example` to `frontend/.env`. Fill in the Firebase web configuration and public FCM VAPID key.
2. Set `FIREBASE_SERVICE_ACCOUNT_KEY` (JSON or base64-encoded JSON) and `FIREBASE_WEB_API_KEY` in `server/.env`. Keep Admin SDK credentials on the server.
3. Enable email/password sign-in in Firebase Authentication. For the first super admin, create an Auth account and a matching Firestore document at `users/{uid}` with `role` set to `super_admin`. Use the dashboard to provision employees and admins.

## Local development

Start the Express API in one terminal.

~~~sh
cd server
npm ci
npm run dev
~~~

Start Vite in another terminal.

~~~sh
cd frontend
npm ci
npm run dev
~~~

The frontend defaults to http://localhost:5001 for the local API and same-origin `/api` endpoints in production. Set `VITE_ADMIN_API_URL` to override the base URL. Run `npm run lint` and `npm run build` in `frontend/` to check the web app.

## Standalone API deployment

The Express API and Vercel handlers share the user management and notification logic. To build and test the standalone API, run these commands from this directory.

~~~sh
cd server
npm ci
npm test
npm run build
~~~

The build compiles TypeScript and copies the shared JavaScript core into `dist/`. For a separate runtime host, ship `server/dist/`, `server/package.json` and `server/package-lock.json` together. Install runtime dependencies with `npm ci --omit=dev` and start with `npm start`. For development, `npm run dev` builds before starting.

Set the following variables in the service environment. See [server/.env.example](server/.env.example) for local configuration.

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Set to `production` on the deployment host to enforce production configuration. |
| `HOST`, `PORT` | Default to `127.0.0.1` and `5001`. Keep the process behind a reverse proxy. |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Service account JSON or base64. Alternatively configure application default credentials with `FIREBASE_PROJECT_ID`. |
| `FIREBASE_WEB_API_KEY` | Required for password setup email delivery. `VITE_FIREBASE_API_KEY` is also accepted. Development can read this public key from the adjacent frontend environment file. |
| `CORS_ORIGINS` | Optional comma-separated list of exact browser origins without trailing slashes. Production defaults to same-origin access. |

Serve `frontend/dist/` on HTTPS and forward `/api/` to Express without stripping the path. Route other page requests to the SPA. Leave `VITE_ADMIN_API_URL` unset for same-origin use. Firebase handles sign-in and messaging in both modes. Follow the [Phase 8 guide](PHASE8.md) to switch individual workflows from direct Firestore access and Vercel handlers to Express.

- `GET /api/health` and `GET /api/v1/health` check the running process.
- `GET /api/v1/ready` checks Firestore access by reading `settings/deadline`. The document may be absent. Successful probes are cached for 15 seconds. A failed probe or a three-second timeout returns HTTP 503.
- The eight existing POST paths are unchanged. Logs include a request ID, route, status and duration. Test notification limits are shared across instances through Firestore.
- Send SIGTERM or SIGINT to stop accepting requests and release Firebase resources. Allow at least 15 seconds for shutdown.

The test suite uses simulated services and compares the Express endpoints with the Vercel handlers. Before switching traffic, verify credentials and all three roles on a staging host. Keep the previous deployment available for rollback.

## Authentication and permissions

Firebase Authentication handles sign-in. Send the current Firebase ID token as `Authorization: Bearer <token>` to protected API endpoints. Express and the Vercel handlers use the same Firebase verification and role policy. Verification checks account disablement and token revocation, then reads the current `users/{uid}` document. The service account needs Firebase Auth user lookup and Firestore profile read access.

| Endpoint or operation | Allowed roles |
| --- | --- |
| `GET /api/v1/auth/me` returns the caller's UID, email, name and role | Employee, admin, super admin |
| `GET /api/v1/auth/session` returns `{"success":true,"data":{"valid":true}}` | Employee, admin, super admin |
| Account creation, bulk import, updates and deletion | Super admin |
| Admin notification tests and events | Admin, super admin |
| Employee notification tests and events | Employee |

The legacy `student` role maps to `employee`. Missing or unrecognized roles return HTTP 403. A missing, malformed, expired or revoked token or a disabled account returns HTTP 401. The identity endpoints do not create a separate server session. Enable `VITE_USE_BACKEND_SESSION` for React to resolve the signed-in profile through Express.

## User management API

The versioned routes require a super admin token. They return `{ success: true, data }` on success. With `VITE_USE_BACKEND_USERS=true`, the dashboard uses these routes for paged directory reads and account changes. The default uses Firestore subscriptions and the original POST routes.

| Method and path | Contract |
| --- | --- |
| `GET /api/v1/users` | Returns `users` and `nextCursor` in document ID order. Optional filters are `role`, `limit` (1–100, default 25), and `after` (the previous cursor). Keep the role filter unchanged across pages. |
| `GET /api/v1/users/:uid` | Returns the requested profile with only directory fields. |
| `POST /api/v1/users` | Accepts email, password, role, name, employeeId and department. Role defaults to employee. Employee ID is required for employees. Only employees and admins can be created. |
| `PATCH /api/v1/users/:uid` | Accepts name, email, employeeId or department. Role changes are forbidden. |
| `DELETE /api/v1/users/:uid` | Removes Auth access and the profile. Historical meal records remain intact. |
| `POST /api/v1/users/bulk` | Accepts an `employees` array of named employees with email and employee ID. Check each row's `success` and `emailSent` flags independently. |

The server writes actor UID, target UID, action and timestamp to `accountAudit` in the same transaction as each profile change. Firebase Auth is a separate service. If a profile write fails, the server attempts to remove the new Auth account or restore the original Auth fields. Inspect any `account-recovery-required` log before retrying. If deletion failed after Auth removal, retry the same UID to finish deleting the profile. A failed setup email leaves the account in place. Use password reset to resend access.

Read-only checks against Firebase verified pagination, individual profiles and denial for employee and admin callers. Mutations, retries and rollback paths have been tested with simulated services. Verify those paths on isolated staging accounts before cutover.

## Standalone menu and settings API

These endpoints are available on Express. Use `VITE_USE_BACKEND_MENUS=true` for calendar, menu and settings requests through Express. Existing Vercel handlers are unchanged for these features. All supported roles can read. Only the admin role can change menus or settings, consistent with Firestore rules.

| Method and path | Contract |
| --- | --- |
| `GET /api/v1/menus?from=2027-01-01&to=2027-01-07` | Inclusive range of 1 to 92 days, ordered by date |
| `GET /api/v1/menus/dated` | Returns up to 100 dated overrides in ascending order. Pass `?after=<nextCursor>` for the next page. Excludes recurring defaults. |
| `GET /api/v1/menus/:date` | ISO date, source and resolved menu. Source is holiday, dated, weekday, legacy or missing. |
| `PUT /api/v1/menus/:date` | Replace a daily menu. At least one item is required. Sunday publication is rejected. |
| `DELETE /api/v1/menus/:date` | Remove a dated override and restore default resolution |
| `GET /api/v1/default-menus`, `PUT /api/v1/default-menus` | Read or replace weekday templates and legacy top-level meal lists |
| `GET /api/v1/settings`, `PATCH /api/v1/settings` | Read or change integer `deadlineHour` (0–23) and `deadlineMinute` (0–59). Missing settings default to 21:00 India time. |

Menu fields are `breakfast`, `lunch`, `snacks` and `dinner`. Each list accepts names or objects containing `name` and an optional boolean `available`. Defaults may include a `weekdays` object keyed by lowercase weekday names from Monday through Saturday. PUT replaces the document, so include all fields to retain.

Sunday is closed. A dated menu overrides recurring defaults on other days. The first existing document wins in this order — `menus/default`, `defaultMenu/config`, then `dailyStaples/config`. An explicitly configured weekday takes precedence over the top-level lists even when empty. The standalone server updates all three default documents in one batch.

## Standalone employee booking API

All paths below use the prefix `/api/v1/bookings`. Only employees can access them. Send a Firebase bearer token. The backend derives the owner from that token and uses `mealSelections/{date}/users/{uid}`. These endpoints run on Express. Enable `VITE_USE_BACKEND_BOOKINGS` for single and bulk bookings, edits, cancellation and order history.

| Method and path | Behavior |
| --- | --- |
| `GET /me` | Return bookings in date order, including cancellations. Default window runs from 14 days ago through 92 days ahead in India. Supply both `from` and `to` for a custom range of up to 92 inclusive days. |
| `GET /me/:date` | Return one booking with its opaque `version`. A missing booking returns 404. |
| `POST /` | Create a booking or rebook a cancelled day. Supply `date` and `meals`. Duplicate active bookings return 409. |
| `PATCH /:date` | Send `version` and the changed `meals`. Unspecified choices stay unchanged. Use cancellation to clear all meals. |
| `POST /:date/cancel` | Send `version`. Cancellation clears all four choices and records the former choices in `cancelledMeals`. A repeat cancellation leaves the record unchanged. |
| `POST /bulk/preview` | Check a range without writing. Returns ordered `results` and a map of `versions`. |
| `POST /bulk` | Save eligible dates independently. Send the same inputs plus the preview's `versions` map, even when empty, to detect intervening changes. |

Dates use `YYYY-MM-DD`. The four optional boolean meal keys are `breakfast`, `lunch`, `snacks` and `dinner`. New bookings require at least one selected meal. For example, a single booking request can use `{"date":"2027-01-04","meals":{"lunch":true}}`. Existing nonempty item arrays are read as selected. Writes use booleans.

For bulk preview, send a JSON body such as the following.

~~~json
{
  "from": "2027-01-04",
  "to": "2027-01-09",
  "meals": { "breakfast": true, "lunch": true },
  "replaceExisting": false
}
~~~

The inclusive limit is 92 days. Bulk requests skip active bookings by default. Replacing an active booking requires `replaceExisting: true` and its current version. Replacements apply the complete requested selection. Bulk results report unavailable choices in `missing` and book the available subset. Single-day writes reject unavailable selections.

Check each date's `outcome` even after HTTP 200. Preview uses `ready`. Execution can return `created`, `updated`, `unchanged` or `failed`. Both can report `sunday`, `closed`, `alreadyBooked` or `noMenu`. Refresh and review a new preview for `conflict` dates. Re-read a single booking after a change for its new version. A stale single-day mutation returns 409.

Each write transaction reads current settings and the employee booking. Creation and edits also read the applicable menu. The previous-day deadline is exclusive in India, including on retries. Sundays are closed. Cancellation remains possible before cutoff if a menu has been removed. API cancellations also write an immutable history entry to the booking's `cancellations` subcollection so a later rebooking can replace the current document.

### Testing booking transactions

Run `npm test` in `server/` for the normal suite. To exercise the Firebase Admin SDK against an isolated local Firestore instance, run the following from `madhwa-hackathon/` with Java 21 and the Firebase CLI available. The test uses a demo project and rejects non-loopback emulator addresses. It bypasses browser Firestore rules just like the standalone server.

~~~sh
npm --prefix server run build
firebase emulators:exec --only firestore --project demo-canteen-bookings "node --test server/tests/emulator/bookings.test.js"
~~~

## Standalone reports and analytics API

These Express routes require a Firebase bearer token. Prefix each path with `/api/v1`. Use `YYYY-MM-DD` for a meal date. Success responses use `{ success: true, data: ... }`. The corresponding switch suffixes are `ANALYTICS`, `PARTICIPATION` and `REPORTS`. PDF, Excel and CSV rendering stays in React.

| Request | Access | Result |
| --- | --- | --- |
| `GET /analytics/dashboard?date=2027-05-04` | Admin | Live totals. Omit `date` for tomorrow in India. The existing dashboard field `todayParticipants` refers to the requested meal date. |
| `GET /participation/:date` | Admin, super admin | Sorted employee directory, submission status, boolean choices and counts per meal. |
| `GET /reports?limit=30` | Admin | Saved summaries in ascending meal-date order, without participant details. Use `after=<nextAfter>` for another page. The limit accepts 1–100. |
| `GET /reports/:date` | Admin | Saved totals, participants and item counts. Returns 404 if the report has never been generated. |
| `POST /reports/:date/generate` | Admin | Send an empty body. Recomputes and replaces `reports/{date}` transactionally from Firestore. No caller-supplied counts are accepted. |

### Reconcile a meal date

1. Choose one staging date. Read the dashboard and participation for that date. Count a person once for participation and once per selected meal for kitchen quantities. A nonempty legacy item list counts as one meal. Cancelled and cleared submissions count as submitted with no meals.
2. Compare each dashboard meal total with `mealCounts[meal].opted + mealCounts[meal].outsideDirectory`. Historical bookings can outlive a directory entry. The directory contains employees and legacy students. `notOpted` includes employees without a submission. The dashboard percentage follows React's calculation using all participants divided by the current directory size.
3. Generate the report and compare each meal total with the dashboard and CSV using unchanged bookings. Opening a saved report keeps its participant snapshot until regeneration. As in React, item counts for boolean choices use the currently resolved menu, excluding unavailable items. Historical arrays retain named items. The `hasData` flag indicates whether any booking documents existed, even on an all-cancelled day.
4. After changing a booking, refresh the live views and regenerate the saved report to compare again. Check the directory totals in Excel and PDF independently if there are orders outside the directory.

The server suite compares report calculations with the frontend meal helpers. Run it from a checkout containing both projects. To test Firestore queries, snapshot writes and pagination with Java 21 and the Firebase CLI, run these commands here.

~~~sh
npm --prefix server run build
firebase emulators:exec --only firestore --project demo-canteen-reports "node --test server/tests/emulator/reports.test.js"
~~~

## Standalone notifications and announcements API

Use `Authorization: Bearer <Firebase ID token>`. Prefix these Express routes with `/api/v1`. The existing Vercel event endpoints use the same delivery module. Use `VITE_USE_BACKEND_DEVICES` for device registration, logout and test pushes. Use `VITE_USE_BACKEND_ANNOUNCEMENTS` for notices.

| Request | Who | How to use it |
| --- | --- | --- |
| `POST /notifications/devices` | Signed-in users | Send `{"deviceId":"browser-1","token":"<FCM token>"}` after granting permission and on token refresh. Use a stable ID per browser. |
| `DELETE /notifications/devices/:id` | Signed-in users | Remove the current device before signing out. Other devices and accounts keep their registrations. |
| `POST /notifications/test` | Signed-in users | Send `{}` or optional `title` and `body`. Targets only the caller. |
| `GET /announcements` | Signed-in users | Returns the latest 50 entries in descending timestamp order. |
| `POST /announcements` | Admin | Send `title` (1–100 characters) and `message` (1–500). Saves a notice and attempts a push to employees, including legacy students. Identical retries within a minute return the original ID. |
| `DELETE /announcements/:id` | Admin | Removes the saved notice. Already delivered alerts remain on devices. |

### Delivery behavior

- Devices use `users/{uid}/fcmTokens/{deviceId}`. Only the authenticated user's path is used. Device IDs accept 1–128 letters, digits, underscores or hyphens, excluding reserved Firestore names.
- Express creates, edits and cancellations notify the employee and kitchen administrators after commit. Bulk saves produce one summary of changed dates. Previews, skipped days and unchanged bookings send nothing. Dated menu publications notify employees and other administrators. Menu deletions and deadline changes notify administrators.
- React requests legacy events only after direct writes. Versioned writes trigger delivery on the server. The server checks the stored booking or menu and uses its revision for duplicate prevention. Default menu updates do not broadcast.
- `notificationLimits` stores a bounded rolling window per caller and action, shared across instances. Keep this collection server-only. Per minute, allow one test, one deadline reminder, 30 single booking events, five bulk summaries, 15 admin events and five announcements. Direct requests over the limit return HTTP 429. Suppressed delivery leaves committed business data intact.
- Web pushes use data messages. The foreground listener or messaging worker displays the alert. Delivery retries only explicit transient failures twice. Invalid tokens are removed after confirming the stored token still matches. An uncertain transport failure is not replayed. Delivery is best effort. A crash between commit and delivery can lose an alert.

### Verify notifications

Run these commands from `madhwa-hackathon/` with Java 21 and the Firebase CLI. The emulator test starts two Express instances and uses a fake messaging provider.

~~~sh
npm --prefix server run build
firebase emulators:exec --only firestore --project demo-canteen-notifications "node --test server/tests/emulator/notifications.test.js"
~~~

On a dedicated staging project, sign in on two test devices. Allow notifications and check the worker at `/firebase-messaging-sw.js`. Trigger a self-test with one tab visible and the other in the background. Repeat after the rate window with the tabs reversed. Check for one notification per registered device. Sign out of one device, repeat the test and confirm only the remaining device receives it. Use test-only accounts for broadcasts. Confirm booking changes, cancellations and notices appear once for each intended audience.

## Vercel deployment

Configure server and frontend environment variables in Vercel before building. The Vercel handlers under `api/` depend on the packages in this directory's `package.json`. Both the handlers and Express use `server/core/userManager.js`.

The shared core no longer supplies a hardcoded Firebase project or web key. Confirm the Vercel server environment has the correct credentials and `FIREBASE_WEB_API_KEY` or `VITE_FIREBASE_API_KEY` before deploying. Never put service account credentials in a browser variable.

Changes to `firestore.rules` require a separate Firebase deployment. Verify the selected Firebase project before deploying. The emulator script `integration-test.js` references the cancellation callable in `functions/`. The Phase 8 booking switch selects direct Firestore or Express for web booking and cancellation.
