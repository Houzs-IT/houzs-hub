# Maintenance: how to close a system, work on it and open it again

**Admin, Maintenance** in the hub closes a system while it is being worked on. Everybody who uses it, on a computer, a phone or a tablet, sees "Under maintenance" until it opens again.

Contents: [Before the first time](#before-the-first-time) · [Plan](#1-plan) · [Start](#2-start) · [Work](#3-work) · [Open](#4-open-again) · [When something goes wrong](#when-something-goes-wrong) · [Page to print](#page-to-print) · [Rehearsal](#rehearsal) · [How it is built](#how-it-is-built)

## Before the first time

1. Set the secret `MAINTENANCE_OWNERS`: the user ids, comma separated, of the people who may switch. Until it is set nobody can. For now that is only the owner's own account. A second person is added the same way, in the same setting. Everybody else who sees System health can look at the page, not press.
2. Every system needs the switch in its own code, turned on. Until then its line says **Not covered yet** and it cannot be closed or planned.
3. A system can also say **not ready**, with what is missing, for example the key with which it keeps messages from outside. It cannot be closed until that is put right.
4. Press **Make the code** under Emergency code. It is shown once. Write it on the [page to print](#page-to-print). Nothing live can be closed or planned before there is a code.
5. Do the [rehearsal](#rehearsal) with the test copies, then once with each live system at a quiet time.

## 1. Plan

Press **Plan a time**: systems, start, finish, how many days before staff are told, and what happens when the time is up.

- Times are Malaysia time, wherever you are.
- Houzs ERP also closes the 2990 POS (same server) and Houzs Connect (same database). Houzs Connect can be closed by itself.
- A plan changes nothing for staff until the day you choose under **Tell staff**. From then they see the date once a day, and can work as usual.
- 15 minutes before the start, the "Save your work now" strip appears. From then on the system stands on the page as closing, and **Stop, keep it open** ends it.
- **Change** moves a plan. Staff who were already told see the new time. **Cancel** takes it away. Staff who were told see that it is cancelled.
- **Start now** on a plan starts it early, in 5 minutes or at once, for as long as was planned. The plan is used up.
- Two plans of the same system cannot overlap. The page names the one in the way.
- The owners get a bell notice and an email a day and an hour before, and earlier when the system could not be closed as it is.

Times that need an extra tick, because they hurt:

| Time | What happens |
|---|---|
| 7:30 am to 9:30 am, 5:00 pm to 7:00 pm | Staff clock in and out. A press that is refused is not a clock-in. |
| 12:00 am to 12:15 am, Houzs ERP | The daily stock close at 12:05 am waits. It runs by itself after the opening, the same day. |
| 10:00 am to 10:30 am, Houzs ERP | The daily jobs of that time wait. They run by themselves after the opening, the same day; the 10:00 ones not after 8 pm. |

Also not while a big import or a stock count is running. The page cannot see that, so ask.

**The day before:** check that the database has a fresh backup you could go back to, that the release you want to put live is ready, and that the person who tests is free.

## 2. Start

A plan starts by itself. To start without one, turn the system's switch on and choose **In 5 minutes** or **Now**. Use Now only when waiting does more harm than lost work.

| Moment | What staff see | What the server does |
|---|---|---|
| 15 minutes before (at once with In 5 minutes) | "Save your work now", with the time | Accepts everything |
| The start | The cover | Lets a save that is running finish |
| 90 seconds later | The cover | Refuses everything |
| 2 minutes after that | The cover | **Safe to start** appears on the page |

**Do not touch the system before Safe to start.** It needs three right answers in a row from every system of the press. What was typed stays on the staff's screens behind the cover.

Who has to test while it is closed needs a tester code: press **Tester code** on the running system, under **More choices**. It is shown once, works after about 20 seconds, and for this maintenance only. A new one replaces it.

## 3. Work

- **30 minutes more** adds to the expected end, or to now when that has passed. **Change end time**, under **More choices**, makes it longer or shorter. Staff see the new time within a minute.
- If the work ends early, press **Open again**. There is no need to wait.
- If you have to stop half-way: first bring the system back to a state that works, the old version if need be, then open. The page reminds you that work may have begun, and when.
- Messages from outside (orders, customer answers, WhatsApp) that come in meanwhile are kept, and counted on the page where the system can count them.
- Not kept: a service case sent through the Google Form. It is refused, but the answer stays in the form's sheet. Look there afterwards and enter what is missing.

What does **not** stop during maintenance: the release watchdog of Houzs ERP, which runs on GitHub, and jobs inside the database. Before you put an older version of Houzs ERP back, pause the watchdog, or it puts the newest one live again within about 15 minutes ("Going back after a bad release" in the ERP's `docs/STAGING-RELEASES.md`).

The daily jobs in the table above run by themselves after the opening, one every ten minutes. What is later than the table says is left to the next day's run. Jobs that run every few minutes catch up by themselves. The nightly cost run asks first and skips that night; the next night does it.

## 4. Open again

Test first, with the tester code. Then press **Open again**. The page says when the database does not answer; you can still open.

- Houzs ERP opens first. Houzs Connect follows by itself once Houzs ERP says it is open, which takes up to a minute. If it waits longer, **Open it now** on Houzs Connect opens it.
- Staff get their page back without a refresh.
- Kept messages go in by themselves. History says when all are in. A red line means some need a person.
- Health alarms of a closed system are quiet, and stay quiet for 15 minutes after the opening.

**Wait for me** (the usual choice): at the expected end nothing opens. The owners get a notice, and another every 30 minutes, until somebody opens it.

**Open by itself:** only for work that ends by itself. The owners are told 10 minutes before. At the end the hub asks the system and its database three times, 10 seconds apart, and then opens, **also when the work is not finished**. If either does not answer within two minutes, it stays closed, the line turns red and the owners are told at once. **Keep it closed**, under **More choices**, takes the choice back at any time before.

## When something goes wrong

| What | Do this |
|---|---|
| Pressed by mistake, not started yet | **Stop, keep it open**. |
| A system does not say that it is closed | No Safe to start, so do not begin. The page names the system. Open again and look why. |
| Houzs ERP is open and Houzs Connect is not | The owners are told about both. Look whether staff can get into Houzs ERP, then press **Open it now** on Houzs Connect. |
| Your page shows something old | Nothing bad happens: the press is refused, the page reloads, press again. |
| The press gave no answer | Look at the page. Pressing again never closes or plans twice. |
| The tester code is lost | **New tester code**. |
| A planned start did not happen | The owners are told why. Plan it again. Nothing starts late behind your back: if the hub was away from before the 15 minutes until after the start, staff first get 5 minutes, and a plan whose time is over does not start. |
| Nobody can sign in to the hub | Open `/maintenance/emergency` on the hub's address, type the emergency code, press the button. It needs no sign-in and no database. It can only open. It also holds back every plan of the next 24 hours, so nothing closes again. Save such a plan again (Change, Save) to use it. |
| The whole hub is away | The systems keep what they last heard: closed stays closed, open stays open. A start is only kept when the hub was still there about 4 minutes before it; otherwise the notice may cover the screens for a minute and a half, and then the system stays open. When the hub comes back during that maintenance, staff first get a new 5-minute warning, then the system closes, and the owners are told the new time: press **Stop, keep it open** if you do not want that. When the maintenance would be over by then, it is dropped and the system stays open. To open a closed system without the hub, set `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL` on its own server to a time at most 24 hours ahead, for example `2027-01-09T23:30+08:00`. Houzs ERP (which also opens the 2990 POS) and Houzs Connect each have their own. |
| The hub is back after a forced opening | Press **Open again** in the hub **before that time ends**. Otherwise the system closes again. Then take the setting away. |
| The emergency code may have been seen | **Make a new code**. The old one stops working. |

## Page to print

Keep it where the owners are, not on a system that can be closed.

- Hub: ____________________ then Maintenance
- Nobody can sign in: ____________________`/maintenance/emergency`
- Emergency code: ____________________ made on: ______________
- The hub is away: setting `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL`, a time within 24 hours, on the server of Houzs ERP and on the server of Houzs Connect. Who can set it: ____________________
- It ends by itself. Press **Open again** in the hub before then.
- Who may switch: ____________________
- Who to call when a system does not come back: ____________________

## Rehearsal

First with the test copies of Houzs ERP and Houzs Connect, which stand under **Test copies** once they have the switch. The 2990 test tablets follow the ERP's test copy. Then with each live system, for 5 minutes, at a quiet time.

1. Plan it for 20 minutes ahead. Change the time. Cancel it. Plan it again.
2. Someone types in an order and does not save. At 15 minutes the strip shows.
3. At the start the cover shows, on a computer, a phone and a tablet. What was typed is still behind it.
4. Wait for Safe to start. Note how long it took.
5. Make a tester code, go in with it, and save something.
6. Press 30 minutes more. Look that the cover says the new time.
7. Open again. Houzs Connect follows. The order that was being typed can be saved.
8. Close again, and open it with the emergency code from a phone that is not signed in. Make a new code afterwards.
9. Once with **Open by itself**, for 5 minutes, without touching anything.

## How it is built

- One Durable Object, `MaintenanceSwitch` (`backend/src/maintenance.ts`), holds the whole state: what is closed, the plans, the checks, the emergency code as a fingerprint, the history and the notices still to be sent. It does not need the hub's database. Every press is one write with its history line, and one timer wakes it for the next thing that has to happen. The five-minute round of the hub is the second chance.
- Rules, without storage or network, in `backend/src/services/maintenance/`: `switch-rules.ts` (close, open, confirm, open by itself), `plan-rules.ts` (plans and what is announced), `due-notices.ts`, `bad-times.ts`, `systems.ts` (every system with its addresses, its test copy, and what closes along).
- What the clock changed is settled whenever somebody asks, so the public answer is right even when the timer is late.
- A press names the window or the version of the plan it was shown. If that changed, it is refused. It also carries its own id, so the same press sent twice counts once.
- The 2990 POS has no address of its own. It reads the ERP's, so the hub counts it as closed when the ERP is.
- The AI connector can neither read nor press the switch. Presses ask for the password or the sign-in code again, and stand in the audit trail too.

### What the systems read

`GET /api/system-upgrade/state`, public, no database:

```json
{ "v": 1, "now": "...", "systems": { "HC": {
  "on": true, "startsAt": "...", "serverClosesAt": "...", "expectedEndAt": "...", "endedAt": null,
  "windowId": "...", "changedAt": 1767500000000, "note": { "en": "...", "zh": "" }, "testerHash": null,
  "announceFrom": null, "cancelled": null } } }
```

- A plan is `on: true` with a later `startsAt`, only from `announceFrom`. Before 15 minutes to the start a system shows it as news and stays open; `note` is empty until then.
- `cancelled: { startsAt, expectedEndAt }` with `on: false` says that an announced plan is off, until its old start.
- A changed end keeps `windowId`, `startsAt` and `serverClosesAt`. `changedAt` only ever goes up.
- If the store cannot be read the address answers 503, never "everything is open". A system then keeps what it knows.

### What the hub asks

`GET /api/system-upgrade?detail=1` of each system: `state` (`open`, `soon`, `closed`), `changedAt` (from the hub's state), `ready` and `missing` (must be true to be closed), `forcedOpen` and `forcedOpenUntil`, `held` and `failed` (`null` when they could not be counted; the last count stays). `covered: false` means the switch is not turned on there. And the database: `/health/db` of Houzs ERP, `/api/health/db` of Houzs Connect.

A new system: add it to `systems.ts`, and it shows as Not covered yet until its address answers.
