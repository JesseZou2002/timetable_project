# Timetable Planner

[中文](./README.md) | English

A TypeScript implementation of the [API contract](./API.en.md) and [data model](./src/models/domain.ts). It includes a [service with 14 operations](./src/services/timetable.ts), [HTTP routes](./src/http/app.ts), [runtime validation](./src/services/validation.ts), conflict detection, and Workday link resolution.

The [React frontend](./web/App.tsx) uses TypeScript, Tailwind CSS, and a custom weekly calendar. You can search for courses, add or remove sections, manage multiple plans, and browse week by week. Overlapping classes appear side by side, with warnings for conflicts and separate listings for classes whose times are still to be announced. The app also links to Workday. Schedules are saved through the same-origin HTTP API and restored when you reload within the same session.

Use `EN | 中文` in the header to switch languages instantly. The app defaults to English on your first visit and remembers your preference across reloads. English and Chinese UI strings are kept together in [`web/locales/messages.json`](./web/locales/messages.json).

The course list groups each course's sections by type, such as Lecture, Lab, and Tutorial. You can expand or collapse each group. Click the plus button to add a section, then click the checkmark to remove it. The frontend allows one section of each type per course. Selecting a new section of the same type replaces the previous one and keeps sections of other types and other courses selected. The underlying API supports multiple selections for comparing plans. If an older schedule already contains multiple sections of the same type, choosing a new one removes the other sections of that type.

With `DATABASE_URL` unset, the catalog uses [fictional sample data](./src/data/sample-catalog.ts). With it set, the service loads imported Workday courses from PostgreSQL.

## Getting course data

The local Playwright script `scripts/workday/export.mjs` retrieves real UBC course data. After you complete CWL sign-in and MFA in your local browser, the script collects Workday courses for the selected campus (`UBC-V`, `UBC-O`, or `all`). By default, it discovers all terms under `Current Periods` and the first term for each campus under `Future Periods`, then collects Undergraduate and Graduate courses. When no collection limit is set, queries with more than 1,500 sections are automatically split by subject. The script merges and deduplicates the results, then checks the total count.

JSON exports go to `data/workday-exports/` by default and can be imported later. After a complete export, the script keeps up to two exports per campus and term. Incomplete exports retain their checkpoints and existing backups.

See the [Workday export guide](./scripts/workday/README.en.md) for commands and options.

### PostgreSQL course catalog

Start the local database from the project root. Compose binds PostgreSQL to `127.0.0.1:5432` and stores course data in a named volume.

```sh
docker compose up -d
```

In PowerShell, copy the configuration and initialize the database. The import command reads `.env` from the project root. You can also set `$env:DATABASE_URL = 'postgres://timetable:timetable@127.0.0.1:5432/timetable'` in your current terminal. Update the connection URL if you change the Compose username, password, or database name.

```powershell
Copy-Item .env.example .env
npm.cmd run db:init
npm.cmd run import:workday
npm.cmd run sync:requirements
node --env-file=.env dist/server.js
```

By default, the import picks the most recent main JSON export for each campus and term from `data/workday-exports/` and skips incomplete exports. Use `npm.cmd run import:workday -- --dir "path/to/exports"` to select a directory or `npm.cmd run import:workday -- --file "path/to/export.json"` to select a file. Pass `--allow-incomplete` to import partial or test data. Each import replaces the existing sections for that term.

If `DATABASE_URL` is already set in your terminal, you can start the server with `npm.cmd start`. The server loads the PostgreSQL catalog on startup. Restart it after importing to see the updated data.

### UBC Academic Calendar prerequisites

`npm run sync:requirements` syncs prerequisites and credit exclusions from the UBC Academic Calendar and fills in missing course descriptions in the PostgreSQL catalog. If you later import Workday data without descriptions, the previously synced descriptions are preserved. Restart the server to see updated descriptions in the catalog API.

