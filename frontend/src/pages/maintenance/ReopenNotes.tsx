import { useEffect, useState } from "react";
import { api } from "../../api/client";
import { Alert } from "./Alert";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayTime } from "./maintenance-times";

// What somebody should know before staff come back in. None of it stops them from opening.
export function ReopenNotes({ system, nowMs }: { system: MaintenanceSystem; nowMs: number }) {
  const [isDatabaseAnswering, setIsDatabaseAnswering] = useState<boolean | null>(null);
  useEffect(() => {
    api<{ isAnswering: boolean }>(`/maintenance/database?system=${encodeURIComponent(system.code)}`)
      .then((answer) => setIsDatabaseAnswering(answer.isAnswering))
      .catch(() => setIsDatabaseAnswering(null));
  }, [system.code]);
  const hasStarted = Date.parse(system.startsAt ?? "") <= nowMs;
  return (
    <>
      <p>{hasStarted ? "Staff can work again within a minute." : "It has not closed yet. Staff go on working, and the warning goes away."}</p>
      {system.safeSince && <Alert tone="orange">Work may have begun at {sayTime(system.safeSince, nowMs)}. Ask the person doing it before you open.</Alert>}
      {hasStarted && isDatabaseAnswering === false && <Alert tone="red">The database gives no answer. Staff will see errors.</Alert>}
      {system.code.startsWith("HC") && hasStarted && <p className="text-meta text-ink-subtle">Houzs Connect opens by itself a moment later, once Houzs ERP says it is open.</p>}
    </>
  );
}
