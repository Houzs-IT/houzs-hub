# System API (`/api/v1/sys`)

This is how the group's other systems talk to the hub. Each system's **backend** calls it, server to server. Browsers never call it directly.

## Signing every request

Every call sends the system's API key:

```
Authorization: Bearer <key>
```

Get a key with `npm --prefix backend run key:issue -- <CODE>`. The key is printed once; store it in that system as `IT_HUB_API_KEY`.

Ticket calls also say which person is asking:

```
X-Reporter-Id: <the reporter's user id in that system>
```

A reporter only ever sees **their own tickets** and the **public** replies on them. Internal IT comments are never sent.

## Rate limit

Each system has its own limit per minute, counted across every call behind `X-Reporter-Id` (tickets and meetings):

| Calls | Limit per system per minute |
|---|---|
| Writes (`POST`, `PATCH`, ...) | 60 |
| Reads (`GET`) | 1200, since every reporter's unread badge polls through here |
| Guests (`X-Reporter-Id: guest`, public booking), reads and writes together | 30, in their own bucket, so guests never use up staff calls |

Over the limit the hub answers `429` with a `Retry-After` header (seconds). Wait and send again; with an `idempotency_key` a resend can never make a second ticket. If the hub cannot check the limit it answers `503`. The limits are `SYS_RATE_LIMITS` in `backend/src/services/sys-rate-limit.ts`. `/health`, `/page-speed`, `/ai-usage` and `/usage-costs` are not counted.

## Tickets

