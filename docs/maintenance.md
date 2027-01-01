# The maintenance switch

Closes a system while it is being upgraded. Everyone using it or opening it, on a computer, a phone or in the app, sees "Under maintenance" until somebody opens it again. **Admin, Maintenance** in the hub, for the people named in `MAINTENANCE_OWNERS`; whoever may see System health can look.

## Before the first time

1. Set the secret `MAINTENANCE_OWNERS` (see README): the user ids, comma separated. Until it is set nobody can switch anything.
2. Each system has to have the switch in its own code. Until every one of its addresses answers, its card says "Not covered yet" and it cannot be closed.
3. On the page, press **Make the code** under Emergency code. It is shown once. Keep it outside the hub.
4. Close and open each system once at a quiet time. "Close all systems" works after every covered system had its own try.

## Closing and opening

- **In 5 minutes** warns staff to save, then covers the screen. **Now** covers it at once. Either way the server takes saves for another 90 seconds, so that one already running can finish.
- Wait for **Safe to start** before touching anything. It needs three right answers in a row from every address of every system in the press, and two minutes after the server closed. If a system loses its switch in the middle of the work, the card turns red, Safe to start goes away and the owners are told.
- **Nothing opens by itself.** At the planned end, and every 30 minutes after it, the owners get a bell notice and an email.
- Closing Houzs ERP also closes the 2990 POS (same server) and Houzs Connect (same database). Opening goes Houzs ERP first; Houzs Connect follows once Houzs ERP says it is open. If Houzs ERP never says so, **Open it now** on the Houzs Connect card opens it.
- Health alarms of a closed system are quiet from the start until 15 minutes after it opened. Its mail sync is not started meanwhile.

## When nobody can sign in

- **The hub's database is away, the hub answers:** open `/maintenance/emergency`, type the emergency code, press **Open again**. That page needs no sign-in and no database, and can never close a system. Wrong codes are answered slowly, but never lock the right one out.
- **The whole hub is away:** the systems keep the last state they know. Each has its own server setting, `SYSTEM_UPGRADE_FORCE_OPEN_UNTIL`, which opens it without the hub.

## For developers

- State: `GET /api/system-upgrade/state`, public, no database. Kept in the Durable Object `MaintenanceSwitch` (`backend/src/maintenance.ts`); the rules are in `backend/src/services/maintenance/switch-rules.ts` and the systems with their addresses in `systems.ts` beside it.
- If the store cannot be read the address answers 503, never an empty "everything is open". A system treats that like a hub it cannot reach.
- The hub asks each system `GET /api/system-upgrade?detail=1` and expects `{"state": "open" | "soon" | "closed", "changedAt": <ms>, "held": <count>, "failed": <count>}`. A `covered: false` beside it means the switch is not turned on there yet, and the card says "Not covered yet". `changedAt` is the one from the hub's state; `changedAt`, `held` and `failed` may be left out; a count of `null` means it could not be read, and the last one stays.
- The AI connector can neither read nor press the switch.
