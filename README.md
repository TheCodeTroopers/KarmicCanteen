# Karmic Canteen

Karmic Canteen manages employee meal bookings and canteen operations. The React application uses Firebase Authentication, Firestore and Firebase Cloud Messaging. Vercel serves the web build and Node.js API handlers.

## Web routes

| Route | Access and features |
| --- | --- |
| `/login` | Email and password sign-in |
| `/employee` | Monthly calendar, single-day and bulk bookings, order history, cancellations and notifications |
| `/admin` | Analytics, menus, weekday defaults, reports, meal participation, announcements and settings |
| `/super-admin` | Employee and administrator accounts, including bulk employee imports |

The web app reads the role from `users/{uid}`. Each booking in `mealSelections/{date}/users/{uid}` records breakfast, lunch, snacks and dinner. Sundays are closed. The booking cutoff is the previous day at the configured time in India, defaulting to 9 PM.

See the [setup guide](madhwa-hackathon/README.md) for local development and deployment.

## Backend migration

Development continues on `backend/overhaul`. Vercel remains the production host. The standalone API has been tested locally with Firebase. Deployment to a company staging server is pending.

| Phase | Progress |
| --- | --- |
| 1. Server foundation | Express and TypeScript startup, configuration validation, health and readiness checks, request logging, graceful shutdown and compatibility with the eight original POST routes |
| 2. Identity and access | Shared Firebase token verification, role checks, revoked and disabled account handling, and the `/api/v1/auth/me` and `/api/v1/auth/session` endpoints |
| 3. User management | Super admin directory, versioned account operations, transactional profile and audit writes, and recovery tests |
| 4. Menus and settings | Standalone API for daily and weekday menus and deadline settings. Calendar, editor and reports now use the same default document priority. |
| 5. Employee bookings | Standalone employee reads, creation, edits, cancellation, bulk preview and execution. Transactions recheck deadlines and availability. Version checks protect against stale edits. |

**Next milestone** — Phase 6 covers reports and analytics. Reuse [booking selection normalization](madhwa-hackathon/server/src/modules/bookings/policy.ts) for cancelled bookings and legacy arrays. Compare dashboard counts, employee participation and daily reports with the same React data. Keep PDF, CSV and Excel rendering in React.

### Resuming development

1. Check `git status -sb` and `git log -3 --oneline`. Keep any unfinished work on the same branch.
2. Follow the [setup guide](madhwa-hackathon/README.md). Run `npm ci` on a fresh checkout and `npm test` in `madhwa-hackathon/server`. Tests use simulated Firebase services.
3. Use an isolated staging project for account mutations. Verify the Firebase project, server credentials and password setup email key before switching traffic.

The [booking API guide](madhwa-hackathon/README.md#standalone-employee-booking-api) covers the new contracts and isolated transaction test. Live checks used read-only directory, menu and settings requests. Verify booking and account writes on staging before switching callers. The updated browser calendar still needs a staging smoke test. Node may print a `punycode` deprecation warning from a transitive Firebase dependency.

Firestore still serves the browser directly for bookings, menus and reports. Keep the existing access rules in place until the corresponding API and browser migrations are verified. LDAP and database replacement remain deferred.

## Repository layout

All application paths below are relative to `madhwa-hackathon/`.

- `frontend/` contains the React/Vite PWA and the FCM service worker.
- `api/` contains Vercel endpoints for identity, user management and notifications.
- `server/src/` contains the standalone Express application, middleware and TypeScript startup code.
- `server/core/` contains Firebase Admin SDK logic shared by Express and Vercel.
- `server/tests/` contains API contract and authorization tests.
- `firebase.json` selects `firestore.rules` and the callable functions in `functions/`.

On-premises hosting and LDAP sign-in are future requirements.
