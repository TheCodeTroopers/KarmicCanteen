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

### Ubuntu Server prerequisites

Use the [native Ubuntu templates](madhwa-hackathon/deploy/ubuntu/) with systemd and Nginx. Windows development and Vercel require no additional tools. The following commands assume a dedicated staging hostname, a trusted TLS certificate, a deployment account with sudo, and a system-wide Node installation at `/usr/bin/node`. Confirm the Node version matches the build host. Allow inbound HTTP and HTTPS, keep port 5001 on loopback, and permit outbound Firebase connections. This configuration assumes Nginx is the public edge.

Build in a clean staging checkout as an unprivileged user using [Prepare a release](#prepare-a-release). Supply the staging Firebase web settings and set `VITE_USE_BACKEND_API=true` for the full API build. Keep the API origin and all individual overrides blank. Use the same project for the API credentials. Leave the Windows development environment unchanged.

```sh
node --test deploy/ubuntu/verify.test.mjs
/usr/bin/node --version
sudo apt-get update
sudo apt-get install nginx curl
getent passwd canteen || sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin canteen
sudo install -d -m 0755 /srv/canteen/releases
sudo install -d -m 0700 /etc/canteen
sudo test -e /etc/canteen/api.env || sudo install -m 0600 deploy/ubuntu/api.env.example /etc/canteen/api.env
sudoedit /etc/canteen/api.env
```

Fill both key fields privately. Keep the file root-owned, mode 0600. The service manager supplies the environment to the unprivileged process. Install the service once and repeat when the template changes.

```sh
sudo install -m 0644 deploy/ubuntu/canteen.service /etc/systemd/system/canteen.service
sudo systemctl daemon-reload
```

### Install the release

Run this block from `madhwa-hackathon/` on Ubuntu. Use a fresh release directory for each build. Only the static site, compiled server and production dependencies enter the release. Retain the previous directory.

```sh
(
  set -eu
  id="$(git rev-parse --short HEAD)-$(date -u +%Y%m%dT%H%M%SZ)"
  release="/srv/canteen/releases/$id"
  sudo mkdir -m 0755 "$release"
  sudo install -d -m 0755 "$release/web"
  sudo install -d -o "$(id -un)" -g "$(id -gn)" -m 0755 "$release/server"
  sudo cp -R frontend/dist/. "$release/web/"
  sudo chmod -R a+rX "$release/web"
  cp server/package.json server/package-lock.json "$release/server/"
  cp -R server/dist "$release/server/"
  npm --prefix "$release/server" ci --omit=dev
  sudo chown -R root:canteen "$release/server"
  sudo chmod -R u=rwX,g=rX,o= "$release/server"
  echo "Prepared $release"
)
```

### Start the API

Set `release` to the printed path. Record the previous link target and configuration versions in the deployment log. The same block selects a previous release during rollback. Schedule a maintenance window for the brief API restart.

```sh
release=/srv/canteen/releases/RELEASE_ID
(
  set -eu
  sudo -u canteen test -r "$release/server/dist/src/server.js"
  sudo -u www-data test -r "$release/web/index.html"
  sudo systemd-analyze verify /etc/systemd/system/canteen.service
  readlink /srv/canteen/current || true
  sudo ln -sT "$release" /srv/canteen/current.next
  sudo mv -Tf /srv/canteen/current.next /srv/canteen/current
  sudo systemctl enable canteen
  sudo systemctl restart canteen
  curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:5001/api/health
  curl -fsS --retry 3 http://127.0.0.1:5001/api/v1/ready
)
```

If either check fails, inspect `sudo journalctl -u canteen -n 100` and restore the previous release before resuming traffic.

### Serve HTTPS

On first installation copy the site template, replace every `canteen.example.com` and adjust the certificate paths to the host. Preserve the API prefix, worker paths and cache directives. Use a dedicated hostname. Review any existing site with the same name before enabling it.

```sh
sudo install -m 0644 deploy/ubuntu/canteen.conf /etc/nginx/sites-available/canteen
sudoedit /etc/nginx/sites-available/canteen
sudo ln -s /etc/nginx/sites-available/canteen /etc/nginx/sites-enabled/canteen
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl enable nginx
node deploy/ubuntu/verify.mjs https://canteen.example.com
```

Replace the example URL in the last command. Run that read-only check from a client with a trusted certificate chain after each release, staging reboot and rollback. It checks readiness, unauthenticated and unknown API requests, the React login route, script caching and both service workers. Inspect the HTTP redirect and forwarded headers on staging. The API uses polling.

### Operations and acceptance

- Monitor the HTTPS probes, Nginx error log, API journal, disk space and certificate expiry. Assign the server administrator responsibility for alerts, certificate renewal and encrypted backups of the site, unit, runtime configuration and release artifacts.
- Assign a Firebase administrator to own Firestore and Auth backups and test recovery into an isolated project. Reverting binaries leaves Firebase data unchanged.
- On staging verify automatic startup after a planned reboot. Rehearse a previous release and restore the candidate. Record the commit, configuration versions and probe results. Complete [Phase 8K](madhwa-hackathon/PHASE8.md#finish-8k-on-staging) before production cutover.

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
