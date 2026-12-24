# AI Connector page: one look for every system (owner decision, 14 Dec 2026)

Every system (IT Support, HRIS, Connect, The Conts, Dream Crafter, Houzs, 2990, Hookka) get the same AI Connector admin page layout. Page text in English, following each repo's own wording rules.

## Layout, top to bottom
1. **Card 1: master switch.** Title "Allow AI actions" with the master switch. Beside it, two buttons: "Turn all on" and "Turn all off".
2. **Card 2: "AI write actions".** One row per module. Each row shows the module name, a one-line "what it changes" and a "needs permission: …" line, with that module's switch on the right. If the system has a separate high-risk switch, it is a row here too (clearly labelled high risk).
3. **"AI actions waiting for your approval"**: the existing in-app approval list, where the person clicks Approve or Reject.
4. **Change history**: the switch change log (who, when, switch, before → after), newest first.

Keep everything the page already shows (daily limits, usage and so on), but place it below these four sections or inside the matching card. Don't drop existing functions.

## "Turn all on" / "Turn all off" rules
- "Turn all on" first opens a confirm dialog listing exactly the switches it will turn on (only those currently off, with the names shown on the page, including the master and high-risk switches). It also carries a short note: high-risk actions still need Approve on this page, and every action still uses the person's own permissions. "Turn all off" also opens a confirm dialog listing what it turns off.
- One request changes every switch, or none: a single SQL statement or transaction.
- The client sends `expected`, the exact keys the dialog listed. If the server would change a different set, it changes nothing and returns 409; the page reloads and shows the dialog again.
- Only people who may change a single switch may use it, with the same permission check as the single switch. Connector tokens (MCP bearer) can never call it. Exclude the route from the write catalog so the AI can't propose it, and refuse write requests from other origins (Sec-Fetch-Site same-origin, or an Origin that matches the app's own origin).
- Every switch that actually changes writes one audit row (who, before, after) **in the same statement or transaction** as the switch change. If the audit write fails, nothing changes. A switch that is already in place writes no row. The single-switch route gets the same audit-in-the-same-transaction behaviour.
- Nothing else changes: the high tier still needs in-app Approve, permissions stay each person's own, and the daily limits are unchanged.

## Reference implementation
IT Support (Houzs-IT/houzs-hub): PR #139 (Turn all on / off) and the page layout PR that added this file, both on `main`. Paths are from the root of https://github.com/Houzs-IT/houzs-hub. Backend:
- backend/src/services/mcp/write-actions.ts (SET_SWITCHES_SQL: switches + audit in one statement, expected/409)
- backend/src/routes/mcp/admin-dashboard.ts (`POST /api/v1/ai-connector/admin/actions/all`, denyUnlessSwitchAdmin)
- backend/src/routes/mcp/admin-shared.ts (sameOriginWrites)
- backend/src/routes/mcp/admin-switch-history.ts (`GET /api/v1/ai-connector/admin/switch-history?page=`, the Change history read)
- backend/test/mcp-switches-all.test.mjs, backend/test/mcp-switch-history.test.mjs

Frontend: see "Layout note" below.

Read the files with `gh api repos/Houzs-IT/houzs-hub/contents/<path>` or a checkout of `main`.

## Tests each PR must have
- atomicity: a forced failure leaves every switch unchanged
- permission refusal
- connector-token refusal
- cross-origin refusal
- audit rows written in the same transaction (a forced audit failure leaves switches unchanged)
- idempotence: nothing to change means 0 rows
- expected mismatch returns 409
- the page renders the four sections in order: a component test, or a build plus a screenshot description in the PR

## Layout note (how IT Support built it)

Copy the structure and the labels; each repo keeps its own components and colours.

### Component structure

All in `frontend/src/pages/ai-connector/`:

```
AiConnectorPage.tsx          the page; for an admin it renders, top to bottom:
  AiActionSwitches.tsx       cards 1 and 2, and the single-switch request (POST /admin/actions {key, enabled})
    Section "Allow AI actions"   main switch + TurnAllSwitches in the card header's right slot
      TurnAllSwitches.tsx    the two buttons, the confirm <dialog>, POST /admin/actions/all {enabled, expected}, the 409 reopen
    Section "AI write actions"   <ul>, one ModuleRow per switch (modules, then the high-risk row)
      ModuleRow              name (+ "High risk" badge), what it changes, "Needs permission: ...", Switch on the right
      Switch                 <button role="switch" aria-checked>, 40px tall tap target
  AiApprovals.tsx            section 3 (showEmpty: always shown to admins, with an empty line)
  SwitchHistory.tsx          section 4, GET /admin/switch-history?page=, 25 a page, Newer / Older
  (then everything the page had before: connector address, emails, AdminView.tsx with stats, access requests,
   connected people, leak check, lookups; my connected apps; how to connect)
```

