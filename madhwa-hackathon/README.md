# Web application setup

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

## Deployment

Configure server and frontend environment variables in Vercel before building. The Vercel handlers under `api/` depend on the packages in this directory's `package.json`. Both the handlers and Express use `server/core/userManager.js`.

Changes to `firestore.rules` require a separate Firebase deployment. Verify the selected Firebase project before deploying. The emulator script `integration-test.js` references the cancellation callable in `functions/`. Web booking and cancellation write to Firestore directly.
