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

## Repository layout

All application paths below are relative to `madhwa-hackathon/`.

- `frontend/` contains the React/Vite PWA and the FCM service worker.
- `api/` contains Vercel endpoints for user management and notifications.
- `server/` contains the local Express API and shared Firebase Admin SDK logic.
- `firebase.json` selects `firestore.rules` and the callable functions in `functions/`.

On-premises hosting and LDAP sign-in are future requirements.
