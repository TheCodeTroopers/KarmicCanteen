# Deploy Karmic Canteen

Use this guide with the [application guide](README.md) and [API reference](madhwa-hackathon/README.md). Commands start in `madhwa-hackathon/` unless another path is shown.

| Target | What runs there |
| --- | --- |
| [Vercel](#deploy-to-vercel) (current hosting) | React build and Node functions from `api/`. These include the original POST handlers, session checks and versioned user management. |
| [Company server](#deploy-to-a-company-server) (staging procedure) | React static files and the long-running Express API. Express also exposes versioned menus, settings, bookings, reports and analytics. |

Both paths require Firebase Auth, Firestore and FCM. The default and rollback builds use direct Firestore access. Keep the required rules and external connectivity in place. LDAP is deferred. The server example assumes Linux, systemd and Nginx. Validate it on staging before routing production traffic. The Vercel settings below are derived from the repository. Compare them with the existing project dashboard before changing it.

## Prepare a release

1. Record the commit (`git rev-parse HEAD`), active release, environment configuration references and current Firebase project ID. Keep the previous artifacts available for rollback. Start with staging credentials and a dedicated test mailbox.
2. Use Node.js 22.12 or newer with npm. Install from the lockfiles and run the [checks](README.md#test-and-troubleshoot). From the application directory run the following for a clean build.

~~~sh
npm --prefix frontend ci
npm --prefix server ci
node --test frontend/tests/*.test.mjs
npm --prefix frontend run lint -- --max-warnings 0
npm --prefix server test
npm --prefix frontend run build
~~~

The server test command builds `server/dist/`. The web build produces `frontend/dist/`. Supply the target's public environment **before** building. Rebuild when changing those values.

### Configure Firebase and secrets

- In the target Firebase project, enable Email/Password sign-in, authorize the web hostname for Auth, check password reset emails and configure a Web Push key pair. Confirm that Firestore contains the expected users and menus. For a new project follow [first account setup](README.md#run-locally).
- **Web build**. Supply every applicable variable from [frontend/.env.example](madhwa-hackathon/frontend/.env.example) using the registered Firebase web app and public VAPID key. Leave `VITE_ADMIN_API_URL` unset for same-origin `/api` requests. Every `VITE_` variable is public.
- **Choose the data path before building**. On Vercel alone, leave `VITE_USE_BACKEND_API=false` and all feature overrides blank. On Express staging, verify the server and browser use the same isolated Firebase project. Test one [feature switch](madhwa-hackathon/PHASE8.md) at a time, then build with `VITE_USE_BACKEND_API=true` and blank overrides. Rebuild after each configuration change. To roll back, restore the previous build or rebuild with the global switch off and every override cleared. Keep the original Firestore permissions and legacy handlers available during rollout.
- **API runtime**. Supply `FIREBASE_SERVICE_ACCOUNT_KEY` as single-line JSON or base64 JSON and `FIREBASE_WEB_API_KEY` for password setup emails. Use the host's secret store. Base64 is reversible. Never put service account data in frontend files, artifacts or logs. Express also supports application default credentials with `FIREBASE_PROJECT_ID`. Check that browser and server target the same project.
- **Rules and functions**. A web release does not publish [Firestore rules](madhwa-hackathon/firestore.rules) or Firebase functions. Compare the target rules with the reviewed version and test role access first. Only for an approved rules change, run `firebase deploy --only firestore:rules --project YOUR_PROJECT_ID` from the directory containing `firebase.json`. Save the previous rules first. Manage functions separately.

## Deploy to Vercel

1. Open the existing project and check its connected repository, production branch and deployment environments. Use a preview deployment with staging Firebase credentials first.
2. For a fresh project use the following settings so both `api/` and `frontend/` are inside the project root.

| Setting | Value |
| --- | --- |
| Root directory | `madhwa-hackathon` |
| Framework preset | Other |
| Install command | `npm ci && npm --prefix frontend ci` |
| Build command | `npm --prefix frontend run build` |
| Output directory | `frontend/dist` |

3. Configure build and runtime variables for Preview and Production separately. The parent package installs dependencies for the functions. Keep [vercel.json](madhwa-hackathon/vercel.json) at the project root and include `server/core/` in the checkout.
4. Deploy the chosen commit to Preview. Inspect build logs, confirm the API functions are listed and run the [release checks](#verify-a-release). Check that the SPA rewrite has not intercepted API requests.
5. Release the verified commit through the configured production workflow with production build variables. Avoid promoting an artifact built with staging Firebase values. Repeat the read-only checks on the public domain.

## Deploy to a company server

### Install the release

1. Provision a staging hostname, trusted TLS certificate, Node.js, Nginx and an unprivileged service user named `canteen`. Allow outbound Firebase access from the server and browsers. Keep port 5001 on loopback.
2. Create a new directory such as `/srv/canteen/releases/RELEASE_ID`. Copy the **contents** of `frontend/dist/` to its `web/` subdirectory. Copy `server/package.json`, `server/package-lock.json` and the entire `server/dist/` directory into its `server/` subdirectory. Run `npm ci --omit=dev` there. Grant the service read access to the API and Nginx read access to the web files.
3. Point the `/srv/canteen/current` symbolic link to the new release directory. Record its previous target for rollback. Keep environment files outside the web root.
4. Create a root-owned `/etc/canteen/api.env` with mode `0600`. Include the runtime credentials described above and the following settings.

~~~ini
NODE_ENV=production
HOST=127.0.0.1
PORT=5001
~~~

For a separate API origin, set `CORS_ORIGINS` to the exact allowed web origins, comma-separated without trailing slashes. Build the frontend with `VITE_ADMIN_API_URL` set to the HTTPS API origin without `/api`.

### Start the API

Save this example as `/etc/systemd/system/canteen.service`. Confirm the absolute Node path with `command -v node`.

~~~ini
[Unit]
Description=Karmic Canteen API
After=network-online.target
Wants=network-online.target

[Service]
User=canteen
WorkingDirectory=/srv/canteen/current/server
EnvironmentFile=/etc/canteen/api.env
ExecStart=/usr/bin/node dist/src/server.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
~~~

~~~sh
sudo systemctl daemon-reload
sudo systemctl enable --now canteen
curl -fsS http://127.0.0.1:5001/api/health
curl -fsS http://127.0.0.1:5001/api/v1/ready
~~~

For later releases, switch the link and run `sudo systemctl restart canteen`. Check both probes again.

### Serve HTTPS

Add these directives inside the existing HTTPS `server` block for the canteen hostname. Configure HTTP to redirect to HTTPS. Preserve the `/api/` prefix on the upstream request.

~~~nginx
root /srv/canteen/current/web;
index index.html;

location /api/ {
    proxy_pass http://127.0.0.1:5001;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
}

location /assets/ {
    try_files $uri =404;
}

location / {
    try_files $uri $uri/ /index.html;
    add_header Cache-Control "no-cache";
}
~~~

Run `sudo nginx -t` and then `sudo systemctl reload nginx`. Confirm the certificate and hostname from a client device.

## Verify a release

1. Open `/login` directly, refresh it and confirm the app loads. Check that JavaScript assets and `/firebase-messaging-sw.js` return JavaScript. Verify the Firebase project in the browser before entering test data.
2. On either host run `curl -i https://canteen.example.com/api/v1/auth/me` against the actual domain without credentials. Expect HTTP 401 and JSON. HTML usually points to the SPA rewrite or a missing function. On a protected preview, authenticate to the hosting layer first.
3. On Express, `/api/health` should return 200. `/api/v1/ready` reads `settings/deadline` and may cache success for 15 seconds. For 503 check the runtime credentials, project ID, outbound connectivity and Firestore access. For 502 check the proxy port and `journalctl -u canteen -n 100`.
4. In staging, run the [role and booking checks](README.md#test-and-troubleshoot), verify account setup email delivery and [test notifications on dedicated devices](madhwa-hackathon/README.md#verify-notifications). Both API hosts need access to the same target project's server-only `notificationLimits` collection and FCM. On production use read-only checks unless a test write has been approved.
5. Monitor function logs or the service journal and Nginx error logs for failed requests. Record the active commit, host, test results and time.

## Roll back

- **Vercel**. Restore the previous known-good production deployment and confirm its Firebase project and domain.
- **Company server**. Repoint `/srv/canteen/current` to the previous release, restore any changed runtime configuration, restart `canteen` and rerun both probes. Validate and reload Nginx if its configuration changed.
- **Both**. Reopen the app in a fresh browser session, check login and API responses, and verify that existing bookings are visible. Application rollback leaves Firebase data, Auth accounts, rules and sent messages unchanged. Review any data repair separately before applying it.