| Method | Path | What it does |
|---|---|---|
| POST | `/tickets` | Raises a ticket. See the fields below. |
| GET | `/tickets` | The reporter's own tickets, most recently updated first, each with an `unread` flag and `source_kind`, plus `total`. Optional: `status` (comma list), `source_kind`, `since` (ISO time; created at or after), `page`, `page_size` (up to 200). Without paging it returns the newest 200. See [Listing a system's reports](#listing-a-systems-reports). |
| GET | `/tickets/unread-count` | `{ unread }`, for a badge |
| GET | `/tickets/:code` | One ticket and its public history. Marks it as seen. |
| POST | `/tickets/:code/replies` | The reporter replies: `body`, `files`. Moves a ticket in Waiting Reporter or Done back to On Going. |
| POST | `/tickets/:code/confirm` | The reporter confirms the fix: Done becomes Closed. |
| GET | `/attachments/:id` | Downloads a file (own tickets, public history only) |

### Fields for `POST /tickets`

Send multipart form data (needed for files) or JSON.

| Field | Required? | Notes |
|---|---|---|
| `title` | Yes | |
| `reporter_name` | Yes | |
| `description` | | |
| `type` | | `bug` or `development` |
| `priority` | | `high`, `medium` or `low`. `urgent` is treated as `high`. |
| `occurred_at` | | When it happened. Defaults to now. |
| `reporter_email`, `reporter_phone`, `reporter_department` | | |
| `page_url` | | The page the reporter was on |
| `module` | | The part of the system, e.g. `Sales Order`. Up to 60 characters. Shown in Reports by module. |
| `user_agent`, `app_version` | | |
| `files` | | Up to 5 files, 10 MB each. Images, mp4, mov or pdf. |
| `source_kind` | | What raised it, e.g. `mcp_error` for an AI connector wrong-answer report. Lower-case letters, digits and `_`, up to 40. |
| `idempotency_key` | | Your own key for this report, 8 to 128 of `A-Z a-z 0-9 . _ : -`. Unique per system. |
| `meta` | | A JSON object, 8 KB at most as Postgres stores it (a space after each comma and colon). No `\u0000` and no broken Unicode; numbers must be plain and within +/-9007199254740991 (send others as text). In multipart form data send it as JSON text. Shown to IT on the ticket page, never to the reporter. Anything refused answers `400`. |

### Resending safely: `idempotency_key`

A `POST /tickets` with an `idempotency_key` the system has already used creates nothing. The hub answers `200` with the first ticket instead of `201`:

```json
{ "code": "HR-0042", "status": "open", "created_at": "2026-12-16T03:00:00.000Z", "repeated": true }
```

A key is unique per system. If it was first used for a different `X-Reporter-Id`, the hub answers `409` with an error only, no ticket details: send a new key.

Build the key from what makes the report unique, e.g. `sha256(call_id or question + person + day)`, so a retry after a timeout returns the same ticket.

### AI connector wrong-answer reports: `meta`

A system's AI connector files a ticket when staff say a number it gave is wrong. Send `type=bug`, `priority=medium`, `source_kind=mcp_error`, an `idempotency_key`, and these `meta` keys (all optional, any other key is shown under "Other"):

| Key | What |
|---|---|
| `system` | The system code or name |
| `question` | The question, already scrubbed of emails, phones, IC, bank and card numbers and tokens |
| `call_id` | The AI connector call id from that system's `mcp_calls` |
| `mcp_version` | The AI connector's version |
| `metric_id`, `metric_definition` | The metric the answer used and its definition (text, or an object with `definition_text`) |
| `mcp_value` | The number the AI gave |
| `staff_value` | The number staff see |
| `note` | Staff's own note |

```json
{ "title": "Wrong number: leave balance", "reporter_name": "Siti", "type": "bug", "priority": "medium",
  "source_kind": "mcp_error", "idempotency_key": "3f9a...c2",
  "meta": { "system": "HR", "question": "How many leave days do I have?", "call_id": "mcpl_x1",
            "metric_id": "leave.balance", "mcp_value": 12, "staff_value": 14 } }
```

Never put passwords, keys, bank account, IC or passport numbers in `meta`.

### Listing a system's reports

`GET /tickets?source_kind=mcp_error&since=2026-12-01T00:00:00Z` lists the reporter's own tickets of that kind. Sent with `X-Reporter-Id: system`, it lists every reporter's tickets of that kind **in the calling system only**, each with its `meta`. A system never sees another system's tickets.

### Ticket statuses

| Status value | Shown as |
|---|---|
| `open` | Open |
| `in_progress` | On Going |
| `on_hold` | On Hold |
| `testing` | Testing |
| `waiting_reporter` | Waiting Reporter |
| `resolved` | Done |
| `closed` | Closed |
| `rejected` | Rejected |

Done tickets close themselves after 7 days.

## Health report: `POST /health`

Each system sends its own health report every 5 minutes. Do **not** send `X-Reporter-Id` with it.

- The System health page shows the newest report in that system's tab.
- The page warns when no report has arrived for 15 minutes.
- Reports are kept for 7 days.
- The body is JSON, 64 KB at most. Only `ok` is required. Unknown fields are dropped.

The shape is the one Theconts ERP's `GET /api/system/health` already returns (`measureHealth` in Conts-ERP `functions/_lib/systemHealth.ts`, sent by its cron worker's `hubHealthReport`):

```json
{
  "ok": true,
  "time": "2026-10-21T04:00:00Z",
  "published_at": "2026-10-20T09:12:00Z",
  "db": { "ok": true, "latency_ms": 19 },
  "r2": { "bound": true, "ok": true, "latency_ms": 40 },
  "counts": { "users_active": 12, "audit_24h": 140, "last_event_at": "2026-10-21T03:58:00Z" },
  "checks": [
    { "key": "email", "label": "Email", "value": "Set", "status": "ok", "summary": "52 sent in 7 days", "detail": "optional longer note" }
  ],
  "problems": [
    { "at": "2026-10-21T02:10:00Z", "what": "A guest message could not be sent", "where": "Unit 12-3", "error": "Refused (429)" }
  ]
}
```

- `ok: false` means something needs attention.
- A check's `status` is `ok`, `warning`, `critical` or `off`.
- `published_at` is when the running version was released.
- `storage` may be sent instead of `r2`.
- **Never** include a password, key, or personal data beyond what the system's own health page already shows.

