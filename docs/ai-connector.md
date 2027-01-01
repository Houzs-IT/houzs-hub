# AI Connector (MCP)

The AI Connector lets IT staff ask **Claude or ChatGPT** questions about the hub ("which tickets are overdue?", "what do I need to look at today?"), signed in as themselves.

- **Connector URL:** `https://support.houzscentury.com/api/mcp`
- **Admin page:** Admin > **AI Connector** in the portal. Holders of **Manage users** approve people, see every lookup and disconnect anyone.
- **What it can do:** read almost anything the person can already see in the portal, plus the changes an admin has switched on, each confirmed by the person. Ask `list_write_actions` for the list as it is now.

It also prepares a **morning brief** and **urgent alerts** in the hub, builds a **group monthly report** from the other systems, and answers **"how do I...?"** questions about the hub.

## Contents

1. [How it stays safe](#how-it-stays-safe)
2. [Read tools](#read-tools)
3. [Write actions](#write-actions)
4. [Help tools ("how do I...?")](#help-tools-how-do-i)
5. [Limits, caching and speed](#limits-caching-and-speed)
6. [Morning briefs and urgent alerts](#morning-briefs-and-urgent-alerts)
7. [Group monthly report](#group-monthly-report)
8. [Where the code lives](#where-the-code-lives)
9. [Not yet tested live](#not-yet-tested-live)

## How it stays safe

**Sign-in.** OAuth 2.1 with dynamic client registration, PKCE S256 and rotating refresh tokens (`backend/src/routes/mcp/connector/`). Discovery is at `/.well-known/oauth-*` (`run_worker_first` in `wrangler.toml`).

**Reads only, by design.** A tool call re-enters the app in-process as a plain GET request. `backend/src/middleware/dev-auth.ts` accepts a connector token (`hbmcp_...`) **only** together with the per-isolate `x-hub-mcp-inner` header, and **only** for GET/HEAD. The route then runs as the real person, with their own roles and permissions. So the AI can never see more than the person could in the portal.

**Never readable:** sign-in, the system-key API (`/api/v1/sys`), attachments, the maintenance switch and live streams. Fields that look like credentials are removed from replies.

**Permissions.** The connector adds no permission rules of its own. Each part reads as the person; a part they can't read answers "You do not have access to X in the hub." The tool list is also filtered per person (`TOOL_NEEDS` in `mcp/visibility.ts` mirrors the routes' guards):

- Ticket tools need **IT tickets** (`it`).
- `health_summary` needs `health_view` or `health_edit`; `billing_summary` needs `billing_view` or `billing_edit`.
- `data_gaps` needs any of `it`, billing view/edit, or accounts view/edit.
- `daily_brief`, `meetings_today`, `free_rooms`, `my_ai_approvals`, `whoami`, `list_modules`, `list_endpoints`, `erp_get`, `metric_definition`, `report_wrong_answer` and the help tools are for everyone (their parts refuse on their own).

A hidden tool called directly answers "You do not have access to this in the hub (... needs the "IT tickets" permission)".

## Read tools

Ordered fastest first. "Reads" is the hub endpoint the tool calls as the person, so that route's `need(...)` permission applies.

| Tool | Reads | Answers |
| --- | --- | --- |
| `ticket_summary {period?, from?, to?, system?}` | `/dev/tickets/report` + `/dev/tickets/stats` + `/dev/tickets/flow` (this period and the previous one) | Open now by status / system / assignee, new vs resolved in the range by system and person beside the previous period, median time to resolve, oldest open, every high-priority open ticket |
| `billing_summary {month?, system?}` | `/dev/billing` | One month by system and service: paid on the cards (RM), billed, and fixed plans, never added together, against the month before; card lines matched to nothing. Same rules as the System billing page |
| `health_summary` | `/dev/health` | Systems down (since when) or slow (over 2000 ms, as on the System health page), stuck database connections, 24 h uptime, systems whose own reports show problems |
| `search {query}` / `fetch {id}` | `/dev/tickets?q=` / `/dev/tickets/:code` | The shape ChatGPT requires. `search` gives the 10 best matches and says how many there are in all. Every tool that takes a ticket code reads `hc-42` as `HC-0042`. `id` is the ticket code. `fetch` is also the ticket lookup: status, assignee, whole history |
| `tickets_overdue {system?}` | `/dev/tickets/report?range=this` | Tickets past SLA by system / assignee / priority, most overdue first; every high-priority ticket nobody is assigned to |
| `ticket_digest {period?, from?, to?, system?, limit?}` | `/dev/tickets/digest` (this period and the previous one) | Tickets raised in the period, grouped by system: subject, short summary, latest comment (internal ones marked), status, assignee |
| `data_gaps {system?}` | `/dev/tickets/report`, `/dev/billing`, `/dev/accounts` | Missing data: tickets with no assignee or module; charges with no amount, card, system, account or check date, or not confirmed; accounts with no main owner, IT access or bills-to |
| `tickets_today {system?, olderThanDays?}` | `/dev/tickets/report?range=this` | Opened and resolved today, by system and category, with titles; still open; urgent; how many are past SLA; open longer than `olderThanDays` (default 3; `overdueDays` is the old name and still works) |
| `open_tickets {status?, priority?, system?, type?, assignee?, olderThanDays?}` | `/dev/tickets` (oldest first, 200) | Counts by status / priority / system / age / assignee, and the 10 oldest |
| `my_tickets` | `/dev/tickets?assignee=me&status=active` | My active tickets, most urgent first |
| `meetings_today {date?}` | `/meetings/mine` + `/meetings/calendar` | My meetings that day, and every room booking with the room's name |
| `free_rooms {date?, from?, to?, seats?}` | `/meetings/rooms/free` | The rooms that can be booked that day and when, or at one exact time, and why the others cannot |
| `daily_brief` | My tickets, unassigned high-priority tickets, `/meetings/mine`, unread `/dev/notifications` | Everything that is mine today |
| `export_excel {list: "tickets", status?, priority?, system?, type?, assignee?, q?, from?, to?, fields?, part?}` | `/dev/tickets`, 200 at a time | The `.xlsx` file itself in the reply (no link). Up to 5,000 rows (`truncated` says if there were more) |
| `get_document {number, attachments?}` | `/dev/tickets/:code`, as the person | The ticket and its conversation, and a list of its attachments (name, type, size, fileId); no file bytes |
| `get_file {id, part?}` | `/dev/tickets/:code` again as the person, then `/dev/attachments/:id` only if the file is on that ticket | One attachment as the file itself: an image as image content, anything else as an embedded resource with a blob. No link |
| `metric_definition {id?, question?}` | Nothing (the list is in `mcp/metrics.ts`) | What a number in the answers means, how it is counted, where it is read from and who looks after it. A number not in the list is "not defined", never worked out |
| `report_wrong_answer {question, ai_answer, person_sees, where?, metric_id?, tool?}` | Files one IT ticket (`source_kind` `mcp_error`) in the person's name | For everyone. The same report on the same day gives the same ticket back; at most 20 a day. Emails, passwords, keys and long numbers are left out |
| `whoami`, `list_modules`, `list_endpoints`, `erp_get {path, query?, fields?, all_pages?}` | Any readable GET | The general-purpose path. `fields` keeps only the named keys; replies are cut at 100,000 characters. `all_pages` reads query `page` 1, 2, 3... (each page as the person) and joins up to 5,000 rows in one lookup, cut at a whole row (`backend/src/services/mcp/all-pages.ts`) |

### What "overdue" means

Tickets have **no due date**. Overdue means **past SLA** in every tool:

- **`tickets_overdue`** uses the Reports page's **SLA**: high priority 24 hours, medium 3 days, low 7 days, from submitted to done, not counting time in Waiting Reporter. Imported tickets never count. The targets are `SLA_HOURS` in `frontend/src/lib/labels.ts`; the backend keeps a copy, and a test fails if the two drift apart.
- **`tickets_today`** gives the same past-SLA count. Its `openOverNDays`, and `olderThanDays` in `open_tickets`, are age only.

### Arguments a tool does not know

A call with an argument the tool does not declare is refused by name, with the list of those it takes (`tool-arguments.ts`). Nothing is read or changed. Second names the tools have always read (`q` for `query`, `id` for a ticket's `code`) are declared there too.

### The `period` argument

Used by every period-type tool: a month as `YYYY-MM`, or `today | week | last_week | month | last_month | quarter | year | custom`.

- `custom` needs `from` and `to`, at most 366 days apart.
- Days are Malaysia days, inclusive. Weeks start on Monday.
- `period` with `from` / `to` is refused unless it is `custom`, instead of one of them being passed over.
- The "previous period" is the same span one unit earlier (yesterday; last week to the same weekday; last month to the same day, capped at month end). For `custom`, it is the same number of days just before; days still to come are left out of both.
- `ticket_summary` counts exactly the days asked for, up to 12 months back, from `GET /api/v1/dev/tickets/flow` (`from`, `to` as ISO times, needs `it`).

### `GET /api/v1/dev/tickets/digest`

Added for `ticket_digest`. Read-only, needs `it` like every `/tickets/*` route. Query: `from`, `to` (ISO times, at most 400 days apart), `system`, `limit`. Returns tickets raised in that window, newest first, up to 200, each with its description and latest non-empty comment cut to 400 characters. Internal comments are included and marked, exactly as on the ticket page.

### Things the connector can't answer

The hub has **no asset or device register** and stores **no expiry or renewal dates** for domains, licences, SSL or subscriptions (System billing only has a monthly / yearly cycle). So there is no "what expires soon" tool, and `data_gaps` says it can't check for missing expiry dates.

### Ready-made prompts

The AI app shows these as suggested questions (`prompts/list`). A prompt only shows when the person can use its first tool.

`daily-brief` ("What do I need to look at today?"), `it_morning_triage {system?}`, `my_tickets_review`, `it_manager_weekly`, `how_do_i`, `explain_this_error`, `my_first_week`, plus three more general ones.

### Structured output and links

- The thirteen summary tools (`ticket_summary`, `tickets_today`, `daily_brief`, `open_tickets`, `my_tickets`, `meetings_today`, `my_ai_approvals`, `free_rooms`, `health_summary`, `billing_summary`, `tickets_overdue`, `ticket_digest`, `data_gaps`) also return `structuredContent` (the same JSON as the text) and declare an `outputSchema`.
- Every summary answer has a `hubLink` to its portal page, and every row with a ticket `code` gets a `url` to `/tickets/:code`.

### Common questions and the tool that answers them

| Question | Tool |
| --- | --- |
| What problems came in today, and from which system? | `tickets_today` |
| Which tickets are overdue or urgent? Which are mine? | `tickets_overdue`, `tickets_today`, `open_tickets {olderThanDays}`, `my_tickets` |
| How is this number counted? | `metric_definition` |
| The AI's number is wrong. | `report_wrong_answer` |
| What meetings or room bookings are there today? | `meetings_today` |
| Which meeting room is free? | `free_rooms` |
| Book a room with people, by their names | `propose_meeting_booking {title, start, end, room, attendees}`: a name that fits several is asked back |
| Has my request been approved? | `my_ai_approvals` |
| What did our systems cost last month? | `billing_summary {month: "last_month"}` |
| What do I need to look at today? | `daily_brief` |
| Export tickets to Excel | `export_excel {list: "tickets", ...}` |
| Export vendor invoices, charges or account owners to Excel | `export_excel {list: "invoices", from?, to?}`, `{list: "charges"}`, `{list: "accounts"}` (needs that page's own permission) |
| What have recent IT tickets been about? | `ticket_digest {period: "week"}` |
| Where does ticket HC-0042 stand, and who has it? | `fetch {id: "HC-0042"}` |
| Which domains / licences / SSL expire soon? | Not available (no expiry dates stored) |
| What data is missing? | `data_gaps` |
| How many tickets this quarter vs last? | `ticket_summary {period: "quarter"}`, `ticket_digest {period: "quarter"}` |

## Write actions

Every change goes through the route the hub's own page uses, as the person. The full list is `backend/src/services/mcp/write-catalog.ts`; `list_write_actions` gives what one person may do right now, so this page does not repeat it. One switch per module:

- **Tickets:** Log tickets, comment, pick up, change status, priority, type or assignee, reorder the Board.
- **Ticket notifications:** Mark ticket notifications as read.
- **My account:** Change the person's own display name.
- **Users:** Change a user's display name.
- **System health:** Run health checks and add or change checked systems.
- **Account ownership register:** Add and change accounts in the Account ownership register.
- **System billing:** Charges, payment cards, statement lines, vendor invoices and cost settings.
- **Meetings:** Book, change, start, end and cancel meetings, Meet links and guest booking links.
- **Meeting rooms:** Add meeting rooms and change their settings.

Never offered, whatever the switches say: sign-in and passwords, roles and permissions, switching a user account on or off, and anything that deletes or archives. High-risk actions (system billing, cancelling a meeting, changing a user's display name) are only carried out after the person clicks Approve in the hub; `my_ai_approvals` tells what became of them.

The ticket actions people use most:

| Tool | Calls | Sends |
| --- | --- | --- |
| `propose_ticket {system, title, description?, priority?, type?, reporterName?}` | `POST /api/v1/dev/tickets` (the New ticket dialog) | `system_code, title, description, type, priority, reporter_name` (reporter defaults to the person) |
| `propose_ticket_comment {code, body, visibility?, status?, assignee?, priority?, type?, module?}` | `POST /api/v1/dev/tickets/:code/comments` | `body, visibility`. **Internal by default**; a public comment (the reporter sees it) is flagged in the summary. The ticket changes sent with it are saved in the same transaction. No files |
| `propose_ticket_update {code, status?, assignee?, priority?, type?, module?}` | `PATCH /api/v1/dev/tickets/:code` | `assignee_id` (me / none / name / id) and/or `status` (including `closed`), `priority`, `type`, `module`: any of them in one card |

All three need the **IT tickets** permission, checked by the route itself.

### How an action runs

1. **Propose.** `propose_*` checks the input and stores **one** pending action (single use, valid 10 minutes, tied to the same token and person). Nothing else is written.
2. **Show.** The AI shows the person a summary.
   Values are checked here too, before the person is asked (`services/mcp/write-catalog.ts` for each field, `services/mcp/write-values.ts` for the room, person, system or charge it names): a value the hub would refuse or quietly drop is refused with the reason.
3. **Confirm.** `confirm_action` then checks, in order: the main switch, the action's own switch, a single-use claim on the pending action (`UPDATE ... RETURNING`), a stale check (updates only), and the write fence. Then it makes **one** in-process call to the hub's own route, as the person.
4. `cancel_action` drops a pending action.
5. **Again.** A second yes from the same person in the same AI app runs nothing: it gets the stored answer of the first (done, refused, not known, cancelled or lapsed). Anyone else gets the same reply as for a confirmation that does not exist.
6. **Not known.** If the hub answers with an error after the change was sent, the reply says it is not known whether it was saved and to check the record first. The audit log keeps an `ai_outcome_unknown` row.

### The write fence

`devAuth.ts` lets a connector token make a non-GET request **only** when `takeConfirmedAction` allows it. `confirm_action` arms exactly one method and path for that token, for 30 seconds, one use. The path and body must match an action in the write catalog. Everything the catalog marks as excluded stays unreachable.

### Stale check

A proposal remembers the values its summary showed. On confirm, the record is read again and the change is refused (`409`) if any of them moved in between.

### Switches

AI Connector page, top cards (layout: [ai-connector-page-spec.md](ai-connector-page-spec.md)): "Allow AI actions" (the main switch, `actions_enabled`), then "AI write actions" with one switch per module and the high-risk switch. **All are off until an admin turns them on.** A missing row or unreadable table counts as off. Only holders of **Manage users** can change them (`POST /api/v1/ai-connector/admin/actions {key, enabled}`); a connector token can never reach that route. **Turn all on** / **Turn all off** beside the main switch (`POST /api/v1/ai-connector/admin/actions/all {enabled, expected}`) sets the main switch, every module switch and the high-risk switch. `expected` is the list of switches the confirm dialog showed; if the switches the server would change differ, it changes nothing and answers `409`, and the page reloads and asks again. Same permission, same refusal of connector tokens; it is excluded from the write catalog. For both routes, each switch that changes gets an `ai_action_switch` row in the Audit trail (who, before, after), written in the **same SQL statement** as the switch, so a failed audit write leaves the switches unchanged. Switches already in place write nothing. Missing switch rows are first seeded as off (which they already mean) so the statement can lock them. Every write under `/api/v1/ai-connector/admin/` must come from the hub's own page (`Sec-Fetch-Site: same-origin`, or else an `Origin` equal to the hub's). The person's yes, their own permissions, and Approve for high-risk actions stay as they are. There is no daily limit on confirmed actions; the per-minute limit below still counts every tool call. "Change history" on the same page reads those rows, newest first (`GET /api/v1/ai-connector/admin/switch-history?page=`, 25 a page, same permission, connector tokens refused).

Write tools only appear in the AI app while the main switch and their own switch are on and the person has `it`. A switched-off action names the switch as the page shows it, and who may turn it on.

### Audit trail

- Every propose, confirm and cancel is a row in `mcp_calls`. It records the action and ticket code, never the comment or description text. Confirms note `done` or `refused <status>`. These show in the admin lookups list.
- The ticket route writes the ticket's own timeline (`ticket_events`: created / comment / assign / status, by the person), the same as a portal action.
- The pending row keeps the outcome; its content is blanked once it ran or was cancelled.

## Help tools ("how do I...?")

These answer questions about **using the hub**, without reading any hub data. Same design as the Houzs and Hookka connectors.

| Tool | What it does |
| --- | --- |
| `how_to {question \| topic}` | Step-by-step guide for a task |
| `module_overview {module?}` | What a part of the hub is for |
| `glossary {term?}` | Meaning of a hub term |
| `explain_error {text}` | What an error message means and what to do |
| `onboarding {role?}` | First-week guide for `it-staff`, `it-manager`, `admin` or `finance` |
| `explain_screen {path \| labels}` | What is on a page: its parts, buttons and tabs |
| `where_is {thing}` | Which page and button to use |
| `show_me {guide_id + step \| path + label \| label}` | A screenshot of the page with the button to press boxed in red |

Everyone can use them. Each answer's `canDo` / `canOpen` / `canUse` follows the person's own permissions (`PAGE_GATES` in `mcp/howto/types.ts`, which mirrors `Layout.tsx` and each route's `need(...)`).

**Guides** (`mcp/howto/guides-tickets.ts`, `mcp/howto/guides-hub.ts`) cover each task fully: purpose, who can do it, fields, click-by-click steps, checks, result, warnings, undo, common mistakes, an example and what to do next. There are also two end-to-end flows: a ticket from report to closed, and a new IT staff member's setup. Every business rule cites the code that enforces it.

**Screen map** (`mcp/howto/screens.ts`): every portal page with its parts, buttons, tabs and the permission each button needs.

**`?highlight=<label>` links.** Guides link to portal pages with `?highlight=`. `frontend/src/components/HighlightFromUrl.tsx` (with `lib/highlight-match.ts`, mounted in `Layout.tsx`) finds the visible element with that label (retrying for about 3 s), scrolls to it, outlines it in gold for about 6 s, then removes the parameter. It never clicks or edits anything.

**Unanswered questions.** A question no guide, term, screen or error can answer is logged in `mcp_calls` with note `no-guide`, with emails and long numbers removed and cut to 80 characters. Admin > AI Connector lists them under "Questions with no guide yet", most asked first. No names are kept.

**`show_me`** (`services/mcp/show-me.ts`) returns the captured screenshot as a plain WebP image (never SVG), the box coordinates of the button, the live `?highlight=` link, and the annotated page (red box and caption drawn on) attached as an HTML resource. No link. A page or button the person can't use gets a no-permission note and no picture.

### Updating the help screenshots

Screenshots are in `frontend/public/help-shots/*.webp`, and the button boxes are in `backend/src/services/mcp/howto/help-shots-data.ts` (generated). Re-capture after a UI change:

```bash
npm --prefix frontend run dev    # Vite only. Never start the backend for this: local dev may be the live database.
PLAYWRIGHT_CORE=<folder of playwright-core> node scripts/capture-help-shots.mjs
```

The script answers every `/api` call itself with made-up data from `scripts/help-shots-demo.mjs`, blocks every other host, closes the live WebSocket and never signs in.

The tests fail when a boxed label no longer exists in `frontend/src`, a box goes outside its picture, a screen has no picture, or fewer than 80% of guide buttons have a box. Other tests check that every guide path exists in `frontend/src/main.tsx`, every quoted label exists in `frontend/src`, every `explain_error` message still appears in the backend, and every related guide id exists.

## Limits, caching and speed

**Rate limit:** 60 tool calls a minute per person and no daily limit, counted in `mcp_counters`. Over the limit, the call returns a normal answer marked `isError` ("Too many requests - wait a minute"). Refused calls are logged but not counted. `initialize`, `tools/list` and prompts are not counted. The admin leak check reads through `readEndpoint`, so it is never limited.

**Cache:** 60 seconds per isolate, keyed by person + permissions + tool + arguments, for `ticket_summary`, `tickets_today`, `tickets_overdue`, `ticket_digest`, `data_gaps` and `daily_brief`. Logged as `cached`. A person's cache is cleared when they confirm an action.

**One token check per lookup:** the entry point (`POST /api/mcp`) checks the token, account and access once. The tool's inner GETs reuse that result for up to 15 seconds (`rememberVerified` / `recallVerified` in `services/mcp/inner.ts`, cleared on Disconnect / Remove). The inner GETs also share the entry point's database connection (`lendDb` / `borrowDb`), so a lookup opens one connection instead of six.

**Files come back in the reply itself** (`services/mcp/file-parts.ts`): `get_file`, `export_excel` and `show_me` never hand out a download link and never store a temporary copy. An image (JPEG, PNG, WebP, GIF) is an MCP `image` item; anything else is a `resource` with a base64 `blob`. A file over 10 MB comes in parts (`part` = 1..N, the reply's `next` names the next call): a PDF is split by pages into PDFs that each open on their own (pdf-lib); anything else, or a PDF pdf-lib cannot read, into 10 MB byte ranges to join in order (`howToJoin`). A file over 100 MB is refused with its name and size. File names and resource URIs (`houzs-hub-file://<kind>/<id>/<name>`) use only letters, digits, `-`, `_` and `.`: every other run of characters becomes one `-`, and nothing is percent-encoded (the iPhone app cannot download a name like `Qi%20Qi`). Every byte is read as the signed-in person, through the same checks as before.

**Side effect to know about:** `meetings_today` and `daily_brief` read `/api/v1/meetings/mine` and `/calendar`, which refresh the person's row in `meeting_people` on every read. That is the existing Meetings page behaviour, not something the connector adds.

## Morning briefs and urgent alerts

Set up on the AI Connector page, under "Brief and alerts from the AI Connector". **Nothing is emailed**: both arrive as hub notices (the bell and the Notifications page, `services/hub-notices.ts`).

**Morning brief** (opt-in, off by default). Pick a time on the half hour (default 08:00 Malaysia time), and weekdays or every day. At that time a notice says the brief is ready; the brief is built when the person opens it (the notice, or "Show my brief"). It is the person's own `daily_brief`. On Mondays it also includes their `data_gaps` as counts with links (areas they can't read are left out).

**Urgent alerts** (opt-in, 08:00 to 20:00 Malaysia time, about every 30 minutes):

- An urgent ticket unassigned for over 1 hour.
- A ticket that has just gone past SLA.

A system failing its health check is not part of these alerts: everyone who may see or edit System health gets a notice for it anyway.

**Built as the person, not a service account.** `routes/mcp/brief.ts` gives the person a short-lived connector token of their own (client `mcpc_morning_brief`, hidden from the connected-apps list) and revokes it afterwards. The tools run through `runToolAs` in `routes/mcp/connector/`, so the same permission checks apply as for a question from Claude. Alert reads are quiet: no `mcp_calls` row and no slot of the per-minute limit, but hidden tools are still refused.

**Each alert is shown at most once a day.** `mcp_proactive_keys` (person + key + Malaysia day) is claimed first. The brief uses a key too, so it is never announced twice.

**The tick.** The cron calls `POST /api/v1/ai-brief/tick` in-process on the :00 and :30 runs, with the isolate's inner secret (anyone else gets 404). Each tick handles at most 15 briefs and 15 alert checks, within 20 seconds, one person at a time. A failed brief is retried on the next tick, until 4 hours after its time.

**Turning it off** is the two switches on the same card. `mcp_proactive_sends` lists what was announced; emails sent before this changed stay listed there.

All thresholds are in `PROACTIVE_CONFIG` in `backend/src/services/mcp/proactive.ts`. The page shows them read-only.

## Group monthly report

Admin > **Group report** (`/group-report`, for holders of **Manage roles**).

**How it gets the numbers.** The hub is an MCP **client** of each system's own connector (`GROUP_SYSTEMS` in `services/mcp/group-report.ts`):

| System | Connector |
| --- | --- |
| Hookka | `https://erp.hookka.com/api/mcp` |
| Houzs | `https://erp.houzscentury.com/api/mcp` |
| The Conts | `https://erp.theconts.com/api/mcp` |
| HRMS (left out for now, see below) | `https://api.hrms.houzscentury.com/mcp` |

"Connect" runs that system's normal OAuth sign-in (`services/mcp/client.ts`), registering as "Houzs IT Hub group report", and returns to `/api/v1/group-report/callback`. So every figure comes through **the admin's own sign-in and permissions in that system**. The hub never reads another system's database.

**Tokens** are encrypted (AES-GCM) with `GROUP_REPORT_KEY` (`services/mcp/group-crypto.ts`), refreshed when under a minute is left or on a 401, and never logged or sent to the browser.

**HRMS is left out for now.** It refuses this connection. While `isOff` is set on it in `GROUP_SYSTEMS`, the page shows it as not connected with no button, no report asks it, and each report says in one line that it is not included. It is never shown as an error or a zero. The code that connects it stays: take `isOff` away once HRMS accepts it.

**When a system moves.** A sign-in belongs to the address it was made at. If a system's address in `GROUP_SYSTEMS` changes, the hub never sends the old sign-in to the new address: the page shows "Needs attention" with a line asking to reconnect, and the report says the same for that system until an admin clicks **Reconnect**.

**Building the report.** The hub calls `company_report` on each connected system for the month:

| System | Arguments |
| --- | --- |
| Hookka | `{period: "month", month}` |
| Houzs | `{period: "YYYY-MM"}`, and again with `company: "2990"` for the 2990s |
| The Conts | `{period: "month", month}`, and again with `company: "Dream Crafter"` |
| HRMS | `{period: "YYYY-MM"}` (every company the login can see) |

The result is one HTML report: a **group summary first** (revenue, gross profit, net profit, net cash flow, AR, AP and headcount, each compared with the previous month), then one section per company. Only revenue from the books is added up (Hookka, Houzs, 2990s); The Conts and Dream Crafter show theirs with its basis. Headcount is not added up across systems. A system that isn't connected, or answers "no access", says so plainly. Definitions are printed at the bottom.

**Schedule.** On the 1st of each month from 09:00 Malaysia time, last month's report is built and the admin(s) who connected the systems get a hub notice. It is not emailed. Each month is claimed once; a failed build is retried on the next tick. "Build report now" (any month up to the current one) saves a copy without a notice. Reports emailed before this changed stay on the page with who got them. Reports are rows in `group_reports`, with the HTML in R2 at `group-reports/<id>.html`, viewable on the page in a sandbox with no scripts.

## Where the code lives

| What | Where |
| --- | --- |
| OAuth and the MCP endpoint | `backend/src/routes/mcp/connector/` |
| Token check and write fence | `backend/src/middleware/dev-auth.ts` |
| Read tool summaries | `backend/src/services/mcp/quick.ts`, `daily-tools.ts`, `period-tools.ts` |
| Write actions | `backend/src/services/mcp/write-actions.ts` |
| Tool visibility per person | `backend/src/services/mcp/visibility.ts` |
| Help tools | `backend/src/services/mcp/howto/*.ts`, `mcp/show-me.ts`, `mcp/howto/help-shots-data.ts` |
| Briefs and alerts | `backend/src/routes/mcp/brief.ts`, `backend/src/services/mcp/proactive.ts`, `services/hub-notices.ts` |
| Group report | `backend/src/services/mcp/group-report.ts`, `mcp/group-crypto.ts`, `mcp/client.ts` |
| Excel export | `backend/src/services/xlsx.ts` (no dependency) |

**Database tables** come from these migrations (applied automatically on merge to `main`):

| Migration | Tables |
| --- | --- |
| `023_mcp_connector.sql` | `mcp_access`, `mcp_access_requests`, `mcp_oauth_clients`, `mcp_auth_requests`, `mcp_oauth_codes`, `mcp_tokens`, `mcp_calls` |
| `024_mcp_calls_rate_limit.sql` | Index `mcp_calls_user_created_idx` for the rate limit |
| `025_mcp_write_actions.sql` | `mcp_settings`, `mcp_pending_actions` |
| `026_mcp_proactive_group_report.sql` | `mcp_brief_subscriptions`, `mcp_proactive_keys`, `mcp_proactive_sends`, `group_report_connections`, `group_report_pending`, `group_reports` |

All have row level security on with no policies.

**Drills** (`test/mcp-drill-*.test.mjs`): every action the connector may propose, run through the real app on a throwaway Postgres: said yes twice, cancelled, expired, someone else's yes, switched off, permission taken away, record gone or changed, every field left out or odd, and each ticket, meeting and room state compared with doing the same by hand. A new action needs a drill in `test/support/mcp-drill-specs.mjs`, or the first test fails.

**Tests** (`npm --prefix backend test`, Node 22.18+, also run in CI): `mcp-quick`, `mcp-daily-tools`, `mcp-period-tools`, `mcp-write-actions` (write actions and visibility), `mcp-proactive` (briefs, alerts, debounce, page escaping, encryption, report builder, schedule, MCP client), `mcp-howto` and `mcp-show-me`, all in `backend/test/`. They use an in-memory store and a fake hub that refuses exactly as the real routes do. No real system's MCP is called.

## Not yet tested live

These parts are unit-tested but have **not** been seen working end to end on production:

- Any tool, action or help answer through a real Claude / ChatGPT client on prod.
- `structuredContent` against the AI clients' validators.
- The write fence against the real database (it was checked against the real middleware only), and the admin switches card rendering in a browser.
- The brief and alert tick firing from the real cron, and its notices showing in the hub.
- A real OAuth round trip with any other system, and real `company_report` answers (the builder was checked against shapes read from each system's source code).
- The group report viewer's sandboxed frame rendering (the same HTML renders fine on its own).
- `show_me`'s screenshot read from the Worker's assets; its pieces are unit-tested and the annotated page was checked in a browser.

Why: local dev runs against the live database, so these weren't exercised locally.

## What people read is words

Cards, refusals, results, the approval page and failed requests on screen use the words the hub's screens use. `backend/src/services/mcp/staff-words.ts` is the one place codes become words (action names, field labels, status and choice codes, money, dates); a new write action or field is named there, and `backend/test/mcp-card-plain-words.test.mjs` fails when one is missing.

- A card reads in this order: the action and the record by name, the system or company it belongs to, who asked, one line per field (old value, then new), what else happens by itself, and in the chat a closing line saying nothing is saved yet and what to do. The approval page shows the same lines, with the first one as its heading.
- Text somebody typed still stands in quotes or in its own box, so it cannot pass for a line of the card.
- Addresses, action ids, field codes, status numbers and permission keys are not part of anything a person reads. The structured reply fields the AI app uses (`action`, `before`, `after`, `tier`, `approval`) are unchanged.
- On screen, `frontend/src/lib/error-words.ts` turns a failed request into a sentence that says what to do next.

