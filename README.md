# Houzs IT Hub

The IT help desk for every company in the group, live at <https://support.houzscentury.com>.

In one sentence: **staff report IT problems from inside the system they already use, and the IT team fixes them here.**

The hub also does a few other jobs for IT:

- Checks every 5 minutes that each system is up. Each problem and fix shows in the hub notifications; IT gets one email for each new problem, and a warning that lasts a day is told once.
- Keeps the Finance records: which outside accounts we own, what each service costs, and which card pays.
- Runs the meeting rooms and guest booking links that every ERP shares.
- Lets IT staff ask Claude or ChatGPT questions about the hub (the "AI Connector").

## Who uses it, and how

There are two kinds of users, and they reach the hub in different ways.

| Who | Where they work | How the hub knows who they are |
|---|---|---|
| **Reporters** (staff in any company) | The **IT Support** page inside their own system. They never open the hub. | Their system's backend calls the hub with that system's API key, plus the reporter's user id. |
| **IT staff** | The hub's own website (the "portal"). | They sign in at `/login` with a username or email and password. |

```
Staff member's system (e.g. Hookka ERP)  --API key + reporter id-->  /api/v1/sys/*   (the System API)
IT staff member's browser                --sign-in cookie--------->  /api/v1/dev/*   (the portal)
```

### Systems connected to the hub

Each system has a short code. Its tickets are numbered with that code.

| Code | System | Example ticket |
|---|---|---|
| `HK` | Hookka ERP | `HK-0001` |
| `HC` | Houzs ERP (Houzs Century) | `HC-0001` |
| `2990` | 2990s POS system | `2990-0001` |
| `CONTS` | Theconts ERP | `CONTS-0001` |
| `CARRES` | Carres ERP | `CARRES-0001` |
| `CPOS` | Carres POS system | `CPOS-0001` |
| `CONNECT` | Houzs Connect | `CONNECT-0001` |
| `HR` | Houzs HRMS | `HR-0001` |
| `IT` | IT Support (general IT, not tied to one system) | `IT-0001` |

New systems are added with a database migration (see `backend/src/db/migrations/012_carres_system.sql` for an example).

## How it is built

Everything runs as **one Cloudflare Worker**.

