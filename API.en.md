# Timetable Planner API Design

[中文](./API.md) | English

- Version 0.1.0 (design draft)
- Dated 2026-11-07
- Requirements drawn from the [shared conversation](https://chatgpt.com/share/6aef9b54-a914-83e8-8252-816b452d4780)

## 1. Requirements and scope

The initial goal is to **click a course in an edited timetable and open Workday to register manually**.

The main workflow is to select a term, search for a course, select a section, edit and save the schedule, and click the course to open Workday and register manually.

This version defines course and section queries, schedule management, conflict warnings, and Workday link information. Multiple schedule plans, conflict detection, and local persistence are design proposals to support this workflow and are pending separate confirmation. Automatic registration, Workday Saved Schedule synchronization, automatic scheduling, course recommendations, and proxying CWL sign-in are outside the scope of this version.

**This document defines the API contract. The service and the HTTP API for local development are implemented. See the [README](./README.en.md) for startup and usage instructions.** All example courses, sections, dates, and IDs are fictional test data and do not reflect actual offerings or registration availability. The course data source and the availability of stable direct section links remain unconfirmed.

## 2. Implementation approach

The recommended frontend stack is React, TypeScript, and Next.js. To keep the first version simple, expose course and schedule operations through an asynchronous service. Start with a course catalog loaded from test JSON and store schedules in localStorage. This document also defines an HTTP mapping that can use the same data models when integrated with Next.js Route Handlers.

| Module | Initial local implementation | HTTP implementation |
| --- | --- | --- |
| Course catalog | Read-only test JSON queried by term | `/api/v1/terms`, `/courses`, `/sections` |
| Schedule storage | localStorage accessed through the service | `/api/v1/schedules` |
| Conflict detection | Pure frontend function | Recheck on the server when writing schedules |
| Workday links | Resolve the destination from the trusted course catalog | Read-only endpoint that returns link information |

The local service takes the same arguments and returns the same data described below. It throws domain errors with the same `code`, `message`, and `details` in place of HTTP status codes. The local version runs without a backend or database.

### Storage boundaries

- The localStorage key is `ubc-timetable:v1` and its value is `{ schemaVersion: 1, schedules: Schedule[] }`.
- Local data is scoped to the current browser and site. It survives reloads, is lost when browser data is cleared, and does not sync across devices.
- Validate the data structure before writing. If stored data is corrupt, report `STORAGE_CORRUPTED` and preserve the original value for recovery. If storage is unavailable or full, report `STORAGE_UNAVAILABLE` and do not indicate that the save succeeded.
- **Before enabling schedule persistence over HTTP, implement isolation by user or anonymous session.** The recommended approach identifies the owner with a random server-generated anonymous session and an HttpOnly, SameSite=Lax cookie. Enable Secure in production and validate the Origin of write requests. Reject `ownerId` in requests and prevent access to another owner's data by schedule ID alone. Return 401 for a missing session and 404 for any resource the caller does not own.
- The HTTP implementation isolates schedules using anonymous sessions. First call `POST /api/v1/sessions` from the same origin. A new session returns 201 and an existing session returns 200, with `{ data: { expiresAt: string } }` in both cases. The token is issued in an HttpOnly cookie, is valid for 30 days from creation by default, and is marked Secure for HTTPS origins. With `DATABASE_URL` set, sessions and schedules stored in PostgreSQL remain accessible after a server restart. Otherwise, the server stores sessions and schedules in memory. See the [README](./README.en.md#anonymous-sessions) for the full contract.

## 3. General conventions

- The HTTP base URL is `/api/v1`. Requests and responses use `application/json`. A 204 response has no body.
- IDs are opaque strings. Clients must never infer a term, course, or Workday URL from an ID.
- Timestamps use UTC RFC 3339, for example `2026-11-07T21:00:00Z`. Interpret class dates and times in the term's IANA time zone. The UBC Vancouver example uses `America/Vancouver`. Avoid hard-coding a UTC offset.
- Weekdays follow ISO 8601, where 1 is Monday and 7 is Sunday. Times use the 24-hour `HH:mm` format.
- Lists use `page` (default 1, minimum 1) and `pageSize` (default 20, range 1–100). Each endpoint specifies the primary sort fields, which are sorted in ascending order, followed by ID in ascending order.
- JSON objects in write requests reject unknown fields so typos surface as errors. Missing required fields, incorrect field types, and failed semantic validation return 422. Invalid JSON syntax or query parameters return 400.
- A successful single-object response has the form `{ "data": object }`. A list response has the form `{ "data": [], "meta": { "page": 1, "pageSize": 20, "total": 0 } }`. Empty lists return 200.
- Updates are atomic. A failed update leaves the existing schedule intact. Each successful write to a schedule increments `version` and updates `updatedAt`.

Errors use the following format.

```json
{
  "error": {
    "code": "TERM_MISMATCH",
    "message": "The selected section and the schedule belong to different terms.",
    "details": { "sectionId": "sec_demo_101", "field": "sectionId" }
  }
}
```

## 4. Data models

The TypeScript definitions below describe the API's data shapes. See the [domain models](./src/models/domain.ts) for the corresponding definitions and the [API types](./src/models/api.ts) for requests, responses, errors, and service contracts. Both are available through the [shared export entry point](./src/models/index.ts). The [service implementation](./src/services/timetable.ts) and [runtime validation](./src/services/validation.ts) follow this contract. Fields are required unless marked with `?`. Nullable fields explicitly include `null`.

```ts
type Term = {
  id: string;
  name: string;
  campus: string;
  startDate: string; // YYYY-MM-DD, inclusive
  endDate: string;   // YYYY-MM-DD, inclusive
  timezone: string; // IANA time zone
  dataSource: "sample" | "manual" | "official";
  dataUpdatedAt: string;
};

type Course = {
  id: string;
  code: string;       // Display value such as CPSC 320, separate from the primary key
  subject: string;    // For example, CPSC
  number: string;     // For example, 320
  title: string;
  description: string | null;
  credits: number | null;
};

type Meeting = {
  id: string;
  dayOfWeek: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  startTime: string;
  endTime: string;
  startDate: string;
  endDate: string;
  excludedDates: string[]; // Dates in this recurrence when class does not meet, YYYY-MM-DD
  location: string | null;
};

type Section = {
  id: string;
  courseId: string;
  termId: string;
  code: string; // Preserve leading zeros, as in 001
  component: "LECTURE" | "LAB" | "TUTORIAL" | "SEMINAR" | "OTHER";
  instructors: string[];
  deliveryMode: "IN_PERSON" | "ONLINE" | "HYBRID" | "UNKNOWN";
  timeStatus: "SCHEDULED" | "TBA" | "ASYNCHRONOUS";
  meetings: Meeting[];
  workdayUrl: string | null;
  workdayLinkStatus: "VERIFIED" | "UNVERIFIED" | "UNAVAILABLE";
  workdayVerifiedAt: string | null;
  dataSource: "sample" | "manual" | "official";
  dataUpdatedAt: string;
};


// A section added to an individual schedule
type ScheduleItem = {
  id: string;
  sectionId: string;
  color: string; // #RRGGBB
  note: string;  // Up to 500 characters
};

type Conflict = {
  itemIds: [string, string];
  meetingIds: [string, string];
  dayOfWeek: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  overlapStartTime: string;
  overlapEndTime: string;
  dates: string[]; // Dates with an actual overlap after exclusions, in ascending order
};

// Each student can create multiple schedule plans
type Schedule = {
  id: string;
  name: string;
  termId: string;
  version: number; // Starts at 1
  items: ScheduleItem[];
  conflicts: Conflict[]; // Computed field, read-only for clients
  warnings: Array<{
    code: "TIME_TBA" | "COMPONENT_RULES_UNVERIFIED";
    sectionIds: string[];
    message: string;
  }>;
  createdAt: string;
  updatedAt: string;
};

type WorkdayLink = {
  sectionId: string;
  url: string;
  mode: "SECTION" | "HOME";
  reason: "VERIFIED_SECTION_LINK" | "NO_VERIFIED_SECTION_LINK";
  courseCode: string;
  sectionCode: string;
  termName: string;
  message: string;
};
```

A Section is a term-specific offering of a Course. Lectures, labs, and tutorials are separate sections, each added as its own schedule item. The first version treats the university's component pairing rules as unknown and provides no guarantees about prerequisites, credits, or registration eligibility.

`SCHEDULED` requires at least one Meeting. For `TBA` and `ASYNCHRONOUS`, `meetings` is empty. Each Meeting recurs weekly on the same weekday at the same time. Use a separate Meeting for each weekday of a multi-day class. Dates must fall within the term, the start date must be on or before the end date, and `startTime < endTime`. This version does not support meetings that span midnight or recur every other week. Such data must never be silently converted to weekly recurrence.

## 5. Endpoints

All paths are relative to `/api/v1`. Catalog reads require no session. HTTP schedule endpoints must enforce the ownership isolation described above. All endpoints may return the common 400 and 422 errors. The sections below cover the main domain errors.

| Method | Path | Purpose | Success status |
| --- | --- | --- | --- |
| GET | `/terms` | List available terms | 200 |
| GET | `/courses` | Search courses in a term | 200 |
| GET | `/courses/{courseId}` | Get course details | 200 |
| GET | `/courses/{courseId}/sections` | List offered sections | 200 |
| GET | `/requirements/{code}` | Get prerequisites and credit exclusions | 200 |
| GET | `/sections/{sectionId}` | Get section details | 200 |
| GET | `/sections/{sectionId}/workday-link` | Get a link to open in Workday | 200 |
| GET | `/schedules` | List schedules owned by the current caller | 200 |
| POST | `/schedules` | Create a schedule | 201 |
| GET | `/schedules/{scheduleId}` | Get a schedule | 200 |
| PATCH | `/schedules/{scheduleId}` | Rename a schedule | 200 |
| DELETE | `/schedules/{scheduleId}` | Delete a schedule | 204 |
| POST | `/schedules/{scheduleId}/items` | Add a section | 200 |
| PATCH | `/schedules/{scheduleId}/items/{itemId}` | Replace a section or edit its color or note | 200 |
| DELETE | `/schedules/{scheduleId}/items/{itemId}` | Remove a section | 200 |

### 5.1 Term and course queries

**GET `/terms`** supports pagination and an optional exact match on `campus`. It returns a list of Term objects sorted by `startDate`, then ID.

**GET `/courses`** requires `termId` and supports optional `q`, `subject`, and pagination parameters. After trimming leading and trailing whitespace, `q` can be up to 100 characters and matches any substring of the course code or title, case-insensitively. `subject` matches the full subject case-insensitively. All supplied filters must match. The response includes only courses with sections in the given term and is sorted by `code`, then ID. An unknown term returns 404.

For example, call `GET /api/v1/courses?termId=term_demo&q=CPSC%20320&page=1&pageSize=20`.

```json
{
  "data": [{
    "id": "course_demo_320",
    "code": "CPSC 320",
    "subject": "CPSC",
    "number": "320",
    "title": "Sample course (test data)",
    "description": null,
    "credits": 3
  }],
  "meta": { "page": 1, "pageSize": 20, "total": 1 }
}
```

**GET `/courses/{courseId}`** returns `{ data: Course }` or 404 if the course does not exist.

**GET `/courses/{courseId}/sections`** requires `termId` and supports optional `component` (using the model's enum) and pagination. It returns a list of Section objects sorted by `component`, `code`, then ID. An unknown course or term returns 404. An existing course with no offerings in the given term returns an empty list.

**GET `/requirements/{code}`** accepts a course code with its campus suffix, as in `GET /api/v1/requirements/CPSC_V%20320`. It requires no session. Query parameters return 400, and other methods return 405 (`Allow: GET`). `npm run sync:requirements` loads data from the UBC Academic Calendar into PostgreSQL. The endpoint returns 404 (`COURSE_NOT_FOUND`) if no requirements record exists for the course or PostgreSQL is not configured.

A successful response returns `{ data: { requirement, related } }`. See [CourseRequirementDetail](./src/models/requirements.ts) for the type. `requirement` includes the course description, original prerequisite text (`prereqText`), a recursive prerequisite expression (`prereqExpr`, with `course`, `and`, or `or` nodes), prerequisite course codes (`prerequisites`), original credit exclusion text and codes (`exclusionText` and `exclusions`), and the UTC synchronization timestamp (`updatedAt`). `related` is keyed by course code and includes only synced records for direct prerequisites or credit exclusions.

**GET `/sections/{sectionId}`** returns `{ data: Section }` or 404 if the section does not exist. The section's instructors, times, locations, and links come from the catalog and are read-only in schedule edit requests.

### 5.2 Creating, retrieving, and renaming schedules

**POST `/schedules`**

```json
{ "name": "Plan A", "termId": "term_demo" }
```

`name` must be 1–80 characters after trimming leading and trailing whitespace, and `termId` must identify an existing term. The endpoint returns 201 and the complete Schedule. The HTTP implementation also sends `Location: /api/v1/schedules/{id}`.

```json
{
  "data": {
    "id": "schedule_demo",
    "name": "Plan A",
    "termId": "term_demo",
    "version": 1,
    "items": [],
    "conflicts": [],
    "warnings": [],
    "createdAt": "2026-11-07T21:00:00Z",
    "updatedAt": "2026-11-07T21:00:00Z"
  }
}
```

**GET `/schedules`** supports optional `termId` and pagination. It returns the current owner's Schedule objects sorted by `createdAt`, then ID. An empty schedule list returns 200. An unknown term returns 404.

**GET `/schedules/{scheduleId}`** returns the complete Schedule. It returns 404 if the schedule is missing or belongs to another owner.

**PATCH `/schedules/{scheduleId}`** accepts `{ "name": "Plan B", "expectedVersion": 1 }` and returns the complete updated Schedule. Only the name can change. Create a new schedule for a different term to keep sections from different terms separate.

**DELETE `/schedules/{scheduleId}?expectedVersion=2`** returns 204 with no response body on success. It deletes the schedule and all its items. Catalog courses and sections are unaffected.

### 5.3 Adding a course section

**POST `/schedules/{scheduleId}/items`**

```json
{
  "sectionId": "sec_demo_101",
  "color": "#2563EB",
  "note": "Preferred lecture",
  "expectedVersion": 1
}
```

`sectionId` and `expectedVersion` are required. `color` defaults to `#2563EB` and `note` defaults to an empty string. The endpoint returns the complete updated Schedule (200), including the new ScheduleItem with its own ID.

- The section must exist and satisfy `section.termId === schedule.termId`.
- Adding the same `sectionId` to a schedule twice returns 409. PostgreSQL returns `DUPLICATE_SECTION`. In-memory and browser storage return `SECTION_ALREADY_ADDED`.
- A schedule can contain different sections of the same course so users can compare options. Conflicts are flagged, and the combination's validity for registration is unverified.
- Sections with overlapping times can still be added. The response reflects recalculated `conflicts` and `warnings`.
- A `TBA` section produces a `TIME_TBA` warning. Any schedule with at least one item returns a `COMPONENT_RULES_UNVERIFIED` warning to show that the component combination has not been verified.

### 5.4 Editing and deleting schedule items

**PATCH `/schedules/{scheduleId}/items/{itemId}`**

```json
{
  "sectionId": "sec_demo_102",
  "color": "#16A34A",
  "note": "Switch to the afternoon section",
  "expectedVersion": 2
}
```

`expectedVersion` is required. The other fields are optional, but at least one editable field must be supplied. Omitted fields retain their values. `null` is invalid. To clear a note, pass `note: ""`. A section replacement applies the same existence, term, and duplicate checks as an addition. Success returns the complete updated Schedule. Failure preserves the original item.

In this version, editing a class time means switching to a section with a different time. Official class times in the catalog cannot be changed by dragging a card. If support for personal events is added later, use a dedicated event model to keep them distinct from actual sections.

**DELETE `/schedules/{scheduleId}/items/{itemId}?expectedVersion=3`** returns the complete updated Schedule (200) with recalculated conflicts and warnings. An item that is missing or belongs to a different schedule returns 404.

### 5.5 Concurrent changes

All operations that modify or delete an existing schedule require a positive integer `expectedVersion`. The service compares it atomically with the stored `version`. A mismatch returns 409 `VERSION_CONFLICT`, with the current version in `details.currentVersion`. The client must reload the schedule and let the user retry. Silent overwrites are prohibited.

The local implementation's version check is suitable for sequential operations on a single page. localStorage cannot atomically compare and write across tabs. The first version limits editing to a single tab and invalidates stale views on `storage` events. If reliable multi-tab writes are required later, use IndexedDB or server-side transactions.

## 6. Conflict detection rules

Compare every pair of meetings from different schedule items. A conflict requires all of the following.

1. The meetings are on the same weekday.
2. Their date ranges intersect, and that weekday actually occurs within the intersection.
3. At least one matching date remains after excluding the `excludedDates` of both meetings.
4. Their times overlap. Compare the half-open intervals `[startTime, endTime)`, so a conflict requires `max(startA, startB) < min(endA, endB)`. For example, 10:00–11:00 and 11:00–12:00 do not conflict.

Return one Conflict per conflicting meeting pair and list the actual overlap dates. Count each pair only once. Exclude `TBA` sections from time checks and show a warning that their times are unknown. Asynchronous sections do not produce class-time conflicts. `conflicts: []` indicates only that known times do not overlap. Registration eligibility and component combinations are still unverified.

## 7. Workday links

**GET `/sections/{sectionId}/workday-link`** returns `{ data: WorkdayLink }` or 404 if the section does not exist. **The endpoint only reads the course catalog. It does not call the Workday API, submit registration, or issue a 302 redirect.**

The full response when no verified direct link is available is shown below.

```json
{
  "data": {
    "sectionId": "sec_demo_101",
    "url": "https://myworkday.ubc.ca",
    "mode": "HOME",
    "reason": "NO_VERIFIED_SECTION_LINK",
    "courseCode": "CPSC 320",
    "sectionCode": "101",
    "termName": "Sample term",
    "message": "Open Workday, then search by term, course code, and section to register manually."
  }
}
```

Apply the following rules when resolving links.

- Return the original verified link only when the catalog has `workdayLinkStatus === "VERIFIED"`, `workdayVerifiedAt` is nonempty, and the URL passes validation. Return `mode: "SECTION"` and `reason: "VERIFIED_SECTION_LINK"`.
- In all other cases, including missing or unverified URLs and URLs that fail validation, return the Workday home page and search instructions from the example. Falling back to the home page is expected and returns 200.
- Require HTTPS and use a URL parser to check the exact hostname. Initially, only `myworkday.ubc.ca` is allowed. Reject usernames and passwords, non-default ports, and lookalike hostnames such as `myworkday.ubc.ca.evil.example`. If a real direct link uses another Workday host, confirm who operates it and explicitly allow that host before use. The allowlist must stay limited to approved hosts.
- Trusted catalog maintainers verify links manually. Never construct links from course codes, accept arbitrary destination URLs from clients, or retain links containing session credentials or temporary tokens. Verification includes confirming that the link still opens the same term and section after signing in again.
- A verified link may stop working. The client also provides an option to open the Workday home page and course details the user can copy. Revoke the VERIFIED status in the catalog when a link stops working.
- The first version has no endpoints for writing links or managing verification. Test data uses `null` for `workdayUrl`. Fictional direct links must never be marked VERIFIED.

When a user clicks a course, show its details and provide an “Open in Workday” link. Resolve the destination in advance and open it with `<a target="_blank" rel="noopener noreferrer">` so the browser does not block a `window.open` call made after an asynchronous request. If the card itself opens Workday, provide a separate editing control.

Users sign in and register on Workday. The planner does not read CWL passwords, Workday cookies, or registration results. Opening Workday must never automatically display a registration success message.

### 7.1 Planner account status

`GET /api/v1/auth/status` returns `{ data: AuthStatus }`. It requires no anonymous session, accepts no query parameters, and the response must not be cached. See the [identity model](./src/models/auth.ts) for the type. The current values are `authenticated: false`, `user: null`, `cwlLoginAvailable: false`, and `workdayLoginUrl: "https://myworkday.ubc.ca"`.

This endpoint reports only identities verified by the planner. Opening the Workday link does not verify a user's identity. The planner has no UBC SSO integration or official sign-in callback yet and cannot return a CWL username. See the [README](./README.en.md#workday-sign-in-and-cwl-identity) for details and official integration guidance.

## 8. Error codes

| HTTP status | code | Meaning |
| --- | --- | --- |
| 400 | `BAD_REQUEST` | Invalid JSON syntax or query parameters |
| 401 | `SESSION_REQUIRED` | The HTTP schedule endpoint requires a valid session |
| 403 | `ORIGIN_NOT_ALLOWED` | Origin validation failed for an HTTP write request |
| 404 | `TERM_NOT_FOUND` | The term does not exist |
| 404 | `COURSE_NOT_FOUND` | The course does not exist |
| 404 | `SECTION_NOT_FOUND` | The section does not exist |
| 404 | `SCHEDULE_NOT_FOUND` | The schedule does not exist or the caller cannot access it |
| 404 | `SCHEDULE_ITEM_NOT_FOUND` / `ITEM_NOT_FOUND` | The item does not exist in the specified schedule. In-memory and browser storage use `ITEM_NOT_FOUND` |
| 409 | `DUPLICATE_SECTION` / `SECTION_ALREADY_ADDED` | The section is already in the schedule. In-memory and browser storage use `SECTION_ALREADY_ADDED` |
| 409 | `VERSION_CONFLICT` | The change is based on a stale version |
| 422 | `VALIDATION_ERROR` | A required field is missing or a field value is invalid, such as an enum, color, length, or time |
| 422 | `TERM_MISMATCH` | The section and schedule belong to different terms |
| 503 | `CATALOG_UNAVAILABLE` | The catalog could not be loaded. Do not represent this as an empty list |
| 500 | `INTERNAL_ERROR` | An unexpected error occurred. Do not expose the internal stack trace to the client |
| 500 (PostgreSQL) or local error | `STORAGE_UNAVAILABLE` | Storage is inaccessible or a write failed |
| 500 (PostgreSQL) or local error | `STORAGE_CORRUPTED` | Saved data is invalid or references records that are missing from or inconsistent with the current catalog |

## 9. Acceptance scenarios

- Searching by term and adding a lecture, lab, or tutorial displays all its weekly meeting times.
- Adding the same section twice returns a conflict error. Adding a section from another term is rejected and the original schedule stays intact.
- Replacing a section, editing a note or color, and removing a section can all be saved. Multiple schedule plans can be restored after a reload.
- Overlapping classes can be saved and flagged. Back-to-back classes, disjoint date ranges, and overlaps that occur only on excluded dates do not produce false positives.
- A TBA section shows an unknown-time warning. Unchecked component pairing rules appear as unverified.
- If there is no direct link, the planner opens the Workday home page and displays the term, course code, and section. If a verified link passes URL validation, the planner opens the original link.
- Invalid external URLs are blocked. The planner never requests a CWL password or claims that registration is complete.
- A storage failure is reported, a stale update returns a version conflict, and the HTTP implementation prevents access to schedules owned by another session.

## 10. Open questions before implementation

1. Identify a stable source for real course catalog data, its update frequency, and the fields it provides. The shared conversation mentioned [UBC Course Search](https://courses.students.ubc.ca/course-search) as a starting point for research. The project has yet to verify it as a callable API.
2. Confirm whether at least one real direct section URL still works after signing in again. Until then, fall back to the Workday home page for all sections.
