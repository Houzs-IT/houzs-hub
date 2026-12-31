import { ChevronDown, Copy, KeyRound, Plus, SlidersHorizontal, X } from "lucide-react";
import { Fragment, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, json, type PermDef, type RoleRow } from "../../api/client";
import { Avatar } from "../../components/Bits";
import { useHub } from "../../components/hub-context";
import { fmtAgo } from "../../lib/format";
import ConfirmNotes from "./users/ConfirmNotes";
import Overrides from "./users/Overrides";
import RolePicker from "./users/RolePicker";
import RowMenu from "./users/RowMenu";
import { useBroughtIntoView } from "./users/use-brought-into-view";
import type { UserRow } from "./users/user-types";
import { useHeldWork } from "../../lib/use-new-version";

const CONFIRM = {
  reset: {
    title: "Reset password",
    message: "gets a new password. Their old one stops working, they are signed out everywhere and their AI apps are disconnected.",
    action: "Reset password",
    isDanger: false,
  },
  twoStepOff: {
    title: "Turn off 2-step sign-in",
    message: "will sign in with their password alone, for example after losing the phone with their authenticator app. They can set it up again.",
    action: "Turn it off",
    isDanger: true,
  },
  deactivate: {
    title: "Deactivate user",
    message: "is signed out within a minute. If they try to sign in, they are told the account has been disabled.",
    action: "Deactivate",
    isDanger: true,
  },
  delete: {
    title: "Delete user",
    message: "is deleted for good. Their tickets become unassigned and their name stays in ticket history. This cannot be undone.",
    action: "Delete user",
    isDanger: true,
  },
};
type ConfirmKind = keyof typeof CONFIRM;

// Fading the whole row would fade its open menu too, letting the next row show through.
const FADE_ALL_BUT_MENU = "[&>*:not(:last-child)]:opacity-60";

function Status({ u }: { u: UserRow }) {
  if (!u.active) return <span className="pill bg-loz-grey text-loz-grey-ink">Inactive</span>;
  if (u.lockedUntil && u.lockedUntil > new Date().toISOString()) {
    return <span className="pill bg-loz-orange text-loz-orange-ink">Locked</span>;
  }
  return <span className="pill bg-loz-green text-loz-green-ink">Active</span>;
}

