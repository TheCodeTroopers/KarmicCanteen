# Karmic Canteen

Employees book meals, canteen admins plan what to cook, and super admins manage accounts.

| I want to… | Start here |
| --- | --- |
| Book, change or cancel meals | [Employee bookings](#employee-bookings) |
| Set menus, check numbers or send a notice | [Canteen administration](#canteen-administration) |
| Add staff or manage accounts | [Account management](#account-management) |
| Run the app on my computer | [Local setup](#run-locally) |
| Publish the app or undo a release | [Deployment guide](DEPLOYMENT.md) |

## How to use Karmic Canteen

Open the app and sign in with your work email and password. New users should follow the setup link in their email. If it hasn't arrived, check spam or use **Forgot password**. If you see the wrong dashboard, ask a super admin to check your role.

Allow notifications on the device you use for work. If you blocked them earlier, change the site's permissions in your browser and reload. You can also use **Install** or **Add to Home Screen** if your browser offers it. Sign out on shared devices.

### Employee bookings

**Sundays are closed.** The usual deadline is 9 PM India time on the day before the meal. For example, book Wednesday's lunch before 9 PM on Tuesday. Your canteen can change this deadline.

- **Book one day** — Open **Meal Booking**, choose an open date, select your meals and confirm. Check **My Orders** to make sure they were saved.
- **Change or cancel** — Go to **My Orders → Upcoming** and select the date. Save the meals you want to keep or confirm cancellation. You can only make changes before the deadline.
- **Check older orders** — Choose **Past** or **All**. Hiding a cancelled order only removes it from your view.

#### Book several days at once

1. Open **Book a date range** on the calendar. Choose **From** and **To**. Both dates count toward the 92-day limit.
2. Pick dates on the calendar or type **DD/MM/YY**. Both `04/05/27` and `040527` mean 4 May 2027.
3. Select breakfast, lunch, snacks or dinner. Leave **Also change days I've already booked** off to keep existing orders. Turning it on replaces those choices on eligible dates.
4. Review the preview. The app skips Sundays, closed dates and dates without a menu. It only books available meals.
5. Confirm once. Each day saves separately. Check the results and **My Orders** while online before retrying any missed dates.

### Canteen administration

| Task | What to do |
| --- | --- |
| Set a weekly menu | In **Default Menu**, choose a weekday, enter the items and save. Check an upcoming date. |
| Change one day's menu | In **Menu**, choose the date, enter the meals and save. This takes priority over the weekly menu. Check the employee calendar. |
| Change the deadline | In **Settings**, enter the hour and minute for the previous day. For 8:30 PM enter `20` and `30`. Save and tell employees. |
| Plan tomorrow's food | Open **Analytics**. Check each meal separately because one person can book several meals. |
| Save a report | In **Reports**, choose a date, generate the report and select **Export CSV**. Open a recent report to revisit its date. |
| See who booked | In **Meal Participation**, choose the date and download Excel or PDF. Review the full file before sharing. A search on screen may show fewer people. |
| Send a notice | In **Announcements**, enter a title and message, review and send. Deleting a notice cannot recall alerts already delivered. |

### Account management

Super admins can also use **Meal Participation** as described above.

- **Add one employee** — Open **Employee Management**. Enter the name, email, employee ID and department. Save and check the directory. If the setup email fails, check whether the account exists before trying again. Existing users can reset their password.
- **Import a list** — Download the CSV template from bulk upload. Keep its headings, replace the sample rows and use unique emails and IDs. Upload, fix flagged rows and review before confirming. Retry only missing records.
- **Edit or delete** — Search for the employee and check both email and ID. Open the profile, make changes and verify them. Treat deletion as permanent.
- **Manage admins** — Use **Admin Management** to add or remove a canteen admin. Double-check the email. Removal deletes the login and profile but keeps past meal records.

## Run locally

You need Node.js 22.12 or newer, npm and access to a **test Firebase project**. Changes made on your computer affect the Firebase project you connect to. Use test accounts.

### 1. Set up Firebase once

If your team already has a test project, ask for its settings. Otherwise, register a web app in Firebase, enable Email/Password sign-in, create a Firestore database and set up a Web Push certificate for notifications. Review the [database access rules](madhwa-hackathon/firestore.rules).

Inside `madhwa-hackathon/`, make these two files if they don't already exist.

| Copy from | Save as | What to enter |
| --- | --- | --- |
| [Frontend example](madhwa-hackathon/frontend/.env.example) | `frontend/.env` | The Firebase web app values and the public Web Push key in `VITE_FIREBASE_VAPID_KEY` |
| [Server example](madhwa-hackathon/server/.env.example) | `server/.env` | The web API key in `FIREBASE_WEB_API_KEY` and the service account in `FIREBASE_SERVICE_ACCOUNT_KEY` as single-line JSON or base64 JSON |

Use the same project for both files. **Keep the service account private.** Never put it in the frontend or commit either file to Git. See the [configuration guide](madhwa-hackathon/README.md#configuration) for other ways to supply credentials.

For a new project, create the first user in Firebase Authentication. Copy their user ID (UID). In the Firestore `users` collection, create a document with that ID and add a text field called `role` with the value `super_admin`. After signing in, add an admin and an employee. The admin can then set up the weekly menu.

### 2. Start the app

Open two terminals in the main project folder. Keep both running.

**Terminal 1 — backend**

~~~sh
cd madhwa-hackathon/server
npm ci
npm run dev
~~~

**Terminal 2 — frontend**

~~~sh
cd madhwa-hackathon/frontend
npm ci
npm run dev
~~~

Open the address printed in Terminal 2. On later starts, skip `npm ci` unless dependencies changed. Restart the backend after editing its code. Press Ctrl+C in each terminal to stop.

### 3. Choose how the app gets its data

In `madhwa-hackathon/frontend/.env`, find this line.

~~~dotenv
VITE_USE_BACKEND_API=false
~~~

| Value | What happens |
| --- | --- |
| `false` (default) | The browser uses Firestore directly for most tasks and the existing API for others. Use this for the current Vercel site. |
| `true` | The browser sends those requests to the Node.js server. The server still uses Firebase. |

Leave the other `VITE_USE_BACKEND_` settings blank to follow this switch. Restart the frontend after editing the file. For a hosted site, rebuild and deploy it. See [individual switches](madhwa-hackathon/PHASE8.md#switch-one-feature) to test one feature at a time.

## Test and troubleshoot

Open [server health](http://localhost:5001/api/health) and [database connection](http://localhost:5001/api/v1/ready). Look for `ok` and `ready`.

| Problem | Try this |
| --- | --- |
| Wrong dashboard or no access | Check the user's Firebase ID, Firestore profile ID, role and project. |
| A day is unavailable | Check the deadline, Sunday closure and menu for that day. |
| The API returns a web page or fails | Check Terminal 1 and the [server routing checks](DEPLOYMENT.md#verify-a-release). |
| No notifications | Check site permissions, HTTPS or localhost, and the [notification setup](madhwa-hackathon/README.md#verify-notifications). |
| The old app still appears | Close all app tabs and reopen the site. Check the browser's service worker and cache if needed. |

For automated checks, run these commands from `madhwa-hackathon/` after installing both sets of dependencies.

~~~sh
node --test frontend/tests/*.test.mjs
npm --prefix frontend run lint -- --max-warnings 0
npm --prefix frontend run build
npm --prefix server test
~~~

For more detail, see the [API reference](madhwa-hackathon/README.md), [booking tests](madhwa-hackathon/README.md#testing-booking-transactions) and [Chrome tests](madhwa-hackathon/PHASE8.md#repeat-the-local-chrome-test).

## Hosting status

Vercel runs the live site. Both app modes have passed local browser tests. The [Ubuntu setup](DEPLOYMENT.md#deploy-to-a-company-server) still needs testing on a separate server before anyone moves the live site. Firebase handles sign-in, data storage and notifications in both modes. LDAP sign-in is planned for later.