| Part | Technology | Where in the repo |
|---|---|---|
| API | [Hono](https://hono.dev) on Cloudflare Workers | `backend/` |
| Portal (website) | React + Vite + Tailwind, built to `frontend/dist` and served by the same Worker | `frontend/` |
| Database | Supabase Postgres, reached through Cloudflare Hyperdrive | `backend/src/db/` |
| File uploads | Cloudflare R2 | |
| Live updates in open portal tabs | A Cloudflare Durable Object | |
| Scheduled jobs | A Worker cron, every 5 minutes | `backend/src/index.ts` (`scheduled`) |

What the 5-minute cron does:

- **Every run:** health checks on every system: its page, then 10 questions to its database (an alarm when 2 or more of the last two runs got no answer). It also asks each system whether it is open or closed for maintenance, starts what is planned, and reminds IT when a closing runs over ([docs/maintenance.md](docs/maintenance.md)).
- **At :00 and :30:** tells people about tickets that have just become late, and puts AI Connector morning brief and urgent alert notices in the hub. On the 1st of the month, from 09:00 Malaysia time, it also builds the group monthly report and notifies the admins who connected its systems.
- **At 10:00 Malaysia time:** closes Done tickets older than 7 days, reads Anthropic costs, and looks up when the company domain names run out (the Domain names card on the IT Support tab of System health: a warning under 30 days, a problem under 14 or after 3 days of failed look-ups).

### Folder map

```
backend/
  src/routes/          API endpoints in four trees: sys/, portal/, billing/, mcp/ (new routes mount through the tree index.ts)
  src/services/        business rules (tickets, permissions, health, reports, meetings, AI Connector)
  src/middleware/      sign-in checks for the portal and for system API keys
  src/db/migrations/   numbered SQL files that build the database
  scripts/             command-line tools (migrate, issue API keys, set passwords, one-off imports)
  test/                unit tests (node --test)
frontend/src/
  pages/               one folder per feature (tickets, billing, admin, account, ai-connector, meetings)
  components/, lib/    shared UI pieces and helpers
scripts/dev.mjs        starts backend and frontend together
docs/                  longer reference docs (see "More docs" at the bottom)
```

## Running it on your computer

> **Read this first: local dev can touch the live database.**
> There is no staging site. If `DATABASE_URL` in `backend/.env` points at Supabase, then
> local dev and every script read and write **real production data**. Never run deletes,
> migrations or test submissions there by accident. `npm run dev` prints a warning when
> this is the case.

The safe way is a throwaway local Postgres. You need Node 22. `npm run db:local` runs
PostgreSQL 17 from the `embedded-postgres` package (no install or Docker) on port 54329
and keeps its data in `backend/.local-db/`. Leave it running in its own terminal. Delete
`backend/.local-db/` to start over. Docker works too: `docker run -d --name hub-pg -e POSTGRES_PASSWORD=postgres -p 54329:5432 postgres:17`.

```bash
# 1. Start an empty local database (own terminal, keep it open)
npm run db:local

# 2. Install packages
npm run install:all

# 3. Local settings (both files are gitignored)
printf 'SESSION_SECRET=any-long-random-string\n' > backend/.dev.vars
printf 'DATABASE_URL=postgres://postgres:postgres@127.0.0.1:54329/postgres\n' > backend/.env

# 4. Build the database tables
npm run db:migrate

# 5. Give one system an API key, and make yourself an admin (prints your password)
npm --prefix backend run key:issue -- HK
npm --prefix backend run user:set -- you@example.com yourname --admin

# 6. Build once (wrangler needs frontend/dist to exist), then start
npm run build
npm run dev
```

Open <http://localhost:6767> and sign in. The API runs on port 8789.

Which database each part uses:

- **`npm run dev`** uses `localConnectionString` in `backend/wrangler.toml` (the Docker database above). If `DATABASE_URL` in `backend/.env` is a Supabase address, `npm run dev` switches to that instead, through the transaction pooler on port 6543.
- **Scripts** (`db:migrate`, `key:issue`, `user:set` and the imports) always use `DATABASE_URL` from `backend/.env`, and print which database they are on.
- **Uploaded files** are always in an empty local bucket under `npm run dev`, so files uploaded in production show as broken images locally.

### Commands

Run from the repo root unless noted.

| Command | What it does |
|---|---|
| `npm run install:all` | Installs backend and frontend packages |
| `npm run dev` | Starts backend and frontend together |
| `npm run typecheck` | Type-checks backend and frontend |
| `npm run check:rules` | Checks the rules in docs/code-rules.md (dashes, comments, `any`, file names, folders) |
| `npm run build` | Builds the portal into `frontend/dist` |
| `npm --prefix backend test` | Runs the backend unit tests (no database needed) |
| `npm run db:migrate` | Applies new migrations to `DATABASE_URL` |
| `npm run deploy` | Builds, type-checks and deploys the Worker by hand (normally CI does this) |
| `npm --prefix backend run key:issue -- <CODE>` | Creates or replaces a system's API key and prints it once |
| `npm --prefix backend run user:set -- <email> [username] [--admin] [--two-step-off]` | Creates an account, or resets a password, and prints the password once. An account with no email is reset by its username. `--two-step-off` also turns 2-step sign-in off, for the last admin who lost the phone |

## Accounts and permissions

IT staff sign in with a username or email and a password. **There is no sign-up page.** Admins add people on the **Users** page.

The very first admin has to be made from the command line:

```bash
npm --prefix backend run user:set -- you@example.com yourname --admin
```

Without `--admin`, the same command creates a Developer account, or resets the password of an existing account and keeps its roles. A reset here does the same as **Reset password** on the Users page: it signs the person out everywhere, disconnects their AI apps and is recorded in their history.

### Roles

A person can have **several roles** and gets every permission from all of them. On the Users page you can also set a single permission to Inherit, Allow or Deny for one person. **Deny always wins.**

Two roles are built in. They can be renamed but not deleted:

- **Admin**: every permission except Get notifications.
- **Developer**: IT tickets and Get notifications.

Other roles are created on the **Roles** page.

### Permissions

| Permission | What it unlocks |
|---|---|
| IT tickets | List, Board, My queue, Reports, and every system's tickets |
| Get notifications | The bell, the unread count, and new-ticket pop-ups and sounds (also needs IT tickets) |
| Delete tickets | Deleting a ticket with its comments and files for good, and deleting anyone's comment |
| Manage users | The Users page: add people, reset passwords, switch accounts off or on |
| Manage roles | The Roles page, plus giving roles and per-person overrides on Users |
| See Integrations | The Integrations page: whether each system is connected |
| See account ownership | The Account ownership page: every outside account and who controls it |
| Edit account ownership | Adding, changing and removing accounts there |
| See system billing | The System billing pages: what each service costs and which card pays |
| Edit system billing | Adding, changing and removing charges, cards and statement lines |
| See system health | The System health page: each system up or down, its speed, version and health report |
| Edit system health | Adding, changing and pausing the systems the hub checks, and "Check now" |
| Manage meeting rooms | Adding and changing the shared meeting rooms, and seeing the meetings change log |

**To add a new permission:** add it to `backend/src/services/perms.ts`, then protect its routes with `need("<key>")`. It then shows up as a switch on the Roles page.

### Who a notice goes to

- A new ticket shows on the bell of everyone with Get notifications until somebody has it.
- After that, comments, reporter replies and status changes show on the assignee's bell only, with or without Get notifications. When nobody has the ticket, or the assignee is switched off or can no longer open tickets, everyone with Get notifications sees them.
- Nobody is told about their own action.
- Whoever is given a ticket by someone else gets a hub notice with its code, title and priority. If it was taken from another person, they get one line saying who has it now, or that nobody has.
- A ticket that just went past the Reports page's time target (not counting time waiting on the reporter) is told once to its assignee, or to everyone with Get notifications when nobody has it. If it is still open after twice that time, the people with Delete tickets are told once. Tickets that were already long overdue are not announced.
- System health problems and fixes go to the people with Edit system health, or to those with See system health when nobody active has Edit. So do warnings, once: when a day old, or at once when about money or lost work.
- `GET /api/health/alarms` is for a watcher outside the hub: it answers 503 when the 5-minute checks stopped or the alarms themselves cannot be sent. Houzs ERP asks it every 5 minutes (its job `it-hub-watch`) and tells its IT staff after 3 failures in a row.

### Account rules

- Nobody can change their own roles, overrides or on/off switch, or reset their own password on the Users page (My account asks for the current one).
- The hub refuses any change that would leave nobody able to manage roles.
- A new account or a reset for someone with an email is mailed to them, and the admin does not see the password. Without an email, or when email is not set up, the admin sees it once. If the mail fails, nothing is made or changed.
- With a password given out by an admin (new account or reset), the person can do nothing until they choose their own. It stops working after 7 days if nobody used it; an admin then resets it again.
- Five wrong passwords lock an account for 15 minutes, and twenty from one network block sign-in from there for up to 15 minutes (the history keeps one line for it, not one per try). Guesses sent at the same moment count too. An admin password reset clears the account lock.
- Someone who knows a username can keep locking it by guessing. The person stays signed in where they already are, and a reset lets them in again.
- Five wrong current passwords on My account pause changing it there for 15 minutes.
- **Forgot your password?** on the sign-in page mails a link to an account that has an email and already has a password. The answer is the same whether or not the account exists. The link works once, for 1 hour, and an older one stops working when a new one is made, the password or email changes, or the account is switched off. Three mails an hour per account, five requests an hour per network. Choosing the password signs the person out everywhere, disconnects their AI apps, is recorded, and does not sign them in, so 2-step sign-in still applies. Without an email, or when the hub cannot send mail, an IT admin resets the password. Needs migration `037_password_reset_link.sql`.
- Switching someone off, resetting their password, or changing your own password ends every signed-in browser and disconnects every AI app on that account. Only the browser you change your own password in stays signed in.
- Someone with only Manage users cannot reset, delete, switch off or on, or change the email of a person who has permissions they do not have.
- **Manage roles is a top-level permission**: whoever holds it can give any role any permission, their own included. Give it only to people you trust with everything.
- Everyone can change their own password and display name on **My account** (click your name in the sidebar).

### 2-step sign-in (optional)

Each person may turn on a code from an authenticator app on My account. It is off by default. A code works once, five tries are allowed per quarter hour, and ten one-time recovery codes are shown once. Turning it off needs the password and a code. Someone with Manage users can turn it off for another person on the Users page, which is recorded. Until migration `036_two_step_sign_in.sql` is applied, sign-in is the password alone.

## Database changes (migrations)

The database is built by the numbered `.sql` files in `backend/src/db/migrations`. Each file runs once, inside its own transaction, and is recorded by its file name.

Rules:

- **Never edit a migration that has already run.** Add a new file with the next number.
- A new table turns on row level security in the same file.
- A new column you filter or sort on gets an index in the same file.
- Write the undo step as a comment at the end of the file.

`000_baseline.sql` is the whole database as of 2026-10-15. It replaced the first 19 migrations; a database that already ran those just marks it as done.

## Deploying

### Normal deploys (automatic)

`.github/workflows/deploy.yml` handles it:

- **Every pull request:** type-check, unit tests, build.
- **Every merge to `main`:** the same checks, then new migrations are applied, then the Worker is deployed.

If a release breaks something, see [docs/going-back.md](docs/going-back.md).

The workflow needs two GitHub repository secrets:

- `CLOUDFLARE_API_TOKEN`: made from the "Edit Cloudflare Workers" template, on the Cloudflare account in `backend/wrangler.toml`.
- `DATABASE_URL`: the Supabase **session pooler** connection string, used for migrations.

### Worker secrets

These live in Cloudflare, not in the repo. A deploy never changes them. Set one with:

```bash
cd backend && npx wrangler secret put <NAME>
```

| Secret | Required? | What it is for |
|---|---|---|
| `SESSION_SECRET` | **Yes** | Signs sign-in cookies. Any long random string. |
| `MAINTENANCE_OWNERS` | Optional | User ids, comma separated. Everybody with the IT tickets permission may plan maintenance, close a system or open it ([docs/maintenance.md](docs/maintenance.md)); these accounts may as well, whatever their permissions, and nobody else can change their email, password or 2-step sign-in, or switch off or delete them. The id stands beside the name in the Audit trail. |
| `RESEND_API_KEY` | Optional | Sends all email: health alerts (to `HEALTH_ALERT_TO` in `wrangler.toml`, one for each new problem), temporary passwords, password reset links, changed-email notices and meeting mails. Without it, no email is sent. |
| `ANTHROPIC_ADMIN_KEY` | Optional | An Anthropic Admin API key (`sk-ant-admin...`) for the company organisation. Lets System billing read Anthropic costs per workspace. |
| `SUPABASE_USAGE_TOKEN` | Optional | A read-only Supabase access token with usage analytics on each organisation. The hub reads the traffic per day once a day and warns when a day jumps or a month goes over the included amount. Without it that check is off. |
| `GROUP_REPORT_KEY` | Optional | Encrypts the sign-in tokens the hub holds for other systems (group monthly report). Any random string of 16+ characters, e.g. `openssl rand -base64 32`. **Changing it later means connecting every system again.** Without it, the Group report page says "not configured". |
| `TOTP_ENCRYPTION_KEY` | Optional | Seals the authenticator keys of 2-step sign-in: base64 of 32 bytes (`openssl rand -base64 32`). Without it the keys are stored unsealed in a server-only table. **Changing it later means everybody with 2-step signs in with a recovery code, or an admin turns it off for them.** |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Optional | A Google service account JSON key with domain-wide delegation, used to create Google Meet links for meetings. Meetings are created as `GOOGLE_MEET_OWNER` (set in `wrangler.toml`). Without it, people paste Meet links by hand. |
| `GH_DISPATCH_TOKEN_HOUZS_CENTURY` | Optional | Fine-grained GitHub token (owner Houzs-Century, repo Houzs-ERP, Actions: read and write). The cron uses it to start that ERP's Mail Sync workflow. |
| `GH_DISPATCH_TOKEN_HOUZS_IT` | Optional | Same, for owner Houzs-IT, repos hookka-erp-testing and Carres-Portal-v2. |

### Setting up from scratch (one time only)

1. Create a Supabase project. In Cloudflare, create a Hyperdrive config with its connection string (query caching **off**) and put the Hyperdrive id in `backend/wrangler.toml`.
2. Create the file bucket: `npx wrangler r2 bucket create houzs-it-hub`.
3. Put the Supabase session pooler string in `backend/.env` as `DATABASE_URL`, then run `npm run db:migrate`.
4. Point the custom domain in `backend/wrangler.toml` at the Worker.
5. Set the `SESSION_SECRET` Worker secret.
6. Run `npm run deploy`.
7. For each system, run `npm --prefix backend run key:issue -- <CODE>` and save the printed key in that system as `IT_HUB_API_KEY`.
8. Make the first admin with `user:set ... --admin`. Add everyone else on the Users page.

## Finance pages

**Account ownership** and **System billing** replaced the old "API card register" spreadsheet. They store names, emails, roles, amounts and the **last 4 digits** of a card only. **Never store passwords, API keys or full card numbers there.**

Card statement lines are added on the page, one by one or pasted in from a statement.

Costs can also come in automatically:

- **Anthropic:** with the `ANTHROPIC_ADMIN_KEY` secret set, the hub reads the cost per workspace once a day (and when you press "Read now"), to split Anthropic credit between systems.
- **From the systems themselves:** see `ai-usage` and `usage-costs` in [docs/system-api.md](docs/system-api.md).

## One-off import scripts

These live in `backend/scripts` and run against `DATABASE_URL`. Each one is a **dry run** unless you add `--apply`. Run them from `backend/`. Usage notes are at the top of each file.

| Script | What it does |
|---|---|
| `import-sheet.mjs` | Imports the old Google Form responses as tickets |
| `bind-reporters.mjs` | Links those imported tickets to each reporter's real user id in their system |
| `import-accounts.mjs` | Loads the old register's ownership tab: `node scripts/import-accounts.mjs ownership.tsv` |
| `import-billing.mjs` | Loads the old register's billing tabs: `node scripts/import-billing.mjs --register register.tsv --cards cards.tsv` |

To make the `.tsv` files, copy each spreadsheet tab (with its header row) into a text file.

## More docs

| Doc | Read it when you need to |
|---|---|
| [docs/system-api.md](docs/system-api.md) | Connect a system to the hub: tickets, health reports, AI usage and cost uploads |
| [docs/meeting-rooms.md](docs/meeting-rooms.md) | Work on meeting rooms, bookings, guest links or the staff directory |
| [docs/ai-connector.md](docs/ai-connector.md) | Work on the AI Connector (Claude / ChatGPT access, briefs, alerts, group report, help guides) |
| [docs/going-back.md](docs/going-back.md) | Undo a release that broke something |
| [docs/db-restore-runbook.md](docs/db-restore-runbook.md) | Set up the nightly encrypted database backup, or restore one |
| [docs/UNIFY.md](docs/UNIFY.md) | Understand the plan to merge what the group's systems each built separately |
| [docs/code-rules.md](docs/code-rules.md) | Write or review any code: naming, comments, where files go, what CI checks |
