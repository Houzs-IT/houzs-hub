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

## Tickets

| Method | Path | What it does |
|---|---|---|
| POST | `/tickets` | Raises a ticket. See the fields below. |
| GET | `/tickets` | The reporter's own tickets, most recently updated first, each with an `unread` flag, plus `total`. Optional: `status` (comma list), `page`, `page_size` (up to 200). Without paging it returns the newest 200. |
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

**Alert emails** (only when `RESEND_API_KEY` is set): the hub emails `HEALTH_ALERT_TO` when a system goes down (two failed checks in a row), stops sending reports, or sends a report with a failed database, failed storage or a `critical` check. Warnings send no email.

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
