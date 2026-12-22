import { asRecord, num, type UnknownRecord } from "./coerce.ts";
import { escapeHtml } from "./html.ts";
import { MALAYSIA_UTC_OFFSET_MS } from "../malaysia-time.ts";

export { escapeHtml };

export const PROACTIVE_CONFIG = {
  // On the half hour: the check runs twice an hour.
  briefDefaultTime: "08:00",
  // A brief not sent within this many hours of its time (the hub was down) is skipped for the day.
  briefLateCutoffHours: 4,
  maxBriefsPerTick: 15,
  alerts: {
    urgentUnassignedHours: 1,
    // "Newly" past SLA = at most this many hours over its target (so it alerts once, not every day).
    newlyPastSlaHours: 24,
    hoursMyt: { from: 8, to: 20 },
    maxLinesPerEmail: 10,
    maxPeoplePerTick: 15,
  },
} as const;

export const TICK_BUDGET_MS = 20_000;
// A person's alerts are not re-checked within this many minutes (two ticks close together).
export const MIN_ALERT_GAP_MIN = 25;

export type BriefDays = "weekdays" | "daily";
export type Subscription = { userId: number; briefEnabled: boolean; briefTime: string; briefDays: BriefDays; alertsEnabled: boolean };

export const DEFAULT_SUBSCRIPTION: Omit<Subscription, "userId"> = {
  briefEnabled: false,
  briefTime: PROACTIVE_CONFIG.briefDefaultTime,
  briefDays: "weekdays",
  alertsEnabled: false,
};

export type MytNow = { day: string; hhmm: string; minutes: number; weekday: number };

// Malaysia wall-clock parts (UTC+8, no daylight saving). weekday: 0 = Sunday ... 6 = Saturday.
export function mytNow(nowMs: number = Date.now()): MytNow {
  const malaysiaTime = new Date(nowMs + MALAYSIA_UTC_OFFSET_MS);
  const hours = malaysiaTime.getUTCHours();
  const minutes = malaysiaTime.getUTCMinutes();
  return { day: malaysiaTime.toISOString().slice(0, 10), hhmm: `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`, minutes: hours * 60 + minutes, weekday: malaysiaTime.getUTCDay() };
}

export function plusDays(day: string, dayCount: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + dayCount);
  return date.toISOString().slice(0, 10);
}

const str = (value: unknown): string => (value === null || value === undefined ? "" : String(value));
const asRecordList = (value: unknown): UnknownRecord[] => (Array.isArray(value) ? (value as UnknownRecord[]).filter((entry) => entry && typeof entry === "object") : []);

const TIME_RE = /^([01]\d|2[0-3]):(00|30)$/;

export function parseSubscriptionInput(body: unknown, userId: number): { ok: true; value: Subscription } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send the settings as an object." };
  const input = body as UnknownRecord;
  const readBoolean = (field: string, defaultValue: boolean): boolean | null => (input[field] === undefined ? defaultValue : typeof input[field] === "boolean" ? (input[field] as boolean) : null);
  const briefEnabled = readBoolean("briefEnabled", DEFAULT_SUBSCRIPTION.briefEnabled);
  const alertsEnabled = readBoolean("alertsEnabled", DEFAULT_SUBSCRIPTION.alertsEnabled);
  if (briefEnabled === null) return { ok: false, error: "briefEnabled must be true or false." };
  if (alertsEnabled === null) return { ok: false, error: "alertsEnabled must be true or false." };
  const briefTime = input.briefTime === undefined ? DEFAULT_SUBSCRIPTION.briefTime : str(input.briefTime);
  if (!TIME_RE.test(briefTime)) return { ok: false, error: "briefTime must be HH:MM on the hour or half hour (Malaysia time), e.g. 08:00 or 07:30." };
  const briefDays = input.briefDays === undefined ? DEFAULT_SUBSCRIPTION.briefDays : str(input.briefDays);
  if (briefDays !== "weekdays" && briefDays !== "daily") return { ok: false, error: "briefDays must be weekdays or daily." };
  return { ok: true, value: { userId, briefEnabled, briefTime, briefDays, alertsEnabled } };
}

