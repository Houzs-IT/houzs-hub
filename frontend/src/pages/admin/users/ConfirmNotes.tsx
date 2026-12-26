import type { UserRow } from "./user-types";

// What the admin needs to know before pressing the button.
export default function ConfirmNotes({ kind, user }: { kind: "reset" | "twoStepOff" | "deactivate" | "delete"; user: UserRow }) {
  if (kind === "twoStepOff") return <p>Do this only when you are sure it is them asking. This is recorded.</p>;
  if (kind !== "reset") {
    return user.groupReportSystems.length > 0 && (
      <p className="rounded bg-loz-orange px-3 py-2 text-loz-orange-ink">
        This person connected these systems to the group report: {user.groupReportSystems.join(", ")}. Another admin with Manage roles must connect them again on the Group report page.
      </p>
    );
  }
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
