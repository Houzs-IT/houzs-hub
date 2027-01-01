// The one place a failed request becomes a sentence: what happened, and what to do next.

// The pages by the name the menu shows.
const PAGE_NAMES: Record<string, string> = {
  "/tickets": "Tickets",
  "/board": "Board",
  "/queue": "My queue",
  "/notifications": "Notifications",
  "/reports": "Reports",
  "/meetings": "Meetings",
  "/billing": "System billing",
  "/users": "Users",
  "/roles": "Roles",
  "/integrations": "Integrations",
  "/health": "System health",
  "/maintenance": "Maintenance",
  "/group-report": "Group report",
  "/audit": "Audit trail",
  "/ai-connector": "AI Connector",
};

const KNOWN: Record<string, string> = {
  conflict: "That time is taken.",
  temporarily_unavailable: "The IT Hub is busy. Wait a minute and try again.",
  slow_down: "Too many tries. Wait a minute and try again.",
};

export const NO_ANSWER_TO_READ = "Could not reach the IT Hub. Check your internet connection and try again.";
export const NO_ANSWER_TO_WRITE = "No answer came back from the IT Hub, so this may still have been saved. Refresh and check before trying again.";

// A code, a field name or a status number is not a sentence. An email address inside one may hold any of those marks.
const isSentence = (message: string): boolean => / /.test(message) && !/[_={}]|\b[a-z]+[A-Z][a-z]|HTTP \d/.test(message.replace(/\S+@\S+/g, ""));

export function sayError(status: number, message: unknown, pathname = location.pathname): string {
  const given = typeof message === "string" ? message.trim() : "";
  if (Object.hasOwn(KNOWN, given)) return KNOWN[given];
  if (status === 401) return "You are signed out. Sign in again.";
  if (status === 403 && (!isSentence(given) || /^(You do not have permission|Forbidden)/i.test(given))) {
    const page = PAGE_NAMES[`/${pathname.split("/")[1] ?? ""}`];
    return `You do not have permission to ${page ? `use this on the ${page} page` : "do this"}. Ask your IT Hub admin to give it to you, or go back using the menu.`;
  }
  if (given === "Not found") return "This could not be found. It may have been removed. Refresh the page and try again.";
  if (isSentence(given)) return given.replace(/^./, (first) => first.toUpperCase());
  return "Something went wrong. Please try again, or tell IT.";
}