The command syncs every subject in the Workday catalog by default. To select subjects, run `npm run sync:requirements -- --subjects CPSC_V,MATH_V --subjects COSC_O`. Include the campus suffix in each subject code. If one subject fails, the command continues with the others and exits with a nonzero status.

The public endpoint `GET /api/v1/requirements/CPSC_V%20320` returns the course's requirements along with available records for its direct prerequisites and credit exclusions. See the [API contract](./API.en.md#51-term-and-course-queries).

## Workday sign-in and CWL identity

Select **Sign in to Workday** in the upper-right corner to open `https://myworkday.ubc.ca` in a new tab. The header also shows a default avatar and your planner account status. An existing Workday session may take you straight to the Workday home page. UBC documents how students sign in with CWL in its [Workday sign-in guide](https://workday.students.ubc.ca/navigating-workday/).

**Workday and the planner use separate sign-in flows.** Browser isolation keeps Workday cookies, sign-in pages, and usernames private to Workday. The planner currently has no registered UBC identity provider, so the avatar shows **Guest** even if you open Workday, return to the planner, or create an anonymous schedule session. The planner never accepts CWL passwords or treats a username supplied through a URL, a client cookie, or local input as a verified identity.

- `GET /api/v1/auth/status` requires no session and accepts no query parameters. It returns `{ data: { authenticated: false, user: null, cwlLoginAvailable: false, workdayLoginUrl: "https://myworkday.ubc.ca" } }` with `Cache-Control: no-store`.
- The [identity model](./src/models/auth.ts) reserves a verified state for a future integration. The frontend displays a CWL username only when the server returns `authenticated: true` and `user.cwlUsername`. **The planner currently has no sign-in callback that can establish this state, so verified CWL sign-in is unavailable.**
- The [account component](./web/AccountMenu.tsx) checks the planner account status on page load and whenever the page regains focus. It clears any stale username if the request fails and keeps the Workday link available.
- Before implementing username recognition, confirm service eligibility, the authentication protocol, the callback URL, and the identity attributes UBC IT can release. Availability of the CWL username depends on UBC's approval. A production integration also needs ticket or signature validation, callback-to-request correlation, session updates, and sign-out. See the [CWL integration request page](https://it.ubc.ca/cwl) and the [Shibboleth integration FAQ](https://it.ubc.ca/services/accounts-passwords/shibboleth/shibboleth-faqs).

## Running and testing

Use a Node.js version that supports global Fetch, `crypto.randomUUID`, and native TypeScript type stripping. Node.js 22.18 or later is recommended.

```sh
npm ci
npm run build
npm start
```

Open **http://127.0.0.1:3000/** to view the planner. The API is at `http://127.0.0.1:3000/api/v1`. If an older server is already running, stop it with Ctrl+C, then rebuild and restart it so it can serve the home page.

If Windows PowerShell blocks npm scripts, use `npm.cmd`. You can set `PORT` and `APP_ORIGIN`. Set `APP_ORIGIN` to the origin your browser uses, such as `http://localhost:3000`. It must match the `Origin` of write requests. The server listens only on loopback. Deployment requires a separately configured entry point and persistent storage.

For frontend development, leave the backend running, run `npm run dev` in a second terminal, and open `http://127.0.0.1:5173/`. Vite provides hot reload and proxies API requests to port 3000 by default. If you change the backend port or origin, update the [Vite proxy configuration](./vite.config.ts). For production, `npm run build` builds the backend and the `web-dist/` frontend, then `npm start` serves both from the same origin.

```sh
npm run typecheck
npm test
```

The test command compiles the backend and builds the frontend before running Node.js's built-in test runner. The suite covers all API operations, session isolation, date-based conflict rules, error codes, persistence failures, calendar dates and overlap layout, and static file serving.

## Calling the HTTP API

The public catalog endpoints are available without signing in.

```js
const root = "http://127.0.0.1:3000/api/v1";
const courses = await fetch(`${root}/courses?termId=term_demo&q=CPSC`)
  .then(response => response.json());
```

The browser should use the same origin as the API. Once you create an anonymous session, the browser automatically sends the HttpOnly cookie. It also sets the `Origin` header for write requests. Run this example from a same-origin browser page.

```js
const root = "/api/v1";
async function request(path, method = "GET", body) {
  const response = await fetch(`${root}${path}`, {
    method,
    credentials: "same-origin",
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
  if (response.status === 204) return;
  const result = await response.json();
  if (!response.ok) throw result.error;
  return result;
}

await request("/sessions", "POST");
const { data: schedule } = await request("/schedules", "POST", {
  name: "Plan A",
  termId: "term_demo",
});
const { data: updated } = await request(`/schedules/${schedule.id}/items`, "POST", {
  sectionId: "sec_demo_101",
  expectedVersion: schedule.version,
});
const { data: link } = await request("/sections/sec_demo_101/workday-link");
console.log(updated, link.url); // Use link.url for the Open in Workday link.
```

Command-line and other non-browser clients must explicitly send `Origin: http://127.0.0.1:3000` (or the configured origin) and store and resend the session cookie. The server does not enable CORS.

### Anonymous sessions

- `POST /api/v1/sessions` requires no request body. It returns 201 for a new session and 200 when an existing session is still valid.
- The response includes `data.expiresAt` as a UTC timestamp. The session token is kept out of the JSON response.
- A new session sets the `timetable_session` cookie with `HttpOnly`, `SameSite=Lax`, `Path=/api/v1`, and `Max-Age=2592000`. An HTTPS origin also adds `Secure`.
- A session lasts 30 days from creation. After it expires, create a new session.
- All HTTP schedule operations require a valid session and return 401 without one. A schedule ID belonging to another session returns 404.
- With `DATABASE_URL` set, PostgreSQL stores anonymous sessions, schedules, and schedule items in `anonymous_sessions`, `schedules`, and `schedule_items`, respectively. The original cookie still provides access until it expires, including after a server restart. The database stores only the token's SHA-256 hash. Cleaning up expired sessions also deletes their schedules.
- With `DATABASE_URL` unset, sessions and schedules live in server memory and are lost on restart.

## Using the service directly in the browser

To use the same operations without HTTP, inject the browser's `localStorage` into the service.

```ts
import { createTimetableApi } from "./src/services/index.js";
import { sampleCatalog } from "./src/data/sample-catalog.js";

// Initialize in the browser so server-side rendering never accesses window.
const api = createTimetableApi({ catalog: sampleCatalog, storage: window.localStorage });
const { data: schedule } = await api.createSchedule({ name: "Plan A", termId: "term_demo" });
await api.addScheduleItem(schedule.id, { sectionId: "sec_demo_101", expectedVersion: 1 });
```

This stores schedules under `ubc-timetable:v1` and preserves them across reloads. Browser-local schedules and HTTP schedules are stored separately. A `TimetableError` thrown by the local service exposes `code`, `message`, and `details`.

`localStorage` does not support atomic writes across tabs, so this version supports editing in one tab. The frontend should listen to `storage` events, reload the data when the key changes, and invalidate stale editing views. The service also rereads storage and checks `expectedVersion` on each operation. Cross-tab transactions would require a separate mechanism.

## Implementation limits

- Zod validates inputs and rejects unknown write fields, invalid dates, times, colors, and versions, and empty PATCH requests.
- Failed writes leave the saved schedule intact. If the data is corrupt, the service preserves the original value and returns an explicit error.
- Overlapping sections can be saved and compared across plans. The planner flags conflicts and makes no guarantee about registration eligibility or institutional rules for pairing course components.
- HTTP request bodies are limited to 64 KiB. Unsupported methods return 405, and unknown paths return 404.
- The Workday integration returns links for the frontend to open. Sign-in and registration happen in Workday, and the planner does not read registration results. Real data sources and direct Workday links still require separate verification.
