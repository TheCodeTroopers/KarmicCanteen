# Phase 8 resume guide

**Resume at 8K** on `backend/overhaul`. Run `git status -sb` and `git log -3 --oneline` first. Preserve any unfinished edits. Each row is a separately tested local checkpoint for Phase 8 only. Update this file in the same commit as the feature. Use the first pending row after an interruption. Keep Phase 9 on hold until the final verification row passes.

| Module | Work and switch suffix | Status |
| --- | --- | --- |
| 8A | Shared API client, switches and existing Vercel request adapters | Verified locally |
| 8B | Dashboard totals — `ANALYTICS` | Verified locally |
| 8C | Employee participation and exports — `PARTICIPATION` | Verified locally |
| 8D | Saved reports, generation and CSV — `REPORTS` | Verified locally |
| 8E | Admin and employee announcements — `ANNOUNCEMENTS` | Verified locally |
| 8F | FCM devices, logout and test pushes — `DEVICES` | Verified locally |
| 8G | Account directory and mutations — `USERS` | Verified locally |
| 8H | Session profile and private cache cleanup — `SESSION` | Verified locally |
| 8I | Menus, defaults, settings and calendar reads — `MENUS` | Verified locally |
| 8J | Booking adapter, offline reads, version handling and tests | Verified locally |
| 8J2 | Switch employee screens together — `BOOKINGS` | Verified locally |
| 8K | Verify both modes, all roles, exports, reconnect, logout, account switching and rollback | Pending |

## Switch one feature

Copy the relevant settings from [frontend/.env.example](frontend/.env.example) into `frontend/.env.local`. Use a staging Firebase project for mutations. The standalone server must target that same project.

~~~dotenv
VITE_USE_BACKEND_API=false
VITE_USE_BACKEND_ANALYTICS=true
VITE_ADMIN_API_URL=http://localhost:5001
~~~

- The default preserves direct Firestore access and existing Vercel endpoints. A feature override takes precedence over the global flag. Blank overrides inherit it. Only integrated modules respond to switches. A pending feature stays on its existing path.
- Leave the origin unset for local Express on port 5001 in development or same-origin production hosting. For a separate API use its trusted HTTPS origin without `/api` and allow the browser origin on Express. Never point bearer tokens at an untrusted host.
- Restart Vite or rebuild and redeploy after switch changes. For rollback set the affected override to `false`. To restore all defaults also clear every override. Keep Express-only switches off on a Vercel-only deployment.
- Pick exactly one data path per feature. Never redirect failed writes to Firestore. Check saved state after ambiguous failures. Skip legacy event calls when Express already sends a notification.

## Live data and cache inventory

The six Firestore subscriptions cover the super admin directory and admins, participation directory and daily selections, calendar menus and deadline settings. Replace these with cancellable polling and refresh on reconnect in API mode. Keep the analytics five-minute refresh and existing manual controls. Preserve account-scoped offline reads for cached menus, settings, profiles and bookings. Check local order dismissals and announcement state when switching users. Clear private data on logout. Leave Firestore rules unchanged through verification.

## Check each checkpoint

From `madhwa-hackathon/frontend` run `node --test tests/*.test.mjs`, `npm run lint -- --max-warnings 0` and `npm run build`. Exercise the relevant switch both ways using fixtures or staging. For backend changes run `npm test` in `server`. Record checks and outstanding staging work below.

- 8A tests cover defaults, overrides, token refresh, cancellation, timeouts, account changes and error handling. Existing admin and event paths share the new client. Run a real staging walkthrough in 8K.

- 8B Chrome with fixtures showed identical totals and separate data paths on load and refresh. Polling cancellation and reconnect tests passed.

- 8C Chrome fixtures matched summary counts and Excel preview rows for chosen, cancelled and missing submissions in both modes. Verify actual file downloads in staging.

- 8D Chrome fixtures verified a single write per generation in both modes and matching meal and item totals in the CSV blob. API history reads ascending pages to show the newest five.

- 8E Chrome fixtures verified one create and delete each in both modes and the employee notice age filter. No real announcements were published.

- 8F Mocked both device paths for registration, self-test and logout. Verify real FCM delivery on staging.

- 8G Mocked both account adapters, two-page directory reads and all four mutations. Real account operations remain staging-only.

- 8H Chrome with isolated auth and real IndexedDB verified all roles, denial, account switching and private cache cleanup in both modes. SESSION uses memory for the Firestore SDK and the app cache for offline reads. Legacy SDK persistence remains unchanged.

- 8I 49 server tests passed. Chrome fixtures verified calendar snapshot reads and one API write each for daily menus, defaults and deadlines. The calendar polls every 60 seconds.

- 8J Adapter tests cover date-range splitting, offline data, versions, conflict handling and one write per action. API reads include historical item names. Screens switch in 8J2.

- 8J2 Chrome fixtures passed in both modes for booking, edit, cancellation, bulk submission and order history. The API path made no legacy notification requests.

To resume, ask to continue Phase 8 from the first pending module in `madhwa-hackathon/PHASE8.md` on the same branch.
