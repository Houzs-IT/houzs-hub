import type { ReactNode } from "react";
import { Alert } from "./Alert";
import type { MaintenanceSystem } from "./maintenance-api";
import { sayTime } from "./maintenance-times";

export const isOpeningUp = (system: MaintenanceSystem): boolean => !system.isOn && system.isJoined && system.changedAt > 0 && !system.isConfirmed;
export const needsSomebody = (system: MaintenanceSystem): boolean => system.isOn || isOpeningUp(system) || system.failed > 0;

// What somebody has to know about a system, whether it is open or closed.
export function SystemNotes({ system, nowMs }: { system: MaintenanceSystem; nowMs: number }) {
  const notes: ReactNode[] = [];
  if (system.isForcedOpen) notes.push(<Alert tone="red" key="forced">Forced open on its own server{system.forcedOpenUntil && ` until ${sayTime(system.forcedOpenUntil, nowMs)}`}. {system.isOn && "Press Open again here before that ends, or it closes again."}</Alert>);
  if (isOpeningUp(system)) notes.push(<Alert tone="orange" key="opening">Waiting for the system to say it is open.</Alert>);
  if (!system.isOn && !system.follows && system.isJoined && system.notReady) notes.push(<Alert tone="orange" key="ready"><b>{system.notReady.name} is not ready to be closed.</b> {system.notReady.missing.join(" ")}</Alert>);
  if (system.failed > 0) notes.push(<Alert tone="red" key="failed">{system.failed} {system.failed === 1 ? "message" : "messages"} could not be put in. Somebody has to look at {system.failed === 1 ? "it" : "them"}.</Alert>);
  if (!system.isOn && system.held > 0) notes.push(<Alert tone="orange" key="held">{system.held} waiting {system.held === 1 ? "message is" : "messages are"} being put in now.</Alert>);
  return <>{notes}</>;
}