The hub answers `201 { ok: true }`, or `401` for a wrong key.

**Alerts**: a problem is a system going down (two failed checks in a row), a stuck database, a report that stopped for 15 minutes, or two reports in a row with a failed database, failed storage or the same `critical` check. A `critical` check about money or lost work (`payment`, `payout`, `money`, `lost` or `unsaved` in its `key`) or a refused key counts at its first report. So does trouble the staff's browsers measured: many server errors, or pages that stop opening for several people.

- Every problem that starts and every one that is fixed goes to the hub notifications of people with Edit system health, or of those with See system health when nobody active has Edit.
- A `warning` is told once when it is a day old, or at once when it is about money or lost work. A short quiet spell does not start its day again. It is not told as fixed while the same check is red or its report has stopped. One whose `summary` starts with "Could not be checked" (or read, or measured) waits the day, whatever its key. Every open warning is named in the daily summary.
- When `RESEND_API_KEY` is set, `HEALTH_ALERT_TO` gets one email for each new problem, and for the same one again after 6 hours at the earliest.
- When a report is older than 15 minutes, its lights say "not measured" instead of keeping their last colour.
- `detail` is cut at 2000 characters, `summary` at 200.

## Health details: `POST /health/details`

The lists behind the report, so IT reads them in the hub. Only Houzs ERP sends them so far. Send them after the report, every 5 minutes, with the same key and without `X-Reporter-Id`. A system must carry on when the hub answers `400` or `404`: that hub is older.

- Only the newest message is kept. 256 KB at most, 100 rows a section (500 for `transfer_items`, 200 for `slow_server`), 300 characters a text. Unknown sections and fields are dropped.
- Every section has `status` (`ok`, `warning`, `critical`, `off` = not set up, `not_measured`), `summary`, `read_at`, the true `total` and its `rows`.
- **Never** send a name, email address, phone number, amount, password or key. A person is a staff number, an address is shortened.

| Section | A row |
|---|---|
| `jobs` | `name`, `status`, `note`, `last_at`, `last_good_at` |
| `transfers` | `key`, `label`, `status`, `note`, `handled_by`, `can_close`, `open`, `waiting`, `oldest_waiting_min`, `failed`, `refused`, `older`, `last_good_at` |
| `transfer_items` | `transfer` (the key above), `what`, `status`, `reason`, `at` |
| `errors` | `kind`, `place`, `message`, `count`, `people`, `last_at` |
| `backups` | `name`, `status`, `note`, `last_at` |
| `database` | `name`, `status`, `value`, `note`, `read_at` |
| `services` | `name`, `status`, `value`, `note`, `last_at` |
| `sign_ins` | `who`, `kind`, `count`, `last_at` |
| `slow_server` | `view` (such as `Slowest`), `period`, `name`, `company`, `count`, `usual_ms`, `slow_ms` (1 in 20 is slower), `very_slow_ms` (1 in 100), `worst_ms`, `total_s`, `slow_share`, `database_ms`, `database_trips`, `failed`. The page offers each `view` and `period` as its own list |
| `memory_hours` | `from` (the start of the hour), `status`, `free_percent` (the least), `overflow_percent`, `load`, `connections`, `note` |

**Mark as dealt with**: the hub never calls a system. What a person pressed comes back in the answer:

```json
{ "ok": true, "requests": [{ "id": 12, "transfer": "email_outbox", "through": "2026-10-21T04:00:00.000Z", "asked_by": "Demo Admin" }] }
```

Close only what failed up to `through`, keep `asked_by` beside it, and answer with `POST /health/details/results`:

```json
{ "results": [{ "id": 12, "ok": true, "closed": 143, "error": null }] }
```

- The same request comes again until it is answered, for 30 minutes. A system must recognise an `id` it has already done and repeat the same answer.
- The hub offers only the transfers in `IT_TRANSFERS` (`backend/src/services/health/close-requests.ts`), and the system must refuse the others itself as well. Customer payments and clock records are never closed from the hub.

