# Workday Course Export Script

English | [中文](./README.zh.md)

## When a large query stops at 2,000 results

If a file shows `stopReason: "no-new-results"` and `capturedSectionCount: 2000` even though the expected count is higher, three consecutive batches produced no new cards after scrolling. A course parsing `issues` entry does not cause this stop. Workday appears to cap the results loaded for a single large query. Increasing `--max-batches` alone does not resolve this.

Without `--subjects` or `--limit`, the script automatically splits queries with more than 1,500 results by Course Subject. It enumerates all subject options for the selected campus, queries each group, merges and deduplicates results by Workday Section reference, and checks the final count against the original unfiltered total. Use `--limit` alone to do a quick check using ordinary scrolling.

The output records each group's `subject`, `expectedSectionCount`, `capturedSectionCount`, and `stopReason` under `partitions`. If a group is incomplete, the script stops with `subject-incomplete` and keeps its checkpoint. If the total still differs after all subjects are processed, the reason is `subject-count-mismatch`. An export is marked complete only if every group succeeds and the merged count matches the original total. A very large subject or a page load failure can still leave the export incomplete. Check the affected group for details.

Subject names can repeat. The script distinguishes them by their option IDs and stores each `subjectReference` in the output. Verification on the shared Workday page covered enumeration of all 374 Vancouver subject options, switching to a computer science subject with 299 results, and recognition of the `0 item(s)` state for subjects with no offerings. A fresh local export is still needed to verify collection of all 7,604 results.

Rerunning the script creates a new file and preserves previous exports. Checkpoints retain collected data. Automatic resume from an older file is currently unavailable. Review notices such as `TIME_UNSPECIFIED` and `MEETING_REVIEW_REQUIRED` before importing.

The [export script](./export.mjs) uses Playwright to sign in to UBC Workday in a visible local browser and export course listings in batches to JSON by campus, term, and academic level. It runs locally. The website does not use it as a background sync service or receive Workday sign-in status from it.

## Running the script

Install project dependencies with `npm ci`. On Windows, the script uses your installed Microsoft Edge by default. If Edge is unavailable, pass `--browser chrome` or run `npx playwright install chromium` and pass `--browser chromium`.

Run this command in PowerShell.

```powershell
npm.cmd run export:workday -- --campus UBC-V
```

`--term` defaults to `auto`. After you sign in and complete MFA once, the script opens the categories under `Start Date within` and navigates their Academic Year menus. Under `Current Periods`, it exports every selectable term and session in the current academic year for the selected campus. Under `Future Periods`, it takes the first two academic years in page order, one each for UBC-O and UBC-V. It then filters by campus and exports only the first selectable term in each matching academic year. It exports each campus and term combination once if that combination appears in both categories.

Automatic mode accepts `--campus UBC-V`, `--campus UBC-O`, and `--campus all`. Use `all` to export both campuses in a single sign-in session. The script exports each campus and term in sequence to a separate `<campus>-<termSlug>-<timestamp>.json` file. If an export fails or is incomplete, it continues with the remaining combinations and summarizes their statuses, captured counts, and output paths at the end. The exit code is 1 if any export fails, or 2 if at least one export is incomplete and none fail.

With the default `--login manual`, sign in and complete MFA yourself on the UBC page that opens. The script continues when it detects that sign-in succeeded. You do not need to send your credentials to anyone.

To have the script enter your username and password, run the following command.

```powershell
npm.cmd run export:workday -- --term "2026-27 Winter Term 1" --campus UBC-V --login cwl
```

`--login cwl` first reads `credentials.local.json` beside the script and uses the strings you enter there.

```json
{
  "username": "your CWL username",
  "password": "your CWL password"
}
```

Git ignores this local file. The script only prompts for fields that are missing or empty, or for both if the file is missing. Password input is hidden. After cloning the project again, copy [`credentials.example.json`](./credentials.example.json) to `credentials.local.json` and fill it in. Escape double quotes and backslashes in JSON strings as `\"` and `\\`, respectively. The script preserves leading and trailing spaces in passwords. The file stores credentials in plaintext, so keep it private and out of commits. Runtime errors do not print its contents.

The script fills and submits credentials only when the page origin is exactly `https://authentication.ubc.ca`. Complete MFA, CAPTCHAs, and any additional confirmation yourself in the browser. The script never approves MFA, retries passwords, prints credentials, or saves browser cookies, authentication state, screenshots, or full page HTML. Each run creates a new temporary browser context and closes it when the run ends. The default `--login manual` mode leaves the local credentials file unread.

If automatic entry fails, the script identifies the step that failed, such as entering the username, entering the password, or clicking Login. It omits raw Playwright errors that may contain credentials. The browser stays open so you can finish signing in and complete MFA on the official page. The script waits up to 10 minutes and resumes when sign-in succeeds. Check the official page for any actual account error, since an automatic entry failure alone does not tell you whether UBC rejected the password.

