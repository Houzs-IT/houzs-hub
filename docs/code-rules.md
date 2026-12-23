# Code rules

These rules keep the codebase the way the naming, comments and folder refactor left it. They apply to anyone who writes code here, by hand or with an editor assistant. If your tool reads a rules file (CLAUDE.md, AGENTS.md, Cursor rules), point it at this one.

`npm run check:rules` checks the mechanical rules below and runs in CI before every deploy. A pull request that fails it cannot ship.

## Checked by CI

| Rule | Instead |
|---|---|
| No em dash or en dash, in code, comments, UI text or docs (`TODO.md` excepted) | A comma, colon, full stop, brackets, or ` - ` |
| No `/** ... */` JSDoc blocks | Clear names and types |
| No `TODO` / `FIXME` comments | Put the follow-up in the PR or an issue |
| No `@ts-ignore` / `@ts-expect-error` | Fix the type |
| No `any` | A real type, or `unknown` and a check. If you truly need it, put `// eslint-disable-next-line @typescript-eslint/no-explicit-any -- <reason>` on the line above |
| No `console.log` in `backend/src` or `frontend/src` | Remove it before you commit |
| No variables named `data`, `item`, `info`, `obj`, `val`, `temp`, `tmp`, `res`, `ret`, `arr`, `list` or `flag` | A name for what it holds: `openTickets`, `invoiceTotal` |
| File names are kebab-case (`mail-sync-kick.ts`), except React components (`NewTicketDialog.tsx`) | |
| No loose files directly in `backend/src/routes/` or `frontend/src/pages/` | Put them in a feature folder |

## Where code goes

```
backend/src/
  routes/sys/        system API (other systems call it with an API key)
  routes/portal/     portal API (signed-in staff)
  routes/billing/    Finance pages API
  routes/mcp/        AI Connector
  services/          business rules, grouped by feature (mcp/, meetings/, health/)
  middleware/        dev-auth.ts, system-auth.ts
backend/test/        <subject>.test.mjs, named after what it tests
frontend/src/
  pages/<feature>/   tickets, billing, admin, account, ai-connector, meetings
  components/        UI shared by more than one feature
  lib/               shared helpers and hooks (use-*.ts)
  api/               the API client
```

- **A new route mounts through its tree's `index.ts`.** `backend/src/index.ts` mounts only `sys`, `portal` and `mcp`. Each index router decides which paths get the sign-in check (`systemAuth` or `devAuth`), and `billing/` mounts under `portal/dev/`, behind `devAuth`. Add your sub-router to the right index after its guard, and next to an existing `onError` (in `portal/dev/`, `sys/tickets.ts`, `sys/meetings/`) when it needs one. A route mounted before the guard, or straight from `backend/src/index.ts`, skips sign-in.
- Helpers used by several files in one route folder go in that folder's `*-shared.ts` (for example `billing/billing-shared.ts`). Helpers used across features go in `services/`.
- Before you write a helper, search `services/`, `lib/` and `components/` for one that already does the job. Extend it instead of adding a near copy.
- A page used by one feature lives in that feature's folder. Move it to `components/` only when a second feature needs it.
- Do not grow a big file further. When a change would add a new handler group or UI section to a long file, put it in its own file in the same folder.
- Do not create import cycles. If two files need each other, move the shared part into a third file.

## Comments

- Default to no comment. A clear name or a small function says it better.
- Only comment the "why" a reader cannot guess: a business rule, a workaround, a limit. One short line.
- Never: dates, names, ticket or migration numbers, "updated for X", banners, narration of what the next line does, commented-out code.
- Keep existing comments in code you are not otherwise changing.
- A known shortcut gets a `ponytail:` comment naming the upgrade path.

## Names

- Full, plain words: `ticket`, `reporter`, `attachment`, not `t`, `r`, `a`. Single letters only for tiny scopes (`i` in a loop, `e` for an event, `c` for the Hono context).
- Never `data`, `item`, `info`, `obj`, `val`, `temp`, `res`, `list` as a name (CI checks `const`/`let`/`var`). Name it after what it holds: `openTickets`, `invoiceTotal`.
- This includes callback and arrow parameters: `tickets.map((ticket) => ...)`, not `.map((x) => ...)`; `(key, value)`, not `(k, v)`.
- No cryptic short names either: `hit`, `doc`, `col`, `one`, `bad`, `same`, `was`, `out`, `sw` say nothing. Write `cachedOutcome`, `ticketBody`, `column`, `previousValue`, `switches`. Platform words stay: `ctx` for the Workers execution context, `tx` for a drizzle transaction.
- Booleans read as yes/no: `isOpen`, `hasFiles`, `canDelete`.
- Functions start with a verb: `loadTickets`, `deleteTicket`, `showToast`. That goes for small file-local helpers too: `refuseBuild`, `isSameValue`, `readErrorText`, not `bad`, `same`, `errText`.
- Collections are plural (`attachments`), and numbers with a unit carry it (`sizeBytes`, `delayMs`).
- In React, a handler is `handle<Event>` inside the component and `on<Event>` as a prop.
- Some tests read source files as text and match lines. Before renaming, grep `backend/test` for `readFileSync` and leave pinned lines alone.
- Use the words the UI uses: List, Board, My queue, Reporter, Assignee.
- Do not rename existing code just to follow these rules; apply them to code you write or change.
- Never rename exported names or API property keys as a side effect: other systems and the frontend depend on them.

## Scalable

- Every list endpoint is paginated with a capped page size. Never return a whole table.
- Filter and sort in SQL, not in JavaScript after loading rows.
- No query inside a loop. Join, or load with one `inArray` query.
- A new column you filter or sort on gets an index in the same migration.
- Workers keep no state in memory between requests; shared state lives in Postgres, R2 or a Durable Object.
- Files go to R2, never into Postgres. Cap upload size and count at the API.
- Live updates are pushed (Durable Object), not tight polling. Any backup poll stays at 60 seconds or slower.
- Counts and badges come from one aggregate query, not one query per system or user.

## Screen sizes

- Every page works from a 360px phone to a wide desktop, with no sideways page scroll.
- Below `lg` (1024px) the sidebar is a slide-out menu; at `lg` and up it stays open.
- Page padding is `px-4` on phones, `md:px-8` from tablet up. No fixed widths without a `max-w-[calc(100vw-32px)]` or a breakpoint.
- Wide tables scroll inside their own card (`overflow-x-auto`), never the whole page.
- Pop-up menus become bottom sheets on phones (`max-sm:fixed max-sm:inset-x-4 max-sm:bottom-4`) and cap their height.
- Touch targets are at least 40px tall. Do not rely on hover or drag alone for an action; give a tap way too.

## Before and after screenshots

- Every pull request that changes what people see shows before and after screenshots in its Evidence section.
- Take both in the running app, with the same screen and the same test records. Show a phone width (375px) and a desktop width.
- Use test records only, never real names, tickets or amounts: this repo is public.
- A pull request that changes nothing on screen says so, and shows test or command output from before and after instead.

## Before every commit

- `npm run typecheck`, `npm run check:rules`, `npm --prefix backend test` and `npm run build`, all from the repo root.
- Read the whole diff once more and remove leftovers: debug logs, unused imports, stray files.
- Think through the edge cases (empty list, first load, lost connection, missing permission).
- There is no staging site. Local dev uses the throwaway Docker Postgres from the README, so test submits and deletes are fine there. If `DATABASE_URL` in `backend/.env` is a Supabase address, local dev hits the live database: then never run deletes or test submits. Say in the PR when a change has not been tried in a browser.