## Page speed: `POST /page-speed`

A system passes on how long its pages took to open for one signed-in person. The System health page shows the sums under **Slow pages**. Do **not** send `X-Reporter-Id` with it.

```json
{ "person": { "key": "123", "name": "Test Person" },
  "rows": [{ "page": "/orders/:id", "device": "desktop", "n": 3, "total_ms": 5200, "worst_ms": 3100, "slow_n": 1, "stuck_n": 0 }] }
```

- `person` comes from the system's own session: `key` is its user id as text (60 characters at most), `name` the display name (80 at most). No email or phone number.
- `page` is a pattern (ids and codes replaced by `:id` or `:code`, never a query string), 1 to 120 characters, starting with `/` or `phone:`. `device` is `phone` or `desktop`.
- The five numbers are whole, 0 or more: times opened, total and worst milliseconds, opens over 3 seconds, opens over 15 seconds.
- 64 KB and 100 rows at most. A row that does not fit these rules is dropped, and so are unknown fields.
- The hub **adds** what it gets, so **never retry** a send: it would count twice.
- Kept for 30 days.
- A row may carry `parts`, where the time went, for "Where the time went": `server_ms`, `network_ms` and `code_ms` over all openings of the row, then `slow_ms`, `slow_server_ms`, `slow_network_ms` and `slow_code_ms` over the openings above 3 seconds. All seven are whole and 0 or more. The three may not add up to more than `total_ms` (or `slow_ms`); what is missing shows as "Other". Parts that do not fit are dropped without refusing the row.
- `requests` is optional: the requests behind those pages, for the lights on System health and the "Waited for" line. `rows` may then be empty.

```json
{ "requests": { "n": 240, "over_1500": 9, "over_2000": 4, "failed_n": 1,
    "slow": [{ "page": "/orders/:id", "device": "desktop", "path": "/api/orders/:id", "slow_n": 2, "failed_n": 0, "worst_ms": 5100 }] } }
```

- `n` counts every request, `over_1500` and `over_2000` those over 1.5 and 2 seconds, `failed_n` those answered with 500 or more. `slow` lists at most 50 that took 3 seconds or more or failed; `path` is a pattern like `page`.
- `requests` that do not fit are dropped without refusing the rows.

The hub answers `201 { ok: true }`, `401` for a wrong key, or `400` without a person key and a list of rows.

## AI usage: `POST /ai-usage`

A system sends its own estimate of daily AI cost, per company and per module.

- Limits: 256 KB, 40 days, 500 rows per day.
- Each day sent **replaces** that day for the sender, so re-sending the last week is safe.
- A company the sender may report for is counted for that system: today only Houzs ERP (`HC`) for `2990`. Any other company is counted for the sender.

```json
{ "vendor": "Anthropic",
  "days": [{ "day": "2026-10-27",
             "rows": [{ "company": "HOUZS", "module": "scan_so", "usd": 1.23, "calls": 40 }] }] }
```

## Usage costs: `POST /usage-costs`

A system sends a vendor's **real** cost per company for whole months. Houzs Connect sends Meta's WhatsApp charges this way.

- Limits: 64 KB, 13 months, 100 rows per month.
- Each month sent **replaces** that month for the sender, so re-sending the current month every day is safe.
- IT picks which system each company belongs to once, on the Overview page. A `code` that is a billing system is picked automatically when Houzs Connect sends it, or when it is a system the sender reports for. Anything else waits for IT to pick.

```json
{ "vendor": "Meta (WhatsApp Business)", "currency": "MYR",
  "months": [{ "month": "2026-11",
               "rows": [{ "id": "<company id>", "name": "Hookka", "code": null, "cost": 47.1 }] }] }
```

## Meetings

Meeting rooms also live under `/api/v1/sys/meetings/*`. See [meeting-rooms.md](meeting-rooms.md).