Use `--term "<term name>"` to export one term. Enter the full name displayed in Workday and pass either `--campus UBC-V` or `--campus UBC-O` to supply the campus suffix. The script searches for the full name, such as `2026-27 Winter Term 1 (UBC-V)`, and reads the date range from the selected option. It stops if there is no unique match. `--output` is available only when you explicitly select a single term.

The default `--level all` selects Undergraduate and Graduate. You can select a single level with `--level Undergraduate`, `--level Graduate`, or `--level "Academic Level Not Applicable"`. The script confirms each requested level selection. Export completeness is relative to the results your account can see with the active filters.

Use `--subjects` to search for and export specific subjects in the Course Subject selector.

```powershell
npm.cmd run export:workday -- --campus UBC-V --subjects "CPSC_V,MATH_V,STAT_V"
```

Separate subject codes with commas. The script trims spaces, converts codes to uppercase, and removes duplicates. When selecting one campus, use its `_V` or `_O` suffix as appropriate. With `--campus all` in automatic mode, each term only includes specified subjects for that campus. The script skips any campus with no specified subjects. When every requested subject is complete, the export uses the merged, deduplicated section count as the expected total for its completeness check.

Try a small export first.

```powershell
npm.cmd run export:workday -- --term "2026-27 Winter Term 1" --campus UBC-V --limit 50
```

`--limit` stops after a page load batch, so it may return more than the number you specify. If the output contains fewer results than the page total, the script marks it incomplete and exits with code 2. By default there is no result limit, and the script processes up to 1,000 batches. Use `--max-batches` to change that cap.

## Output

By default, the script writes to `data/workday-exports/<campus>-<termSlug>-<timestamp>.json` in the project. For example, `2026-27 Winter Term 1` becomes `2026-27-Winter-Term-1` in the filename. Git ignores the output directory.

On the default path, the script retains two exports per campus and term. It writes the new file atomically before cleaning up older exports. It removes only the oldest excess files in that group and their checkpoints, and only when `complete: true`. Other campuses, other terms, and older filenames without a term are excluded from cleanup. With a custom `--output` path, the script refuses to overwrite an existing file and skips directory scanning and cleanup.

Subject-filtered exports use `<campus>-<termSlug>-<timestamp>-subjects.json` by default and preserve all existing exports. To import a complete subject-filtered export, specify its file with `import:workday -- --file <path>`. This replaces the existing section data for that campus and term.

The JSON includes these fields.

- `selection` records the actual campus, term, academic level, and date range. Subject-filtered exports also include `subjects`.
- `expectedSectionCount` and `capturedSectionCount` record the displayed total and the deduplicated count collected.
- `complete` indicates that counts match and every record was converted to a Section. It applies to the selected term, campus, and level, and does not guarantee that fields such as instructor names are populated.
- `captureComplete` records whether the raw record count matches the page total.
- `catalog` contains `terms`, `courses`, and `sections` in the project's existing data model.
- `rawSections` preserves the original course cards, including offering status, enrollment counts, and the original meeting-time text, for review and future parsing.
- `issues` records unknown times, parsing failures, variations in topic titles for the same course, and variable credit values.

The script saves a `filename.json.partial.json` checkpoint every five batches and before exiting. It removes the current run's checkpoint after writing a complete export, including when a custom output path is used. An incomplete or failed run preserves any checkpoint already written and skips cleanup. The script writes to a temporary file and then renames it. Network interruptions, changes to the page structure or total count, and missing results all prevent an export from being marked complete. Errors normally exit with code 1.

Unknown meeting times are marked TBA, which does not imply asynchronous delivery. Discussion sections currently map to `TUTORIAL`, with the original text kept in `rawSections.summary`. The script does not yet collect instructors, holiday cancellations, component pairing rules, or prerequisites from detail pages. Unsupported meeting patterns retain their source text and generate an issue. When a title or credit value varies by section, the script keeps the raw records and flags the variation. Courses with variable credits use `null` for `Course.credits`. Direct Workday links currently remain `null`. The script does not construct or persist URLs containing `reloadToken`.

This step only creates export files. The app's sample catalog and database stay as they are, and course registration remains in Workday. Review `complete` and `issues` before deciding which data to import.

## Verification

DOM selectors and incremental loading from 50 to 100 items were checked on a shared, signed-in Workday page. Unit tests cover parsing, data model compatibility, count checks, and argument validation. Verify CWL sign-in, MFA, and full catalog collection by running the script in a fresh browser on your machine. Changes to UBC's pages may require selector updates.

See [Playwright locators](https://playwright.dev/docs/locators) and [Playwright's guidance on sensitive authentication state](https://playwright.dev/docs/auth).
