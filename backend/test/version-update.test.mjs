import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { addWorkProbe, AWAY_MS, CHECK_EVERY_MS, IDLE_MS, LATER_MS, RELOAD_GAP_MS, SAVE_SETTLE_MS, startVersionWatch, TRIED_KEY } from "../../frontend/src/lib/version-update.ts";

const passTurn = () => new Promise((resolve) => setTimeout(resolve, 5));

function makeField(tagName, type, value = "") {
  return { tagName, type, value, checked: false, files: [], isConnected: true, isKept: false, closest(selector) { return selector === "[data-kept]" && this.isKept ? this : null; } };
}

// What a click lands on: inside a link or not.
const makeTarget = (tagName, { isInLink = false } = {}) => ({ tagName, closest: (selector) => (selector === "a[href]" && isInLink ? {} : null) });

const readSource = (file) => readFileSync(new URL(`../../frontend/src/${file}`, import.meta.url), "utf8");

// A tab that has been open for longer than the reload gap, on a release older than the live one.
async function openTab({ path = "/tickets", search = "?system=demo", ageMs = RELOAD_GAP_MS + 1, liveBuild = "new-build", stored = new Map(), isStorageRefused = false } = {}) {
  const tab = { clock: 1_000_000_000, liveBuild, reloads: [], isConfirmed: false, questions: [], answerSave: null, stored };
  const listeners = new Map();
  let tick = null;
  const doc = {
    visibilityState: "visible",
    activeElement: null,
    openDialog: null,
    querySelector: () => doc.openDialog,
    addEventListener: (name, listener) => listeners.set(name, [...(listeners.get(name) ?? []), listener]),
    removeEventListener: (name) => listeners.delete(name),
  };
  const location = { pathname: path, search, reload: () => tab.reloads.push(location.pathname + location.search) };
  const refuse = () => {
    throw new Error("refused");
  };
  const win = {
    location,
    performance: { timeOrigin: tab.clock - ageMs },
    sessionStorage: isStorageRefused ? { getItem: refuse, setItem: refuse } : { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
    setInterval: (callback) => (tick = callback),
    clearInterval: () => {},
    confirm: (question) => {
      tab.questions.push(question);
      return tab.isConfirmed;
    },
    fetch: (address, init) => {
      if (address === "/version.json") {
        if (tab.isAnswerHeld) return new Promise((resolve) => (tab.answerVersion = () => resolve(Response.json({ build: tab.liveBuild }))));
        if (tab.liveBuild === null) return Promise.resolve(new Response("<html>", { status: 200 }));
        return Promise.resolve(Response.json({ build: tab.liveBuild }));
      }
      if (init?.method === "POST") return new Promise((resolve) => (tab.answerSave = () => resolve(new Response("{}"))));
      return Promise.resolve(new Response("{}"));
    },
  };
  tab.win = win;
  tab.doc = doc;
  tab.watch = startVersionWatch(win, doc, "old-build", () => tab.clock);
  tab.fire = (name, target) => listeners.get(name)?.forEach((listener) => listener({ type: name, target }));
  tab.pass = async (milliseconds) => {
    tab.clock += milliseconds;
    tick();
    await passTurn();
  };
  tab.comeBackAfter = async (milliseconds) => {
    doc.visibilityState = "hidden";
    tab.fire("visibilitychange");
    tab.clock += milliseconds;
    doc.visibilityState = "visible";
    tab.fire("visibilitychange");
    await passTurn();
  };
  tab.openPage = async (nextPath) => {
    location.pathname = nextPath;
    location.search = "";
    await tab.watch.openPage(nextPath, null);
  };
  // A ticket opens beside the list: same page, only "selected" in the address changes.
  tab.openTicket = async (code) => {
    location.search = `?selected=${code}`;
    await tab.watch.openPage(location.pathname, code);
  };
  await passTurn();
  return tab;
}

const triesEveryMoment = async (tab) => {
  await tab.openPage("/board");
  await tab.comeBackAfter(AWAY_MS);
  await tab.pass(IDLE_MS);
};

test("opening another page applies the new version and stays on that screen", async () => {
  const tab = await openTab();
  assert.equal(tab.reloads.length, 0);
  await tab.openPage("/reports");
  assert.deepEqual(tab.reloads, ["/reports"]);
});

test("a tab or filter change inside a page is not another page", async () => {
  const tab = await openTab();
  tab.win.location.search = "?tab=accounts";
  await tab.watch.openPage("/tickets", null);
  assert.equal(tab.reloads.length, 0);
});

test("coming back after two minutes applies it on the same screen, a shorter absence does not", async () => {
  const tab = await openTab();
  await tab.comeBackAfter(AWAY_MS - 1000);
  assert.equal(tab.reloads.length, 0);
  await tab.comeBackAfter(AWAY_MS);
  assert.deepEqual(tab.reloads, ["/tickets?system=demo"]);
});

test("ten idle minutes apply it, and touching the page starts the wait again", async () => {
  const tab = await openTab();
  await tab.pass(IDLE_MS - CHECK_EVERY_MS);
  tab.fire("scroll");
  await tab.pass(IDLE_MS - CHECK_EVERY_MS);
  assert.equal(tab.reloads.length, 0);
  await tab.pass(CHECK_EVERY_MS);
  assert.equal(tab.reloads.length, 1);
});

test("nothing is checked or applied while hidden", async () => {
  const tab = await openTab();
  tab.doc.visibilityState = "hidden";
  await tab.pass(IDLE_MS);
  await tab.openPage("/reports");
  assert.equal(tab.reloads.length, 0);
});

test("a page younger than two hours is never reloaded by itself", async () => {
  const tab = await openTab({ ageMs: 0 });
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  assert.equal(tab.watch.getState().isBarShown, true);
});

test("an unreadable answer means no new version", async () => {
  const tab = await openTab({ liveBuild: null });
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  assert.equal(tab.watch.getState().isBarShown, false);
});

test("typed text survives, and an emptied box no longer counts", async () => {
  const tab = await openTab();
  const reply = makeField("TEXTAREA", "textarea");
  tab.fire("focusin", reply);
  reply.value = "half a comment";
  tab.fire("input", reply);
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  reply.value = "";
  await tab.openPage("/audit");
  assert.equal(tab.reloads.length, 1);
});

test("a tick made without the cursor entering the box survives", async () => {
  const tab = await openTab();
  const box = makeField("INPUT", "checkbox");
  box.checked = true;
  tab.fire("change", box);
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
});

test("a picked file survives, even after the file box is emptied", async () => {
  const tab = await openTab();
  const picker = makeField("INPUT", "file");
  picker.files = [{ name: "sample.pdf" }];
  tab.fire("change", picker);
  picker.files = [];
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
});

test("files or replies the screen holds survive every moment", async () => {
  const tab = await openTab();
  const release = addWorkProbe(() => true);
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  release();
  await tab.comeBackAfter(AWAY_MS);
  assert.equal(tab.reloads.length, 1);
});

test("an open dialog and a cursor in a field wait", async () => {
  const tab = await openTab();
  tab.doc.openDialog = {};
  await triesEveryMoment(tab);
  tab.doc.openDialog = null;
  tab.doc.activeElement = makeField("INPUT", "search");
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
});

test("a save in flight is not cut, and one just finished waits ten seconds", async () => {
  const tab = await openTab();
  const saving = tab.win.fetch("/api/v1/dev/tickets", { method: "POST" });
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  tab.answerSave();
  await saving;
  tab.clock += SAVE_SETTLE_MS - 1000;
  await tab.openPage("/reports");
  assert.equal(tab.reloads.length, 0);
  tab.clock += 1000;
  await tab.openPage("/audit");
  assert.deepEqual(tab.reloads, ["/audit"]);
});

test("the page's own background writes do not hold it", async () => {
  const tab = await openTab();
  void tab.win.fetch("/api/v1/dev/presence", { method: "POST" });
  await tab.openPage("/reports");
  assert.equal(tab.reloads.length, 1);
});

test("a version already tried is not tried again, and the bar stays", async () => {
  const stored = new Map();
  const first = await openTab({ stored });
  await first.openPage("/reports");
  assert.equal(stored.get(TRIED_KEY), "new-build");
  const stillOld = await openTab({ stored });
  await triesEveryMoment(stillOld);
  assert.equal(stillOld.reloads.length, 0);
  assert.deepEqual(stillOld.watch.getState(), { isNewer: true, isBarShown: true, isSelfApplying: false });
});

test("no second reload within two hours of the one that just happened", async () => {
  const stored = new Map([[TRIED_KEY, "new-build"]]);
  const tab = await openTab({ stored, ageMs: 0, liveBuild: "newer-build" });
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  tab.clock += RELOAD_GAP_MS;
  await tab.openPage("/audit");
  assert.equal(tab.reloads.length, 1);
});

test("a tab that cannot remember never reloads by itself", async () => {
  const tab = await openTab({ isStorageRefused: true });
  await triesEveryMoment(tab);
  assert.equal(tab.reloads.length, 0);
  assert.equal(tab.watch.getState().isBarShown, true);
});

test("a guest booking is not reloaded in place", async () => {
  const tab = await openTab({ path: "/book/sample", search: "" });
  await tab.comeBackAfter(AWAY_MS);
  await tab.pass(IDLE_MS);
  assert.equal(tab.reloads.length, 0);
  assert.equal(tab.watch.getState().isSelfApplying, false);
});

test("Later hides the bar for half an hour, and Refresh now asks before leaving work", async () => {
  const tab = await openTab({ ageMs: 0 });
  tab.watch.postpone();
  assert.equal(tab.watch.getState().isBarShown, false);
  await tab.pass(LATER_MS);
  assert.equal(tab.watch.getState().isBarShown, true);
  const release = addWorkProbe(() => true);
  tab.watch.refreshNow();
  assert.deepEqual(tab.questions, ["Leave without saving?"]);
  assert.equal(tab.reloads.length, 0);
  tab.isConfirmed = true;
  tab.watch.refreshNow();
  assert.equal(tab.reloads.length, 1);
  release();
});

test("an opened report or preview is not reloaded away by return or idle, only on another page", async () => {
  const tab = await openTab({ path: "/group-report", search: "" });
  // "View" is a plain button; reading inside the frame it opens sends the hub page nothing.
  tab.fire("click", makeTarget("BUTTON"));
  await tab.comeBackAfter(AWAY_MS);
  await tab.pass(IDLE_MS * 3);
  assert.equal(tab.reloads.length, 0);
  assert.equal(tab.watch.getState().isBarShown, true);
  await tab.openPage("/reports");
  assert.deepEqual(tab.reloads, ["/reports"]);
});

for (const [eventName, target] of [["click", makeTarget("SPAN")], ["input", makeTarget("DIV")], ["change", makeTarget("DIV")], ["paste", makeTarget("DIV")], ["drop", makeTarget("DIV")], ["keydown", makeField("INPUT", "search")]]) {
  test(`after a ${eventName} on the screen, return and idle wait`, async () => {
    const tab = await openTab();
    tab.fire(eventName, target);
    await tab.comeBackAfter(AWAY_MS);
    await tab.pass(IDLE_MS);
    assert.equal(tab.reloads.length, 0);
  });
}

test("scrolling, following a link and keys outside a field are not doing something", async () => {
  const tab = await openTab();
  tab.fire("scroll", makeTarget("DIV"));
  tab.fire("click", makeTarget("SPAN", { isInLink: true }));
  tab.fire("keydown", makeTarget("BODY"));
  await tab.pass(IDLE_MS);
  assert.equal(tab.reloads.length, 1);
});

test("the next screen starts untouched", async () => {
  const tab = await openTab({ ageMs: 0 });
  tab.fire("click", makeTarget("BUTTON"));
  await tab.openPage("/reports");
  tab.clock += RELOAD_GAP_MS;
  await tab.pass(IDLE_MS);
  assert.deepEqual(tab.reloads, ["/reports"]);
});

test("a saved field no longer counts as work", async () => {
  const tab = await openTab();
  const nameBox = makeField("INPUT", "text", "Sample Name");
  tab.fire("focusin", nameBox);
  nameBox.value = "Sample Person";
  tab.fire("input", nameBox);
  nameBox.isKept = true;
  tab.watch.refreshNow();
  assert.deepEqual(tab.questions, []);
  await tab.openPage("/reports");
  assert.equal(tab.reloads.length, 2);
});

test("Refresh now does not ask when nothing could be lost", async () => {
  const tab = await openTab();
  tab.fire("click", makeTarget("BUTTON"));
  tab.doc.activeElement = makeField("INPUT", "search");
  const saving = tab.win.fetch("/api/v1/dev/tickets", { method: "POST" });
  tab.answerSave();
  await saving;
  tab.watch.refreshNow();
  assert.deepEqual(tab.questions, []);
  assert.equal(tab.reloads.length, 1);
});

test("Refresh now asks while a save is on its way or a window is open", async () => {
  const tab = await openTab();
  tab.doc.openDialog = {};
  tab.watch.refreshNow();
  tab.doc.openDialog = null;
  void tab.win.fetch("/api/v1/dev/tickets", { method: "POST" });
  tab.watch.refreshNow();
  assert.equal(tab.questions.length, 2);
  assert.equal(tab.reloads.length, 0);
});

test("an internal note choice with nothing unsent does not hold the tab", () => {
  assert.match(readSource("pages/tickets/issue/Composer.tsx"), /useHeldWork\(files\.length > 0 \|\| thenStatus !== null\);/);
});

test("the first password and load error screens show the bar too", () => {
  const earlyScreens = readSource("components/Layout.tsx").split("if (!base)")[0].split("if (firstLogin)")[1];
  assert.equal(earlyScreens.match(/<VersionBar \/>/g)?.length, 2);
});

test("screens whose value is saved or in the address say so", () => {
  const files = [
    "pages/account/AccountPage.tsx",
    "pages/ai-connector/AiBriefCard.tsx",
    "pages/admin/RolesPage.tsx",
    "pages/billing/systems/VendorUsage.tsx",
    "pages/tickets/reports/index.tsx",
    "pages/tickets/ListPage.tsx",
    "pages/meetings/CalendarToolbar.tsx",
  ];
  for (const file of files) assert.match(readSource(file), /data-kept/, file);
});

test("another ticket beside the list starts untouched, without reloading at that moment", async () => {
  const tab = await openTab();
  tab.fire("click", makeTarget("BUTTON"));
  await tab.openTicket("IT-0001");
  assert.equal(tab.reloads.length, 0);
  await tab.comeBackAfter(AWAY_MS);
  assert.deepEqual(tab.reloads, ["/tickets?selected=IT-0001"]);
});

test("a late answer to a page change does not reload a screen already in use", async () => {
  const tab = await openTab();
  tab.isAnswerHeld = true;
  const opening = tab.openPage("/board");
  tab.fire("click", makeTarget("BUTTON"));
  tab.answerVersion();
  await opening;
  assert.equal(tab.reloads.length, 0);
  tab.isAnswerHeld = false;
  await tab.openPage("/reports");
  assert.deepEqual(tab.reloads, ["/reports"]);
});

test("a ticket opened while a page change is still being checked is not reloaded at once", async () => {
  const tab = await openTab();
  tab.isAnswerHeld = true;
  const opening = tab.openPage("/board");
  tab.fire("click", makeTarget("BUTTON"));
  const switching = tab.openTicket("IT-0001");
  tab.answerVersion();
  await Promise.all([opening, switching]);
  assert.equal(tab.reloads.length, 0);
});

test("pages outside the layout get the bar above them, never floating over a button", () => {
  assert.doesNotMatch(readSource("components/VersionBar.tsx"), /\bfixed\b/);
  assert.match(readSource("main.tsx"), /<OutsideLayoutVersionBar \/>\s*<Routes>/);
});

test("a guest's chosen day, time or head count is declared as work", () => {
  assert.match(readSource("pages/meetings/GuestBookingForm.tsx"), /useHeldWork\(day !== null \|\| from !== null \|\| bookingForm\.people !== EMPTY_BOOKING_FORM\.people\);/);
});