export function subscriptionFromRow(row: UnknownRecord): Subscription {
  const time = str(row.brief_time);
  return {
    userId: num(row.user_id),
    briefEnabled: num(row.brief_enabled) === 1 || row.brief_enabled === true,
    briefTime: TIME_RE.test(time) ? time : PROACTIVE_CONFIG.briefDefaultTime,
    briefDays: str(row.brief_days) === "daily" ? "daily" : "weekdays",
    alertsEnabled: num(row.alerts_enabled) === 1 || row.alerts_enabled === true,
  };
}

// "Already sent today" is the store's claim, not this.
export function isBriefDue(subscription: Subscription, now: MytNow, cutoffHours: number = PROACTIVE_CONFIG.briefLateCutoffHours): boolean {
  if (!subscription.briefEnabled) return false;
  if (subscription.briefDays === "weekdays" && (now.weekday === 0 || now.weekday === 6)) return false;
  const timeMatch = TIME_RE.exec(subscription.briefTime);
  if (!timeMatch) return false;
  const briefStartMinutes = Number(timeMatch[1]) * 60 + Number(timeMatch[2]);
  return now.minutes >= briefStartMinutes && now.minutes < briefStartMinutes + cutoffHours * 60;
}

export function inAlertHours(now: MytNow, hours: { from: number; to: number } = PROACTIVE_CONFIG.alerts.hoursMyt): boolean {
  const hour = Math.floor(now.minutes / 60);
  return hour >= hours.from && hour < hours.to;
}

export const isMonday = (now: MytNow): boolean => now.weekday === 1;

export function pickTickWork<T extends Subscription & { lastAlertCheckAt: string }>(subscriptions: T[], now: MytNow, briefedToday: Set<number>, nowMs: number = Date.now()): { briefs: T[]; alerts: T[] } {
  const briefs = subscriptions.filter((subscription) => isBriefDue(subscription, now) && !briefedToday.has(subscription.userId)).slice(0, PROACTIVE_CONFIG.maxBriefsPerTick);
  const alerts = inAlertHours(now)
    ? subscriptions
        .filter((subscription) => subscription.alertsEnabled)
        .filter((subscription) => !subscription.lastAlertCheckAt || nowMs - Date.parse(subscription.lastAlertCheckAt) >= MIN_ALERT_GAP_MIN * 60_000)
        .sort((a, b) => (a.lastAlertCheckAt || "").localeCompare(b.lastAlertCheckAt || ""))
        .slice(0, PROACTIVE_CONFIG.alerts.maxPeoplePerTick)
    : [];
  return { briefs, alerts };
}

export type AlertKind = "urgent" | "sla" | "health";
export type Alert = { key: string; kind: AlertKind; title: string; detail: string; link: string };

// A tool the person may not use arrives as null and yields nothing, so an alert never shows what their role cannot see.
export function computeAlerts(input: { overdue: unknown; health: unknown; origin: string; cfg?: Partial<typeof PROACTIVE_CONFIG.alerts> }): Alert[] {
  const thresholds = { ...PROACTIVE_CONFIG.alerts, ...(input.cfg ?? {}) };
  const alerts: Alert[] = [];
  const url = (ticket: UnknownRecord) => str(ticket.url) || `${input.origin}/tickets/${encodeURIComponent(str(ticket.code))}`;
  if (input.overdue) {
    const overdueAnswer = asRecord(input.overdue);
    for (const ticket of asRecordList(asRecord(overdueAnswer.urgentUnassigned).tickets)) {
      if (!str(ticket.code) || num(ticket.hoursUsed) < thresholds.urgentUnassignedHours) continue;
      alerts.push({
        key: `urgent:${str(ticket.code)}`,
        kind: "urgent",
        title: `${str(ticket.code)} is urgent and nobody is assigned`,
        detail: [str(ticket.title), str(ticket.system), `open ${Math.round(num(ticket.hoursUsed))} h`].filter(Boolean).join(" · "),
        link: url(ticket),
      });
    }
    for (const ticket of asRecordList(asRecord(overdueAnswer.pastSla).tickets)) {
      const hoursOver = num(ticket.hoursOver);
      if (!str(ticket.code) || hoursOver < 0 || hoursOver > thresholds.newlyPastSlaHours) continue;
      alerts.push({
        key: `sla:${str(ticket.code)}`,
        kind: "sla",
        title: `${str(ticket.code)} is past its SLA`,
        detail: [str(ticket.title), str(ticket.system), `${str(ticket.priority) || "low"} priority, ${num(ticket.slaHours)} h target`, str(ticket.assignee) || "unassigned"].filter(Boolean).join(" · "),
        link: url(ticket),
      });
    }
  }
  if (input.health) {
    for (const downSystem of asRecordList(asRecord(input.health).down)) {
      const name = str(downSystem.name);
      if (!name) continue;
      alerts.push({
        key: `health:${name}`,
        kind: "health",
        title: `${name} is failing its health check`,
        detail: [str(downSystem.system), str(downSystem.error), downSystem.downSince ? `since ${str(downSystem.downSince).slice(0, 16).replace("T", " ")} UTC` : ""].filter(Boolean).join(" · "),
        link: `${input.origin}/health`,
      });
    }
  }
  return alerts;
}

