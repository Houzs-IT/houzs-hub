import { usePhoneTables } from "../lib/use-phone-tables";
import { Activity, BarChart3, Bell, Bot, CalendarDays, ChevronDown, CreditCard, FileBarChart, History, KanbanSquare, List, Menu, Plug, Plus, Search, ShieldCheck, UserCheck, Users, X } from "lucide-react";
import { useMeetingsUnread } from "../pages/meetings/kit";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, Navigate, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { api, json, type Colleague, type Perm, type User, type SystemRow, SIGN_OUT_FAILED, signOut } from "../api/client";
import { useMotionValue, useTransform } from "motion/react";
import * as m from "motion/react-m";
import { PANEL_TRANSITION } from "../lib/motion-presets";
import { useIsDesktop } from "../lib/use-is-desktop";
import { useNewVersion } from "../lib/use-new-version";
import { useSwipeMenu } from "../lib/use-swipe-menu";
import { usePoll } from "../lib/use-poll";
import FirstPasswordPage from "../pages/account/FirstPasswordPage";
import { HighlightFromUrl } from "./HighlightFromUrl";
import LoadNotice from "./LoadNotice";
import { HubContext, type HubContextValue, type Stats } from "./hub-context";
import NewTicketDialog from "./NewTicketDialog";
import NewTicketToasts from "./NewTicketToasts";
import { NotificationBell } from "./Notifications";
import { useHubNotices } from "./use-hub-notices";
import SearchPalette from "./SearchPalette";
import ProfileMenu from "./layout/ProfileMenu";
import TeamActivity from "./layout/TeamActivity";

const IT_PATH = /^\/($|tickets|board|queue|reports)/;
// Pixels, not "-100%": Motion drag cannot turn a percent x into pixels before it has measured the layout, so the drawer froze under the finger.
const CLOSED_SIDEBAR_X_PX = -340;
const PHONE_SIDEBAR_WIDTH_PX = 288;
const SEARCH_SHORTCUT = /Mac|iPhone|iPad/.test(navigator.userAgent) ? "⌘ K" : "Ctrl K";

export { pageLabel } from "./layout/page-label";

function useSectionOpen(key: string): [boolean, () => void] {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== "closed";
    } catch {
      return true;
    }
  });
  const toggle = () =>
    setOpen((wasOpen) => {
      try {
        localStorage.setItem(key, wasOpen ? "closed" : "open");
      } catch {}
      return !wasOpen;
    });
  return [open, toggle];
}

