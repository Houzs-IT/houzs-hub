import type { UserRow } from "./user-types";

// What the admin needs to know before pressing the button.
export default function ConfirmNotes({ kind, user }: { kind: "reset" | "deactivate" | "delete"; user: UserRow }) {
  if (kind !== "reset") return null;
  return (
    <>
      <p>
        {user.email
          ? <>The new password is emailed to their own mailbox, <span className="break-all font-semibold text-ink">{user.email}</span>. If they cannot open it, press Cancel, set another email first with Change email, then reset. If the hub cannot send email, you see the password once and send it to them.</>
          : "They have no email, so you see the new password once and send it to them."}
      </p>
      <p>A locked account also unlocks by itself after 15 minutes. A reset unlocks it at once.</p>
    </>
  );
}