export function alertsToSend(alerts: Alert[], sentToday: Set<string>): Alert[] {
  const seen = new Set<string>();
  return alerts.filter((alert) => {
    if (seen.has(alert.key) || sentToday.has(alert.key)) return false;
    seen.add(alert.key);
    return true;
  });
}


const escapeValue = (value: unknown) => escapeHtml(str(value));
const FONT = "-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif";

type Line = { text: string; link?: string; sub?: string };
type Section = { title: string; count: number | null; lines: Line[]; unavailable?: string; empty?: string };

function shell(title: string, intro: string, body: string, foot: { settingsUrl: string; unsubscribeUrl: string; test?: boolean }): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeValue(title)}</title></head>
<body style="margin:0;background:#F4F5F7;font-family:${FONT};color:#1F2328">
<div style="max-width:640px;margin:0 auto;padding:20px 16px">
${foot.test ? `<div style="background:#FFF4D6;border:1px solid #E8C766;border-radius:8px;padding:8px 12px;font-size:13px;margin-bottom:12px">Test brief: sent only to you, on request.</div>` : ""}
<h1 style="font-size:20px;margin:0 0 4px">${escapeValue(title)}</h1>
<p style="margin:0 0 16px;color:#57606A;font-size:14px">${intro}</p>
${body}
<p style="margin:24px 0 0;color:#6E7781;font-size:12px;line-height:1.5">Built from what your own Houzs IT Hub login can see. <a href="${escapeValue(foot.settingsUrl)}" style="color:#6E7781">Change these emails</a>${foot.unsubscribeUrl ? ` · <a href="${escapeValue(foot.unsubscribeUrl)}" style="color:#6E7781">Unsubscribe</a>` : ""}</p>
</div></body></html>`;
}

function sectionHtml(section: Section): string {
  const head = `<h2 style="font-size:15px;margin:0 0 6px">${escapeValue(section.title)}${section.count !== null ? ` <span style="color:#57606A;font-weight:400">(${section.count})</span>` : ""}</h2>`;
  if (section.unavailable) return `<div style="background:#fff;border:1px solid #D0D7DE;border-radius:10px;padding:12px 14px;margin:0 0 12px">${head}<p style="margin:0;color:#57606A;font-size:13px">${escapeValue(section.unavailable)}</p></div>`;
  const items = section.lines.length
    ? `<ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.5">${section.lines
        .map((sectionLine) => `<li>${sectionLine.link ? `<a href="${escapeValue(sectionLine.link)}" style="color:#0969DA">${escapeValue(sectionLine.text)}</a>` : escapeValue(sectionLine.text)}${sectionLine.sub ? `<br><span style="color:#57606A;font-size:12px">${escapeValue(sectionLine.sub)}</span>` : ""}</li>`)
        .join("")}</ul>`
    : `<p style="margin:0;color:#57606A;font-size:13px">${escapeValue(section.empty ?? "Nothing here.")}</p>`;
  return `<div style="background:#fff;border:1px solid #D0D7DE;border-radius:10px;padding:12px 14px;margin:0 0 12px">${head}${items}</div>`;
}

function sectionText(section: Section): string {
  if (section.unavailable) return `${section.title}: ${section.unavailable}`;
  const head = `${section.title}${section.count !== null ? ` (${section.count})` : ""}`;
  return [head, ...(section.lines.length ? section.lines.map((sectionLine) => `- ${sectionLine.text}${sectionLine.link ? ` ${sectionLine.link}` : ""}`) : [`- ${section.empty ?? "Nothing here."}`])].join("\n");
}

const ticketLine = (ticket: UnknownRecord): Line => ({
  text: `${str(ticket.code)} ${str(ticket.title)}`.trim(),
  link: str(ticket.url) || undefined,
  sub: [str(ticket.system), str(ticket.priority) && `${str(ticket.priority)} priority`, str(ticket.status).replace(/_/g, " "), ticket.ageDays !== undefined ? `${num(ticket.ageDays)} d old` : ""].filter(Boolean).join(" · "),
});

function briefSection(title: string, part: unknown, toLine: (entry: UnknownRecord) => Line, empty: string): Section {
  const partRecord = asRecord(part);
  if (typeof partRecord.unavailable === "string") return { title, count: null, lines: [], unavailable: partRecord.unavailable };
  return { title, count: num(partRecord.count), lines: asRecordList(partRecord.top).slice(0, 5).map(toLine), empty };
}

const gapCount = (value: unknown): number => num(asRecord(value).total);

export function gapSections(gaps: unknown, origin: string): Section[] {
  const gapsRecord = asRecord(gaps);
  const sections: Section[] = [];
  const area = (title: string, part: unknown, rows: [string, string][], link: string) => {
    const partRecord = asRecord(part);
    if (typeof partRecord.unavailable === "string") return; // no access: left out of the brief
    const found = rows.map(([gapKey, label]) => ({ label, count: gapCount(partRecord[gapKey]) })).filter((gap) => gap.count > 0);
    sections.push({ title, count: found.reduce((total, gap) => total + gap.count, 0), lines: found.map((gap) => ({ text: `${gap.label}: ${gap.count}`, link })), empty: "Nothing missing." });
  };
  area("Data gaps: tickets", gapsRecord.tickets, [["noAssignee", "Open tickets with no assignee"], ["noModule", "Open tickets with no module"]], `${origin}/tickets`);
  area(
    "Data gaps: system billing",
    gapsRecord.billing,
    [
      ["noAmount", "Active charges with no amount"],
      ["noCard", "Active charges with no card"],
      ["noSystem", "Active charges with no system"],
      ["noAccount", "Active charges with no account"],
      ["neverChecked", "Charges never checked"],
      ["notConfirmed", "Charges still to confirm"],
    ],
    `${origin}/billing`,
  );
  area(
    "Data gaps: account ownership",
    gapsRecord.accounts,
    [
      ["noMainOwner", "Accounts with no main owner"],
      ["noItAccess", "Accounts with no IT access"],
      ["noBillsTo", "Accounts with no bills-to"],
    ],
    `${origin}/billing?tab=accounts`,
  );
  return sections;
}

export function buildBriefEmail(input: { brief: unknown; gaps: unknown | null; name: string; date: string; origin: string; settingsUrl: string; unsubscribeUrl: string; test?: boolean }) {
  const briefRecord = asRecord(input.brief);
  const sections: Section[] = [
    briefSection("My open tickets", briefRecord.myOpenTickets, ticketLine, "No open tickets assigned to you."),
    briefSection("Urgent tickets nobody is assigned to", briefRecord.unassignedHighPriority, ticketLine, "None."),
    briefSection("My meetings today", briefRecord.myMeetingsToday, (meeting) => ({ text: `${str(meeting.time)} ${str(meeting.title)}`.trim(), link: `${input.origin}/meetings`, sub: str(meeting.organizer) ? `organised by ${str(meeting.organizer)}` : undefined }), "No meetings today."),
    briefSection(
      "Unread notifications",
      briefRecord.unreadNotifications,
      (notification) => ({ text: `${str(notification.ticket)} ${str(notification.title)}`.trim(), link: str(notification.ticket) ? `${input.origin}/tickets/${encodeURIComponent(str(notification.ticket))}` : `${input.origin}/notifications`, sub: [str(notification.what).replace(/_/g, " "), str(notification.by)].filter(Boolean).join(" · ") }),
      "Nothing unread.",
    ),
  ];
  const mine = asRecord(briefRecord.myOpenTickets);
  if (typeof mine.unavailable !== "string" && (num(mine.highPriority) || num(mine.openOver7Days))) {
    sections[0]!.lines.unshift({ text: `${num(mine.highPriority)} high priority · ${num(mine.openOver7Days)} open over 7 days · ${num(mine.waitingOnReporter)} waiting on the reporter` });
  }
  const gaps = input.gaps ? gapSections(input.gaps, input.origin) : [];
  const allSections = [...sections, ...gaps];
  const items = sections.reduce((total, section) => total + (section.count ?? 0), 0);
  const subject = `${input.test ? "[Test] " : ""}Your IT Hub brief for ${input.date}: ${items} item${items === 1 ? "" : "s"}`;
  const intro = `Good morning${input.name ? `, ${escapeValue(input.name)}` : ""}. Here is what needs you today${gaps.length ? ", plus this week's data gaps" : ""}.`;
  const html = shell(`IT Hub brief, ${input.date}`, intro, allSections.map(sectionHtml).join("\n"), input);
  const text = [`IT Hub brief, ${input.date}`, "", ...allSections.map(sectionText).flatMap((sectionBlock) => [sectionBlock, ""]), `Change these emails: ${input.settingsUrl}`, input.unsubscribeUrl ? `Unsubscribe: ${input.unsubscribeUrl}` : ""].join("\n").trim();
  return { subject, html, text, items };
}

const KIND_TITLE: Record<AlertKind, string> = { urgent: "Urgent tickets with nobody assigned", sla: "Tickets newly past their SLA", health: "Systems failing their health check" };

export function buildAlertEmail(input: { alerts: Alert[]; name: string; date: string; settingsUrl: string; unsubscribeUrl: string; maxLines?: number }) {
  const maxLines = input.maxLines ?? PROACTIVE_CONFIG.alerts.maxLinesPerEmail;
  const shown = input.alerts.slice(0, maxLines);
  const sections: Section[] = (["health", "urgent", "sla"] as AlertKind[])
    .map((kind) => ({ title: KIND_TITLE[kind], count: input.alerts.filter((alert) => alert.kind === kind).length, lines: shown.filter((alert) => alert.kind === kind).map((alert) => ({ text: alert.title, link: alert.link, sub: alert.detail })) }))
    .filter((section) => section.count > 0);
  const more = input.alerts.length - shown.length;
  const first = input.alerts[0];
  const subject = `IT Hub alert: ${first ? first.title : "nothing new"}${input.alerts.length > 1 ? ` and ${input.alerts.length - 1} more` : ""}`;
  const body = sections.map(sectionHtml).join("\n") + (more > 0 ? `<p style="font-size:13px;color:#57606A">And ${more} more: open the hub to see them all.</p>` : "");
  const html = shell("IT Hub alert", `${input.name ? `${escapeValue(input.name)}, ` : ""}${input.alerts.length} new alert${input.alerts.length === 1 ? "" : "s"} on ${escapeValue(input.date)}. Each alert is sent at most once a day.`, body, input);
  const text = [`IT Hub alert, ${input.date}`, "", ...sections.map(sectionText).flatMap((sectionBlock) => [sectionBlock, ""]), more > 0 ? `And ${more} more.` : "", `Change these emails: ${input.settingsUrl}`, input.unsubscribeUrl ? `Unsubscribe: ${input.unsubscribeUrl}` : ""].filter((l, i, a) => l || a[i - 1]).join("\n").trim();
  return { subject, html, text };
}

export function thresholdsForDisplay(): string[] {
  const alertConfig = PROACTIVE_CONFIG.alerts;
  return [
    `An urgent (high-priority) ticket with nobody assigned for more than ${alertConfig.urgentUnassignedHours} hour.`,
    `A ticket newly past its SLA (the Reports page's rule: high 24 h, medium 3 days, low 7 days), up to ${alertConfig.newlyPastSlaHours} hours after it passed.`,
    "A system failing its health check (only if you may see System health).",
    `Alerts are checked ${alertConfig.hoursMyt.from}:00 to ${alertConfig.hoursMyt.to}:00 Malaysia time, about every 30 minutes; each alert is emailed at most once a day.`,
    `The morning brief goes out at your time (or up to ${PROACTIVE_CONFIG.briefLateCutoffHours} hours late if the hub was down). Monday's brief adds the data gaps.`,
  ];
}