function SectionToggle({ label, open, onToggle }: { label: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      onClick={onToggle}
      aria-expanded={open}
      className="tap flex w-full items-center gap-1.5 px-2.5 pb-1 pt-5 text-micro font-bold uppercase tracking-brand text-sidebar-ink-muted hover:text-sidebar-ink"
    >
      <span className="flex-1 text-left">{label}</span>
      <ChevronDown className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${open ? "" : "-rotate-90"}`} />
    </button>
  );
}
function NavItem({ to, icon, label, count }: { to: string; icon?: ReactNode; label: string; count?: number }) {
  const { pathname, search } = useLocation();
  const [path, qs] = to.split("?");
  // A system filter on the List lights that system's item instead of List.
  const active = pathname === path && (qs ? search.includes(qs) : path !== "/tickets" || !search.includes("system="));
  return (
    <NavLink
      to={to}
      className={`tap relative flex h-9 items-center gap-3 rounded-md px-2.5 text-body transition-colors max-lg:h-11 max-lg:text-body-lg ${
        active
          ? "bg-[var(--sidebar-active)] font-semibold text-sidebar-ink"
          : "text-sidebar-ink-muted hover:bg-[var(--sidebar-hover)] hover:text-sidebar-ink"
      }`}
    >
      {active && <span className="absolute -left-[10px] bottom-2 top-2 w-[2px] rounded-r bg-primary" />}
      {icon && <span className={active ? "text-primary" : ""}>{icon}</span>}
      <span className="flex-1 truncate">{label}</span>
      {count !== undefined && count > 0 && (
        <span className="rounded-full bg-[var(--sidebar-hover)] px-1.5 text-micro font-semibold tabular-nums text-sidebar-ink-muted">
          {count > 99 ? "99+" : count}
        </span>
      )}
    </NavLink>
  );
}

export default function Layout() {
  usePhoneTables();
  const [base, setBase] = useState<Omit<HubContextValue, "stats" | "version" | "changedCode" | "refresh" | "setMe"> | null>(null);
  const [stats, setStats] = useState<Stats>({ active_by_system: {}, my_active: 0, unread_notifications: 0 });
  const [version, setVersion] = useState(0);
  const [attempt, setAttempt] = useState(0); // "Try again" mounts the page afresh
  const meetingsUnread = useMeetingsUnread();
  const hubNotices = useHubNotices();
  const [error, setError] = useState<string | null>(null);
  // Set while the handed-out password is unchanged; the server refuses all but /me and /me/password.
  const [firstLogin, setFirstLogin] = useState<string | null>(null);
  const [presence, setPresence] = useState<{ id: number; page: string | null; idleSeconds: number }[]>([]);
  const { pathname, search } = useLocation();
  const isOutdated = useNewVersion();
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  useEffect(() => setIsMenuOpen(false), [pathname, search]);
  const sidebarRef = useRef<HTMLElement>(null);
  const menuX = useMotionValue(0);
  useSwipeMenu(isMenuOpen, setIsMenuOpen, menuX, sidebarRef, CLOSED_SIDEBAR_X_PX);
  const backdropOpacity = useTransform(menuX, [-PHONE_SIDEBAR_WIDTH_PX, 0], [0, 1]);
  const isDesktop = useIsDesktop();
  const isMenuShown = isDesktop || isMenuOpen;
  useEffect(() => {
    if (!isMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => event.key === "Escape" && setIsMenuOpen(false);
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isMenuOpen]);
  const openMenuButtonRef = useRef<HTMLButtonElement>(null);
  const closeMenuButtonRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isMenuOpen && sidebarRef.current?.contains(document.activeElement)) openMenuButtonRef.current?.focus();
  }, [isMenuOpen]);
  const [newTicketTitle, setNewTicketTitle] = useState<string | null>(null);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const isReady = base !== null;
  useEffect(() => {
    if (!isReady) return;
    function toggleSearch(event: KeyboardEvent): void {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "k") return;
      event.preventDefault();
      // Another open window, such as New ticket, keeps what is typed in it.
      setIsSearchOpen((wasOpen) => !wasOpen && !document.querySelector("dialog[open], [aria-modal=true]"));
    }
    document.addEventListener("keydown", toggleSearch);
    return () => document.removeEventListener("keydown", toggleSearch);
  }, [isReady]);
  const navigate = useNavigate();
  const [itOpen, toggleIt] = useSectionOpen("sidebar.it");
  const [financeOpen, toggleFinance] = useSectionOpen("sidebar.finance");

  useEffect(() => {
    api<{ user: User }>("/me")
      .then(async ({ user: me }) => {
        if (me.mustChangePassword) return setFirstLogin(me.name);
        const [usersResponse, systemsResponse] = await Promise.all([
          api<{ users: Colleague[] }>("/users"),
          api<{ systems: SystemRow[] }>("/systems"),
        ]);
        setBase({ me, users: usersResponse.users, systems: systemsResponse.systems });
      })
      .catch((error: Error) => setError(error.message));
  }, []);

  const loadStats = useCallback(() => {
    if (base?.me.perms?.includes("it")) api<Stats>("/tickets/stats", { background: true }).then(setStats).catch(() => {});
  }, [base]);
  useEffect(loadStats, [loadStats, version]);
  usePoll(loadStats, 60_000);

  const checkIn = useCallback(() => {
    if (base) api<{ online: typeof presence }>("/presence", json("POST", { page: pathname + search }))
      .then((response) => setPresence(response.online))
      .catch(() => {});
  }, [base, pathname, search]);
  useEffect(checkIn, [checkIn]);
  // Backup heartbeat; navigating checks in at once. The server treats 150s of silence as gone.
  usePoll(checkIn, 60_000);

  const [changedCode, setChangedCode] = useState<string | null>(null);
  const refresh = useCallback((code?: string) => {
    setChangedCode(code ?? null);
    setVersion((currentVersion) => currentVersion + 1);
  }, []);
  const setMe = useCallback(
    (me: User) =>
      setBase((previousBase) => previousBase && { ...previousBase, me, users: previousBase.users.map((user) => (user.id === me.id ? { ...user, name: me.name } : user)) }),
    [],
  );

  const online = presence.flatMap((presenceEntry) => {
    const teammate = base?.users.find((user) => user.id === presenceEntry.id);
    return teammate && teammate.id !== base!.me.id ? [{ ...teammate, page: presenceEntry.page, idleSeconds: presenceEntry.idleSeconds }] : [];
  });

  const can = (...permissions: Perm[]) => permissions.some((permission) => base?.me.perms?.includes(permission));
  const hasNotifications = can("it") && can("notifications");
  // Without IT, land on the first admin page they may open, else My account.
  const landing = can("users", "roles")
    ? "/users"
    : can("integrations")
      ? "/integrations"
      : can("health_view", "health_edit")
        ? "/health"
        : can("accounts_view", "accounts_edit", "billing_view", "billing_edit")
          ? "/billing"
          : "/account";
  const itActive = Object.values(stats.active_by_system).reduce((total, count) => total + count, 0);

  const leave = () => void signOut().then((isSignedOut) => { if (!isSignedOut) window.alert(SIGN_OUT_FAILED); });

  if (firstLogin) return <FirstPasswordPage name={firstLogin} />;
  if (error) {
    return (
      <div className="grid h-full place-items-center p-6 text-center">
        <div>
          <p role="alert" className="text-sm text-loz-red-ink">
            {error}
          </p>
          <div className="mt-4 flex justify-center gap-2">
            <button className="btn-primary" onClick={() => location.reload()}>
              Try again
            </button>
            <button className="btn-default" onClick={leave}>
              Sign out
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!base) return <div className="p-10 text-center text-ink-subtle">Loading...</div>;
  const unread = stats.unread_notifications + hubNotices.unread;
  const activeSystems = base.systems.filter((system) => system.active === 1);
  const viewedSystemCode = new URLSearchParams(search).get("system");
  const defaultSystemCode = activeSystems.find((system) => system.code === viewedSystemCode)?.code ?? activeSystems[0]?.code;

  function openTicketPanel(code: string): void {
    // On the List, Board or My queue the ticket opens over the current view; elsewhere the List opens.
    const isTicketView = ["/tickets", "/board", "/queue"].includes(pathname);
    const query = new URLSearchParams(isTicketView ? search : "");
    query.set("selected", code);
    navigate(`${isTicketView ? pathname : "/tickets"}?${query}`);
  }

  return (
    <HubContext.Provider value={{ ...base, stats, version, changedCode, refresh, setMe }}>
      <div className="flex h-full max-lg:touch-pan-y max-lg:touch-pinch-zoom">
        {!isDesktop && (
          <m.div
            aria-hidden="true"
            style={{ opacity: backdropOpacity }}
            className={`fixed inset-0 z-30 bg-black/50 ${isMenuOpen ? "" : "pointer-events-none"}`}
            onClick={() => setIsMenuOpen(false)}
          />
        )}
        <m.aside
          ref={sidebarRef}
          style={{ x: menuX }}
          initial={false}
          animate={isMenuShown ? { x: 0, visibility: "visible" } : { x: CLOSED_SIDEBAR_X_PX, transitionEnd: { visibility: "hidden" } }}
          transition={PANEL_TRANSITION}
          onAnimationComplete={() => isMenuOpen && !isDesktop && !sidebarRef.current?.contains(document.activeElement) && closeMenuButtonRef.current?.focus()}
          className={`fixed inset-y-0 left-0 z-40 flex w-[min(18rem,calc(100vw-3.5rem))] shrink-0 flex-col bg-sidebar max-lg:h-dvh lg:relative lg:w-60 ${
            isMenuOpen ? "max-lg:shadow-2xl" : ""
          }`}
        >
          <div className="pointer-events-none absolute right-0 top-0 h-full w-px bg-gradient-to-b from-transparent via-accent/35 to-transparent" />
          <div className="relative flex items-center gap-2.5 border-b border-[var(--sidebar-border)] py-4 pl-4 pr-2">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[var(--sidebar-active)] text-meta font-bold tracking-wider text-accent-bright shadow-[inset_0_0_0_1px_rgba(161,106,46,0.35)]">
              HH
            </span>
            <div className="min-w-0">
              <div className="truncate text-body-lg font-bold text-sidebar-ink">Houzs Hub</div>
              <div className="truncate text-micro font-bold uppercase tracking-brand text-accent-bright">ENTERPRISE PORTAL</div>
            </div>
            <button
              ref={closeMenuButtonRef}
              type="button"
              onClick={() => setIsMenuOpen(false)}
              aria-label="Close menu"
              className="tap ml-auto grid h-10 w-10 shrink-0 place-items-center rounded-md text-sidebar-ink-muted hover:bg-[var(--sidebar-hover)] hover:text-sidebar-ink lg:hidden"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Scrolls on short screens so the account row and Sign out below stay reachable. */}
          <div className="flex min-h-0 flex-1 touch-pan-y flex-col overflow-y-auto overscroll-contain max-lg:pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          <nav className="space-y-0.5 px-3 py-2">
            <NavItem to="/meetings" icon={<CalendarDays className="h-4 w-4" />} label="Meetings" count={meetingsUnread} />

            {/* The "it" permission; the server refuses ticket routes without it too. */}
            {can("it") && (
            <button
              onClick={toggleIt}
              aria-expanded={itOpen}
              className="tap flex w-full items-center gap-1.5 px-2.5 pb-1 pt-3 text-micro font-bold uppercase tracking-brand text-sidebar-ink-muted hover:text-sidebar-ink"
            >
              <span className="flex-1 text-left">IT</span>
              {!itOpen && itActive > 0 && (
                <span className="rounded-full bg-[var(--sidebar-hover)] px-1.5 text-micro normal-case tracking-normal tabular-nums">{itActive}</span>
              )}
              <ChevronDown className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${itOpen ? "" : "-rotate-90"}`} />
            </button>
            )}
            {can("it") && itOpen && (
              <>
                {defaultSystemCode && (
                  <button
                    type="button"
                    onClick={() => {
                      setIsMenuOpen(false);
                      setNewTicketTitle("");
                    }}
                    className="tap flex h-9 w-full items-center gap-3 rounded-md px-2.5 text-left text-body text-sidebar-ink-muted max-lg:h-11 max-lg:text-body-lg transition-colors hover:bg-[var(--sidebar-hover)] hover:text-sidebar-ink"
                  >
                    <Plus className="h-4 w-4" />
                    <span className="flex-1 truncate">New ticket</span>
                  </button>
                )}
                <div className="px-2.5 pb-1 pt-1.5 text-micro font-semibold uppercase tracking-brand text-sidebar-ink-muted">Workspace</div>
                <NavItem to="/tickets" icon={<List className="h-4 w-4" />} label="List" />
                <NavItem to="/board" icon={<KanbanSquare className="h-4 w-4" />} label="Board" />
                <NavItem to="/queue" icon={<UserCheck className="h-4 w-4" />} label="My queue" count={stats.my_active} />
                {hasNotifications && (
                  <NavItem to="/notifications" icon={<Bell className="h-4 w-4" />} label="Notifications" count={stats.unread_notifications} />
                )}
                <NavItem to="/reports" icon={<BarChart3 className="h-4 w-4" />} label="Reports" />

                <div className="px-2.5 pb-1 pt-3 text-micro font-semibold uppercase tracking-brand text-sidebar-ink-muted">Systems</div>
                {base.systems.map((system) => (
                  <NavItem
                    key={system.code}
                    to={`/tickets?system=${system.code}`}
                    label={system.name}
                    count={stats.active_by_system[system.code] ?? 0}
                  />
                ))}
              </>
            )}

            {/* Only hides the links; the server checks accounts_* and billing_* itself. */}
            {can("accounts_view", "accounts_edit", "billing_view", "billing_edit") && (
              <SectionToggle label="Finance" open={financeOpen} onToggle={toggleFinance} />
            )}
            {/* Only with a Finance permission: BillingPage shows no tab to anyone else. */}
            {financeOpen && can("accounts_view", "accounts_edit", "billing_view", "billing_edit") && (
              <>
                <NavItem to="/billing" icon={<CreditCard className="h-4 w-4" />} label="System billing" />
              </>
            )}

            {/* Only hides the links; each admin API route checks its own permission. */}
            {can("users", "roles", "integrations", "health_view", "health_edit") && (
              <>
                <div className="px-2.5 pb-1 pt-5 text-micro font-bold uppercase tracking-brand text-sidebar-ink-muted">Admin</div>
                {can("users", "roles") && <NavItem to="/users" icon={<Users className="h-4 w-4" />} label="Users" />}
                {can("roles") && <NavItem to="/roles" icon={<ShieldCheck className="h-4 w-4" />} label="Roles" />}
                {can("integrations") && <NavItem to="/integrations" icon={<Plug className="h-4 w-4" />} label="Integrations" />}
                {can("health_view", "health_edit") && <NavItem to="/health" icon={<Activity className="h-4 w-4" />} label="System health" />}
                {can("roles") && <NavItem to="/group-report" icon={<FileBarChart className="h-4 w-4" />} label="Group report" />}
                <NavItem to="/audit" icon={<History className="h-4 w-4" />} label="Audit trail" />
              </>
            )}
            <NavItem to="/ai-connector" icon={<Bot className="h-4 w-4" />} label="AI Connector" />
          </nav>
          </div>
        </m.aside>

        <div className="flex min-w-0 flex-1 flex-col">
          {isOutdated && (
            <div role="status" className="flex shrink-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 bg-primary px-4 py-1.5 text-body text-primary-on">
              <span>A new version of Houzs Hub is available.</span>
              <button className="tap rounded-md px-2 font-semibold underline underline-offset-2 hover:no-underline" onClick={() => location.reload()}>
                Refresh
              </button>
            </div>
          )}
          <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface px-2 md:px-6">
            <button ref={openMenuButtonRef} className="btn-subtle h-10 px-2 lg:hidden" onClick={() => setIsMenuOpen(true)} aria-label="Open menu" aria-expanded={isMenuOpen}>
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-body-lg font-bold text-ink lg:hidden">Houzs Hub</span>
            <button
              type="button"
              onClick={() => setIsSearchOpen(true)}
              aria-label="Search anything"
              aria-keyshortcuts="Control+K Meta+K"
              className="tap flex h-10 w-10 shrink-0 items-center justify-center gap-2 rounded-md border border-line bg-surface text-body text-ink-subtle hover:border-line-strong sm:h-9 sm:w-80 sm:min-w-0 sm:shrink sm:justify-start sm:pl-3 sm:pr-2"
            >
              <Search aria-hidden className="h-4 w-4 shrink-0" />
              <span className="truncate max-sm:hidden">Search anything</span>
              <kbd className="ml-auto whitespace-nowrap rounded border border-line bg-surface-2 px-1.5 font-sans text-meta font-semibold max-sm:hidden">{SEARCH_SHORTCUT}</kbd>
            </button>
            <div className="flex-1" />
            <TeamActivity teammates={online} canManage={can("users", "roles")} />
            <div className="hidden lg:block">
              <NotificationBell />
            </div>
            {/* Phones open the full page; the popover would not fit beside the menu. */}
            <Link
              to="/notifications"
              className="relative grid h-10 w-10 place-items-center rounded-md text-ink-subtle lg:hidden"
              aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
            >
              <Bell className="h-5 w-5" />
              {unread > 0 && (
                <span className="absolute left-1/2 top-1 grid h-4 min-w-4 place-items-center rounded-full bg-loz-red-ink px-1 text-micro font-bold leading-none text-surface">
                  {unread > 99 ? "99+" : unread}
                </span>
              )}
            </Link>
            <ProfileMenu me={base.me} onSignOut={leave} />
          </header>
          <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            <LoadNotice onRetry={() => setAttempt((previousAttempt) => previousAttempt + 1)} />
            <div key={attempt} className="min-h-0 flex-1">
              {!can("it") && IT_PATH.test(pathname) ? (
                <Navigate to={landing} replace />
              ) : (
                <Outlet />
              )}
            </div>
          </main>
        </div>
      </div>
      <HighlightFromUrl />
      {hasNotifications && <NewTicketToasts />}
      {isSearchOpen && (
        <SearchPalette
          canCreateTicket={can("it") && defaultSystemCode !== undefined}
          onOpenTicket={openTicketPanel}
          onNewTicket={setNewTicketTitle}
          onClose={() => setIsSearchOpen(false)}
        />
      )}
      {newTicketTitle !== null && defaultSystemCode && (
        <NewTicketDialog
          systems={activeSystems}
          defaultSystemCode={defaultSystemCode}
          defaultTitle={newTicketTitle}
          onCreated={(code) => {
            setNewTicketTitle(null);
            openTicketPanel(code);
          }}
          onClose={() => setNewTicketTitle(null)}
        />
      )}
    </HubContext.Provider>
  );
}