People who are not admins see the page as before (their own approvals, connector address and so on).

The overview reply (`GET /admin/overview` -> `actions`) gives each switch row the fields the page shows, so the page
never writes module text itself:

```
actions: { enabled, perDay, perDayHigh, confirmMinutes,
  list: [{ key, label, name, changes, needs, isHighRisk, hint, enabled }] }
```

`name` is the row title and the name used in the dialogs and history. `changes` is the "what it changes" line. `needs` is
the text after "Needs permission: " and is built from the write catalog's permission needs (the main one first, then
"; some actions: ..."). The high-risk row has `isHighRisk: true` and comes last. The change history reply is
`{ page, pageSize, total, changes: [{ id, at, by, key, name, before, after, note }] }`, newest first.

### CSS approach

Tailwind utility classes on the hub's design tokens (`text-ink`, `text-ink-subtle`, `bg-primary`, `bg-line-strong`,
`bg-err-bg`, `text-err`, `divide-line`), no new CSS file. Every section is the shared `Section` card from
`connector-kit.tsx` (white `card`, title and one-line sub in a header with a bottom border, optional `right` slot,
`px-4 sm:px-5` padding). Rows are a `divide-y` list with `flex items-start justify-between gap-3`, so the switch
stays on the right and the text wraps. The switch is a 44 x 24 px pill (`h-6 w-11 rounded-full`, knob `h-5 w-5`),
green (`bg-primary`) when on, grey (`bg-line-strong`) when off, inside a 40 px tall button. The "High risk" badge is
a small red pill (`rounded-full bg-err-bg px-2 py-0.5 text-xs font-semibold text-err`). The confirm dialog is a native
`<dialog>` opened with `showModal()`, `card w-[480px] max-w-[calc(100vw-32px)]`, list scrolls inside `max-h-[60dvh]`.
The history table scrolls sideways inside its card (`overflow-x-auto`, `min-w-[560px]`), never the page. Checked at
375 px (no sideways page scroll) and desktop.

### Exact English labels

| Where | Text |
| --- | --- |
| Card 1 title | Allow AI actions |
| Card 1 sub | The main switch. While it is off, the AI can only look things up. Off by default. Each change is shown to the person first (before and after) and needs their yes; one confirmation does one change, valid {confirmMinutes} minutes. At most {perDay} confirmed actions per person a day, {perDayHigh} of them high-risk. Every action is in the lookups list and in the Audit trail as AI Connector. |
| Buttons | Turn all on / Turn all off |
| Card 2 title | AI write actions |
| Card 2 sub | One switch per module. Each action still needs the person's own permission, like the same button in the hub. |
| Row, permission line | Needs permission: {needs} |
| Row, while the main switch is off | Works only while Allow AI actions is on. |
| High-risk row title and badge | High-risk actions, badge "High risk" |
| High-risk row text | High risk: system billing, cancelling a meeting, and switching a user account on or off. Never done from the chat: the person approves each one on their AI Connector page (24 hours, then it lapses). |
| High-risk row permission | Needs permission: the same as the action's module, whose switch must be on too |
| Turn all on dialog | Title "Turn all AI actions on?", then "This turns on:" and the list, then "High-risk actions still need Approve on this page. Every action still uses the person's own permissions, needs their yes, and counts toward the daily limits." Buttons "Cancel" / "Turn all on" |
| Turn all off dialog | Title "Turn all AI actions off?", then "This turns off:" and the list, then "The AI can then only look things up." Buttons "Cancel" / "Turn all off" |
| Name of the main switch in the dialog lists and history | Allow AI actions |
| Dialog out of date (409) | The switches changed since you opened this. Check the list again. |
| After a change | Turned on: {names}. / Turned off: {names}. / Nothing changed: every switch was already on. (or off) |
| Section 3 title | AI actions waiting for your approval (with " ({n})" when some are waiting) |
| Section 3 empty | Nothing is waiting for your approval. |
| Section 3 buttons | Approve / Reject |
| Section 4 title | Change history |
| Section 4 sub | Every AI action switch change, newest first: who, when, which switch, before and after. |
| Section 4 columns | When, Who, Switch, Change (shown as "Off → On"; the Turn all note under the switch name) |
| Section 4 empty | No switch has been changed yet. |
| Section 4 paging | Page {n} of {m}, Newer, Older |
