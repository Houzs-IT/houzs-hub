#!/usr/bin/env node
// Prints a random temporary password (only its PBKDF2 hash is stored); --admin adds the Admin role, otherwise new users are developers.
// A reset signs the person out everywhere and disconnects their AI apps, like Reset password on the Users page.
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { connect } from "./db.mjs";

// Must stay <= 100000: Workers reject higher PBKDF2 iteration counts.
const ITERATIONS = 100000;
const TEMPORARY_PASSWORD_DAYS = 7;

const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const login = args[0]?.toLowerCase() ?? "";
const email = login.includes("@") ? login : null;
const username = (email ? args[1]?.toLowerCase() : login) ?? null;
const role = process.argv.includes("--admin") ? "admin" : null;
// For the last admin who lost the phone with their authenticator app.
const isTwoStepOff = process.argv.includes("--two-step-off");

if (!login || (email && !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email)) || (username && !/^[a-z0-9._-]{2,32}$/.test(username))) {
  console.error("Usage: node scripts/set-password.mjs <email> [username] [--admin] [--two-step-off]");
  console.error("   or: node scripts/set-password.mjs <username> [--admin], to reset an account that has no email");
  console.error("username: 2-32 of a-z 0-9 . _ -");
  process.exit(1);
}

const password = randomBytes(12).toString("base64url");
const salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
const stored = `pbkdf2:${ITERATIONS}:${salt.toString("base64")}:${hash.toString("base64")}`;
const expiresAt = new Date(Date.now() + TEMPORARY_PASSWORD_DAYS * 86_400_000).toISOString();
const name = username ?? email?.split("@")[0];

async function recordInHistory(tx, user, action, after, before = null) {
  await tx`INSERT INTO audit_log (entity, entity_id, action, actor_kind, actor_name, via, before, after)
    VALUES ('user', ${String(user.id)}, ${action}, 'system', 'Command line', 'command_line', ${before && tx.json(before)}, ${tx.json(after)})`;
}

async function resetAccount(tx, user) {
  await tx`
    UPDATE users SET
      username = COALESCE(${email ? username : null}, username),
      password_hash = ${stored},
      must_change_password = 1,
      temporary_password_expires_at = ${expiresAt},
      failed_logins = 0,
      locked_until = NULL,
      session_version = session_version + 1
    WHERE id = ${user.id}`;
  await tx`DELETE FROM mcp_oauth_codes WHERE user_id = ${user.id}`;
  const ended = await tx`UPDATE mcp_tokens SET revoked_at = now() WHERE user_id = ${user.id} AND revoked_at IS NULL RETURNING id`;
  return ended.length;
}

async function readUsernameAndRoles(tx, id) {
  const [user] = await tx`SELECT username FROM users WHERE id = ${id}`;
  const roles = await tx`SELECT role_key FROM user_roles WHERE user_id = ${id} ORDER BY role_key`;
  return { username: user.username, roles: roles.map((userRole) => userRole.role_key) };
}

const { sql, target } = connect();
let row;
try {
  row = await sql.begin(async (tx) => {
    const [existing] = email ? await tx`SELECT id FROM users WHERE email = ${email} FOR UPDATE` : await tx`SELECT id FROM users WHERE username = ${username} FOR UPDATE`;
    if (!existing && !email) throw new Error(`No account with username ${username}. To create one, give an email address first.`);
    const before = existing ? await readUsernameAndRoles(tx, existing.id) : null;
    const aiAppsDisconnected = existing ? await resetAccount(tx, existing) : 0;
    const { id } = existing ?? (await tx`INSERT INTO users (email, name, username, password_hash, must_change_password, temporary_password_expires_at) VALUES (${email}, ${name}, ${username}, ${stored}, 1, ${expiresAt}) RETURNING id`)[0];
    if (role) {
      await tx`INSERT INTO user_roles (user_id, role_key) VALUES (${id}, ${role}) ON CONFLICT DO NOTHING`;
    } else {
      await tx`
        INSERT INTO user_roles (user_id, role_key)
        SELECT ${id}, 'developer' WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${id})`;
    }
    if (isTwoStepOff) await tx`DELETE FROM user_two_step WHERE user_id = ${id}`;
    const [user] = await tx`SELECT id, email, username, active FROM users WHERE id = ${id}`;
    const now = await readUsernameAndRoles(tx, id);
    const handover = "shown once on the command line";
    if (isTwoStepOff) await recordInHistory(tx, user, "two_step_off", { by: "command line" });
    if (existing) await recordInHistory(tx, user, "password_reset", { ...now, handover, mustChangePassword: 1, sessions: "signed out", aiAppsDisconnected }, before);
    else await recordInHistory(tx, user, "create", { email, ...now, handover, mustChangePassword: 1 });
    return { ...user, role: now.roles.join(", ") };
  });
} catch (error) {
  // 23505 = unique violation; an account with this email is reset above, so this is the username.
  console.error(error.code === "23505" ? `Username ${username} is taken by another user.` : error.message);
  process.exit(1);
} finally {
  await sql.end();
}

console.log(
  `Password for ${[row.email, row.username && `username ${row.username}`].filter(Boolean).join(", ")}, role ${row.role} (${target}). ` +
    `Give it to them now; it works for ${TEMPORARY_PASSWORD_DAYS} days and is not shown again:\n\n${password}\n`,
);
if (!row.active) console.log("This account is switched off, so nobody can sign in with it until an admin switches it back on.");
