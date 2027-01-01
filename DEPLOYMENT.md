# Deploy Karmic Canteen

Deployment means publishing a version of the app for people to use. If you only want to run it on your computer, follow the [local setup guide](README.md#run-locally).

| Where will the app run? | Which steps should I follow? |
| --- | --- |
| Vercel, the current live site | [Prepare a release](#prepare-a-release), then [deploy to Vercel](#deploy-to-vercel) |
| A company Ubuntu server | [Prepare a release](#prepare-a-release), then [set up Ubuntu](#deploy-to-a-company-server) |
| An Ubuntu server already set up using this guide | [Prepare a release](#prepare-a-release), then [install the update](#install-the-release) |
| Something went wrong | [Go back to the previous version](#roll-back) |

**The Ubuntu setup still needs a test run on a real server.** Use a separate test site, also called staging, before moving the live site. Both hosting options need internet access to Firebase for sign-in, data and notifications.

## Prepare a release

Start in the `madhwa-hackathon/` folder. Use Node.js 22.12 or newer and npm.

1. Save the current working version, its settings and the Firebase project ID so you can [roll back](#roll-back). Record the new version with `git rev-parse HEAD`.
2. Use a separate Firebase project for testing. Enable Email/Password sign-in, add the site hostname to the authorized domains, and check password setup emails and Web Push settings. For an empty project, follow [first account setup](README.md#run-locally).
3. Set the values below **before building**. Check that the browser and server point to the same Firebase project.

### Configure Firebase and secrets

| Setting | Where it belongs |
| --- | --- |
| Firebase web app values and public Web Push key | Copy the names from [frontend/.env.example](madhwa-hackathon/frontend/.env.example). Set them in the Vercel project or in `frontend/.env` on the build machine. |
| `VITE_USE_BACKEND_API` | Use `false` for Vercel and `true` for the full Ubuntu API. Leave the nine feature switches blank so they follow this setting. |
| `VITE_ADMIN_API_URL` | Leave blank when the web app and API share a domain, as they do in this guide. |
| `FIREBASE_WEB_API_KEY` | Set on the server for account setup emails. |
| `FIREBASE_SERVICE_ACCOUNT_KEY` | Store on the server as single-line JSON or base64 JSON. The Ubuntu example uses base64. |

**Anyone can read values starting with `VITE_` in the built app.** Keep the service account in the server's private settings. Base64 does not hide a secret. Keep credentials out of Git, logs and the website folder.

Changing frontend settings requires a new build. For a separate API domain, use the trusted HTTPS address without `/api` in `VITE_ADMIN_API_URL` and list the exact web addresses in the server's `CORS_ORIGINS`, separated by commas with no trailing slashes.

### Check the build

Use a clean copy of the project. Run these commands as your normal user. Stop and fix any errors before publishing.

~~~sh
npm --prefix frontend ci
npm --prefix server ci
node --test frontend/tests/*.test.mjs
npm --prefix frontend run lint -- --max-warnings 0
npm --prefix server test
npm --prefix frontend run build
~~~

The server tests build `server/dist/`. The last command builds `frontend/dist/`. These steps leave Firebase rules and functions unchanged. Keep the existing rules in place while testing both modes.

## Deploy to Vercel

1. Open the existing Vercel project. Compare its settings with the table below before changing anything.
2. Enter the [settings above](#configure-firebase-and-secrets) separately for **Preview** and **Production**. Use the test Firebase project for Preview.
3. Deploy the chosen version to Preview. Check the build log and confirm the API functions appear. Run the [release checks](#verify-a-release).
4. Once Preview passes, build the same version with Production settings. Check the live site using read-only checks. Never publish a build that points to test data.

| Vercel setting | Value |
| --- | --- |
| Root directory | `madhwa-hackathon` |
| Framework preset | Other |
| Install command | `npm ci && npm --prefix frontend ci` |
| Build command | `npm --prefix frontend run build` |
| Output directory | `frontend/dist` |

Keep [vercel.json](madhwa-hackathon/vercel.json), `api/` and `server/core/` in the project. Vercel uses them to route pages and run the API. You can skip the Ubuntu steps.

## Deploy to a company server

The [Ubuntu templates](madhwa-hackathon/deploy/ubuntu/) use **Nginx** to serve the website and send `/api` requests to Node.js. **systemd** starts the Node.js service when Ubuntu boots and restarts it after a crash. Docker is optional.

Use an Ubuntu account with `sudo` access. Run the commands on Ubuntu from `madhwa-hackathon/`. Use a dedicated hostname and a trusted HTTPS certificate. Allow web traffic on ports 80 and 443. Keep the API on `127.0.0.1:5001` so only the server can reach it directly.

### First setup only

Install the same Node.js version used for the build. The service expects it at `/usr/bin/node`. Check the version and the built app first.

~~~sh
/usr/bin/node --version
node --test deploy/ubuntu/verify.test.mjs
~~~

Install Nginx, create the service account and open the private settings file.

~~~sh
sudo apt-get update
sudo apt-get install nginx curl
getent passwd canteen || sudo useradd --system --user-group --no-create-home --shell /usr/sbin/nologin canteen
sudo install -d -m 0755 /srv/canteen/releases
sudo install -d -m 0700 /etc/canteen
sudo test -e /etc/canteen/api.env || sudo install -m 0600 deploy/ubuntu/api.env.example /etc/canteen/api.env
sudoedit /etc/canteen/api.env
~~~

Fill in the two Firebase keys in `/etc/canteen/api.env` and save. Leave the file owned by root with permissions `0600`. Keep the supplied host, port and production mode. Then install the service definition. Repeat this next block only if the service file changes.

~~~sh
sudo install -m 0644 deploy/ubuntu/canteen.service /etc/systemd/system/canteen.service
sudo systemctl daemon-reload
~~~

### Install the release

Use this step for both first installs and updates. Start with the [checked build](#check-the-build) on Ubuntu. This creates a new folder and keeps the previous version available. Copy the path printed after **Prepared**.

~~~sh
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
~~~

### Start the API

Schedule a short interruption. Replace `/srv/canteen/releases/RELEASE_ID` on the first line with the path you just copied. Save the previous path printed by `readlink` for rollback. On a first install there is no previous path.

~~~sh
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
~~~

Look for `ok` and `ready`. If either check fails, stop here and see [troubleshooting](#troubleshooting). For an update with unchanged Nginx settings, skip to [verify a release](#verify-a-release).

### Serve HTTPS

On the first install, copy the Nginx template and open it. Check for an existing site with the same name before copying.

~~~sh
sudo install -m 0644 deploy/ubuntu/canteen.conf /etc/nginx/sites-available/canteen
sudoedit /etc/nginx/sites-available/canteen
~~~

Replace every `canteen.example.com` with your real hostname and check both certificate paths. Save the file. Enable the site once, test the configuration and reload Nginx.

~~~sh
sudo ln -s /etc/nginx/sites-available/canteen /etc/nginx/sites-enabled/canteen
sudo nginx -t && sudo systemctl reload nginx
sudo systemctl enable nginx
~~~

If you edit the site later, run `sudo nginx -t && sudo systemctl reload nginx` again.

## Verify a release

**On both hosts**

1. Open `/login` and refresh. Check that the page still loads. Verify the Firebase project before entering test data.
2. Open `/api/v1/auth/me` on the site while signed out. Expect a 401 response with a JSON error. This means the API rejected an unsigned request. On a protected Vercel Preview, sign in to Vercel first.
3. On staging, test all three roles. Set a menu, book and edit a meal, try a date range across Sunday and cancel one day. Compare **My Orders**, admin counts and exports. Check account setup emails, [device notifications](madhwa-hackathon/README.md#verify-notifications) and [offline use](madhwa-hackathon/PHASE8.md#finish-8k-on-staging). Keep live checks read-only.

**On Ubuntu**

Run this from a computer that trusts the site's HTTPS certificate. Replace the sample address with the real one.

~~~sh
node deploy/ubuntu/verify.mjs https://canteen.example.com
~~~

This checks the API, database connection, login page, scripts and browser background workers. Also check that HTTP redirects to HTTPS and the proxy forwards the correct host and protocol. Repeat after an update, reboot or rollback.

Before moving the live site, reboot the staging server, confirm the app starts automatically, try the [rollback steps](#roll-back) and restore the new version. Record the version, date, settings and results.

### Troubleshooting

| What happened? | Where to look |
| --- | --- |
| An API request shows the login page | Check Vercel routing or the Nginx `/api` rule. The request should reach the API. |
| Ubuntu returns 502 | Run `sudo systemctl status canteen` and `sudo journalctl -u canteen -n 100`. Check that Node.js listens on port 5001. |
| `/api/v1/ready` returns 503 | Check the Firebase keys, project ID and Firestore access from the server. |
| Login works but alerts fail | Check browser permission, HTTPS, the Web Push key and `/firebase-messaging-sw.js`. |

## Roll back

**Vercel** — Restore the last working production deployment from the Vercel dashboard. Confirm the domain and Firebase project.

**Ubuntu** — Restore any previous server settings. Repeat [Start the API](#start-the-api) with the saved **previous** release path. If Nginx changed, restore its previous settings and run `sudo nginx -t && sudo systemctl reload nginx`.

**Both** — Repeat the [release checks](#verify-a-release) in a fresh browser session. Confirm that existing bookings are visible. Restoring the app leaves Firebase data, user accounts, rules and sent notifications unchanged.

## Keep the site running

- The server administrator should monitor errors, disk space, certificate expiry and uptime. Keep encrypted backups of the settings, service files and working releases.
- The Firebase administrator should back up Firestore and user accounts and practice restoring them in a separate project. Agree on who handles alerts and recovery before going live.