export default function UsersPage() {
  const { me, setMe } = useHub();
  const [users, setUsers] = useState<UserRow[] | null>(null);
  const [isOnlyResetter, setIsOnlyResetter] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ email: "", username: "", name: "", roles: ["developer"] });
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [defs, setDefs] = useState<PermDef[]>([]);
  const [open, setOpen] = useState<number | null>(null);
  const canUsers = !!me.perms?.includes("users");
  const canRoles = !!me.perms?.includes("roles");
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<{ who: string; password?: string; emailedTo?: string; isNew?: boolean } | null>(null);
  const [copied, setCopied] = useState(false);
  // A temporary password is shown once.
  useHeldWork(issued !== null);

  const errorBox = useBroughtIntoView<HTMLDivElement>(error);
  const issuedBox = useBroughtIntoView<HTMLDivElement>(issued);
  const signInUrl = `${location.origin}/login`;
  const signInDetails = issued?.password ? `Sign in at: ${signInUrl}\nSign in as: ${issued.who}\nTemporary password: ${issued.password}` : "";

  const load = useCallback(() => {
    api<{ users: UserRow[]; isOnlyPasswordResetter: boolean }>("/admin/users")
      .then((usersResponse) => {
        setUsers(usersResponse.users);
        setIsOnlyResetter(usersResponse.isOnlyPasswordResetter);
      })
      .catch((error: Error) => setError(error.message));
    api<{ roles: RoleRow[]; permissions: PermDef[] }>("/admin/roles")
      .then((rolesResponse) => {
        setRoles(rolesResponse.roles);
        setDefs(rolesResponse.permissions);
      })
      .catch((error: Error) => setError(error.message));
  }, []);
  useEffect(load, [load]);

  async function run<T>(fn: () => Promise<T>) {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function add(event: FormEvent) {
    event.preventDefault();
    const createResult = await run(() => api<{ user: UserRow; password?: string; emailedTo?: string }>("/admin/users", json("POST", form)));
    if (!createResult) return;
    const { user, password, emailedTo } = createResult;
    setCopied(false);
    setIssued({ who: user.username ?? user.email ?? user.name, password, emailedTo, isNew: true });
    setForm({ email: "", username: "", name: "", roles: ["developer"] });
    setAdding(false);
    load();
  }

  async function patch(user: UserRow, body: Partial<Pick<UserRow, "roles" | "active" | "permAllow" | "permDeny" | "email" | "name">>) {
    if (!(await run(() => api(`/admin/users/${user.id}`, json("PATCH", body))))) return;
    if (user.id === me.id && body.email !== undefined) setMe({ ...me, email: body.email });
    load();
  }

  const confirmDialog = useRef<HTMLDialogElement>(null);
  const [confirming, setConfirming] = useState<{ kind: ConfirmKind; user: UserRow } | null>(null);

  function ask(kind: ConfirmKind, user: UserRow) {
    setConfirming({ kind, user });
    confirmDialog.current?.showModal();
  }

  function confirmChoice() {
    confirmDialog.current?.close();
    if (!confirming) return;
    const { kind, user } = confirming;
    if (kind === "reset") reset(user);
    else if (kind === "twoStepOff") turnOffTwoStep(user);
    else if (kind === "deactivate") patch(user, { active: 0 });
    else remove(user);
  }

  function changeName(user: UserRow) {
    const typed = window.prompt(`Name for ${user.name}`, user.name)?.trim();
    if (typed && typed !== user.name) patch(user, { name: typed });
  }

  // Staff cannot change their own email: it names them in Meetings across every company.
  function changeEmail(user: UserRow) {
    const typed = window.prompt(`Email for ${user.name} (leave empty to remove it)`, user.email ?? "");
    if (typed === null || typed.trim().toLowerCase() === (user.email ?? "")) return;
    patch(user, { email: typed.trim().toLowerCase() || null });
  }

  async function reset(user: UserRow) {
    const resetResult = await run(() => api<{ password?: string; emailedTo?: string }>(`/admin/users/${user.id}/reset-password`, { method: "POST" }));
    if (resetResult) {
      setIssued({ who: user.username ?? user.email ?? user.name, ...resetResult });
      setCopied(false);
      load();
    }
  }

  async function turnOffTwoStep(user: UserRow) {
    if (await run(() => api(`/admin/users/${user.id}/two-step-off`, { method: "POST" }))) load();
  }

  async function remove(user: UserRow) {
    if (await run(() => api(`/admin/users/${user.id}`, { method: "DELETE" }))) {
      if (open === user.id) setOpen(null);
      load();
    }
  }

  function rolePicker(user: UserRow) {
    const self = user.id === me.id;
    return (
      <RolePicker
        label={`Roles for ${user.name}`}
        roles={roles}
        selected={user.roles}
        isDisabled={self || busy || !canRoles}
        disabledReason={self ? "You cannot change your own roles" : !canRoles ? "Needs the Manage roles permission" : undefined}
        onChange={(next) => patch(user, { roles: next })}
      />
    );
  }

  function overridesNote(user: UserRow) {
    const count = user.permAllow.length + user.permDeny.length;
    return count > 0 && <div className="mt-0.5 text-label text-ink-subtlest">{count} override{count > 1 ? "s" : ""}</div>;
  }

  function permissionsButton(user: UserRow) {
    return (
      canRoles && (
        <button
          className={`h-8 px-2.5 ${open === user.id ? "btn-default" : "btn-subtle"}`}
          aria-expanded={open === user.id}
          onClick={() => setOpen(open === user.id ? null : user.id)}
        >
          <SlidersHorizontal className="h-3.5 w-3.5" /> Permissions
          <ChevronDown className={`h-3.5 w-3.5 transition-transform motion-reduce:transition-none ${open === user.id ? "rotate-180" : ""}`} />
        </button>
      )
    );
  }

  function rowMenu(user: UserRow) {
    return (
      canUsers && (
        <RowMenu
          disabled={busy}
          items={user.id === me.id ? [{ label: "Change email", onClick: () => changeEmail(user) }] : [
            { label: "Reset password", onClick: () => ask("reset", user) },
            { label: "Change email", onClick: () => changeEmail(user) },
            { label: "Change name", onClick: () => changeName(user) },
            ...(user.hasTwoStep ? [{ label: "Turn off 2-step sign-in", onClick: () => ask("twoStepOff", user) }] : []),
            ...(user.active
              ? [{ label: "Deactivate user", danger: true, onClick: () => ask("deactivate", user) }]
              : [
                  { label: "Reactivate user", onClick: () => patch(user, { active: 1 }) },
                  { label: "Delete user", danger: true, onClick: () => ask("delete", user) },
                ]),
          ]}
        />
      )
    );
  }

  function overrides(user: UserRow) {
    return (
      <Overrides
        u={user}
        roles={roles.filter(({ key }) => user.roles.includes(key))}
        defs={defs}
        busy={busy}
        onSave={(body) => patch(user, body)}
      />
    );
  }

  return (
    <div className="h-full overflow-auto px-4 py-6 md:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="eyebrow">Houzs Hub · Admin</div>
          <h1 className="mt-1 text-display font-extrabold tracking-tight text-ink">Users</h1>
        </div>
        {!adding && canUsers && (
          <button className="btn-primary" onClick={() => setAdding(true)}>
            <Plus className="h-4 w-4" /> Add user
          </button>
        )}
      </div>

      {error && <div ref={errorBox} tabIndex={-1} role="alert" className="mt-4 rounded bg-loz-red px-3 py-2 text-sm text-loz-red-ink">{error}</div>}

      {isOnlyResetter && (
        <p className="mt-4 rounded bg-loz-orange px-3 py-2 text-sm text-loz-orange-ink">
          You are the only one who can reset passwords. Give one more person Manage users, so you are not locked out if you forget yours.
        </p>
      )}

      <dialog
        ref={confirmDialog}
        onClose={() => setConfirming(null)}
        className="card w-[400px] max-w-[calc(100vw-32px)] p-0 text-ink backdrop:bg-black/40"
      >
        {confirming && (
          <>
            <div className="border-b border-line px-5 py-3 text-title font-bold">{CONFIRM[confirming.kind].title}</div>
            <div className="space-y-2 px-5 py-4 text-sm leading-6 text-ink-subtle">
              <p>
                <span className="font-semibold text-ink">{confirming.user.name}</span> {CONFIRM[confirming.kind].message}
              </p>
              <ConfirmNotes kind={confirming.kind} user={confirming.user} />
            </div>
            <div className="flex justify-end gap-2 px-5 pb-4">
              <button className="btn-default" autoFocus onClick={() => confirmDialog.current?.close()}>
                Cancel
              </button>
              <button
                className={CONFIRM[confirming.kind].isDanger ? "btn border border-loz-red-ink bg-loz-red-ink text-surface hover:opacity-90" : "btn-primary"}
                onClick={confirmChoice}
              >
                {CONFIRM[confirming.kind].action}
              </button>
            </div>
          </>
        )}
      </dialog>

      {issued && (
        <div ref={issuedBox} tabIndex={-1} className="card mt-4 flex flex-wrap items-center gap-3 border-primary/40 bg-primary-soft p-4">
          <KeyRound className="h-5 w-5 text-primary" />
          <div className="min-w-[14rem] flex-1">
            <div className="text-body font-semibold text-primary-ink">{issued.password ? `Password for ${issued.who}` : issued.isNew ? `Sign-in details sent to ${issued.who}` : `New password sent to ${issued.who}`}</div>
            <div className="text-meta text-ink-subtle">
              {issued.password ? "No email was sent. Shown only once, and works for 7 days. Send it to them privately; they choose their own at the first sign-in." : `Emailed to ${issued.emailedTo}. It works for 7 days, and they choose their own ${issued.isNew ? "at the first" : "at the next"} sign-in.`}
            </div>
            {issued.password && <div className="mt-1 break-all text-meta text-ink-subtle">Copy takes the address ({signInUrl}), the sign-in name and the password together.</div>}
          </div>
          {issued.password && (
            <>
              <code className="break-all rounded-md border border-line bg-surface px-3 py-1.5 font-docno text-body-lg text-ink">
                {issued.password}
              </code>
              <button
                className="btn-default"
                onClick={() => navigator.clipboard.writeText(signInDetails).then(() => setCopied(true))}
              >
                <Copy className="h-4 w-4" /> {copied ? "Copied" : "Copy"}
              </button>
            </>
          )}
          <button className="btn-subtle px-2" title="Hide" aria-label="Hide" onClick={() => setIssued(null)}>
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {adding && (
        <form onSubmit={add} className="card mt-4 grid gap-4 p-5 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block">
            <span className="section-title">Email (optional)</span>
            <input
              className="input mt-1 w-full"
              type="email"
              autoFocus
              value={form.email}
              onChange={(event) => setForm({ ...form, email: event.target.value })}
            />
          </label>
          <label className="block">
            <span className="section-title">Username</span>
            <input
              className="input mt-1 w-full"
              required
              pattern="[a-zA-Z0-9._\-]{2,32}"
              title="2 to 32 letters, numbers, dot, dash or underscore"
              value={form.username}
              onChange={(event) => setForm({ ...form, username: event.target.value })}
            />
          </label>
          <label className="block">
            <span className="section-title">Display name</span>
            <input
              className="input mt-1 w-full"
              placeholder="Defaults to username"
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
            />
          </label>
          <div className="block">
            <span className="section-title">Roles</span>
            <div className="mt-1.5">
              <RolePicker
                label="Roles for the new user"
                roles={roles}
                selected={form.roles}
                isDisabled={!canRoles}
                disabledReason={canRoles ? undefined : "Only someone who can manage roles can pick other roles"}
                onChange={(next) => setForm({ ...form, roles: next })}
              />
            </div>
          </div>
          <p className="text-meta text-ink-subtle sm:col-span-2 lg:col-span-4">With an email, they are mailed how to sign in. Without one, you see their password once.</p>
          <div className="flex gap-2 sm:col-span-2 lg:col-span-4">
            <button className="btn-primary" disabled={busy}>
              Create user
            </button>
            <button type="button" className="btn-subtle" onClick={() => setAdding(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {!users && !error && <div className="py-16 text-center text-sm text-ink-subtle">Loading...</div>}

      {/* Below 1280px each user is a card, so nothing scrolls sideways and Permissions opens full width. */}
      <div className="mt-4 grid gap-3 md:grid-cols-2 xl:hidden">
        {users?.map((user) => {
          const self = user.id === me.id;
          return (
            <div key={user.id} className={`card p-4 ${open === user.id ? "md:col-span-2" : ""}`}>
              <div className={`flex items-start gap-3 ${user.active ? "" : FADE_ALL_BUT_MENU}`}>
                <Avatar name={user.name} size={36} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate font-medium text-ink">{user.name}</span>
                    {self && <span className="text-body text-ink-subtlest">(you)</span>}
                    <Status u={user} />
                  </div>
                  <div className="truncate text-xs text-ink-subtle">{user.username ? `@${user.username}` : "no username"}</div>
                  {user.email && <div className="break-all text-xs text-ink-subtle">{user.email}</div>}
                  <div className="text-xs text-ink-subtlest">Last seen {user.lastSeenAt ? fmtAgo(user.lastSeenAt) : "never"}</div>
                </div>
                {rowMenu(user)}
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <div className="min-w-0 flex-1">
                  {rolePicker(user)}
                  {overridesNote(user)}
                </div>
                {self ? (
                  <Link to="/account" className="btn-subtle h-8 px-2.5">
                    Change my password
                  </Link>
                ) : (
                  permissionsButton(user)
                )}
              </div>
              {open === user.id && !self && <div className="mt-3">{overrides(user)}</div>}
            </div>
          );
        })}
      </div>

      <div className="card mt-4 hidden overflow-x-auto xl:block">
        <table className="w-full border-collapse text-body">
          <thead>
            <tr>
              {["User", "Email", "Roles", "Status", "Last seen", ""].map((heading, i) => (
                <th
                  key={i}
                  className="border-b-2 border-line bg-surface-dim px-3 py-2.5 text-left text-micro font-bold uppercase tracking-brand text-ink-subtle first:rounded-tl-[10px] first:pl-4 last:rounded-tr-[10px]"
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {users?.map((user) => {
              const self = user.id === me.id;
              return (
                <Fragment key={user.id}>
                  <tr className={`border-b border-line-subtle last:border-0 ${user.active ? "" : FADE_ALL_BUT_MENU}`}>
                    <td className="px-3 py-2.5 pl-4">
                      <div className="flex items-center gap-2.5">
                        <Avatar name={user.name} size={28} />
                        <div className="min-w-0">
                          <div className="truncate font-medium text-ink">
                            {user.name} {self && <span className="font-normal text-ink-subtlest">(you)</span>}
                          </div>
                          <div className="truncate text-xs text-ink-subtlest">{user.username ? `@${user.username}` : "no username"}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-ink-subtle">
                      <div className="max-w-[16rem] break-all">{user.email || <span className="text-ink-subtlest">-</span>}</div>
                    </td>
                    <td className="w-44 px-3 py-2.5">
                      {rolePicker(user)}
                      {overridesNote(user)}
                    </td>
                    <td className="w-24 px-3 py-2.5">
                      <Status u={user} />
                    </td>
                    <td className="w-28 px-3 py-2.5 text-ink-subtle">{user.lastSeenAt ? fmtAgo(user.lastSeenAt) : "Never"}</td>
                    <td className="w-56 px-3 py-2.5 pr-4">
                      <div className="flex items-center justify-end gap-1">
                        {self ? (
                          <Link to="/account" className="btn-subtle h-8 px-2.5">
                            Change my password
                          </Link>
                        ) : (
                          permissionsButton(user)
                        )}
                        {rowMenu(user)}
                      </div>
                    </td>
                  </tr>
                  {open === user.id && !self && (
                    <tr className="border-b border-line-subtle">
                      <td colSpan={6} className="px-4 py-3">
                        {overrides(user)}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
