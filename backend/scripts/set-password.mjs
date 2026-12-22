#!/usr/bin/env node
// Prints a random one-time password (only its PBKDF2 hash is stored); --admin adds the Admin role, otherwise new users are developers.
import { pbkdf2Sync, randomBytes } from "node:crypto";
import { connect } from "./db.mjs";

// Must stay <= 100000: Workers reject higher PBKDF2 iteration counts.
const ITERATIONS = 100000;

const args = process.argv.slice(2).filter((arg) => !arg.startsWith("--"));
const email = args[0]?.toLowerCase();
const username = args[1]?.toLowerCase() ?? null;
const role = process.argv.includes("--admin") ? "admin" : null;

if (!email || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) || (username && !/^[a-z0-9._-]{2,32}$/.test(username))) {
  console.error("Usage: node scripts/set-password.mjs <email> [username] [--admin]");
  console.error("username: 2-32 of a-z 0-9 . _ -");
  process.exit(1);
}

const password = randomBytes(12).toString("base64url");
const salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, ITERATIONS, 32, "sha256");
const stored = `pbkdf2:${ITERATIONS}:${salt.toString("base64")}:${hash.toString("base64")}`;
const name = username ?? email.split("@")[0];

const { sql, target } = connect();
let row;
try {
  row = await sql.begin(async (tx) => {
    const [user] = await tx`
      INSERT INTO users (email, name, username, password_hash, must_change_password)
      VALUES (${email}, ${name}, ${username}, ${stored}, 1)
      ON CONFLICT (email) DO UPDATE SET
        username = COALESCE(excluded.username, users.username),
        password_hash = excluded.password_hash,
        must_change_password = 1,
        failed_logins = 0,
        locked_until = NULL
      RETURNING id, email, username`;
    if (role) {
      await tx`INSERT INTO user_roles (user_id, role_key) VALUES (${user.id}, ${role}) ON CONFLICT DO NOTHING`;
    } else {
      await tx`
        INSERT INTO user_roles (user_id, role_key)
        SELECT ${user.id}, 'developer' WHERE NOT EXISTS (SELECT 1 FROM user_roles WHERE user_id = ${user.id})`;
    }
    const roles = await tx`SELECT role_key FROM user_roles WHERE user_id = ${user.id} ORDER BY role_key`;
    return { ...user, role: roles.map((r) => r.role_key).join(", ") };
  });
} catch (error) {
  // 23505 = unique violation; the email conflict is handled above, so this is the username.
  console.error(error.code === "23505" ? `Username ${username} is taken by another user.` : error.message);
  process.exit(1);
} finally {
  await sql.end();
}

console.log(
  `Password for ${row.email}${row.username ? ` (username ${row.username})` : ""}, role ${row.role} (${target}). ` +
    `Give it to them now; it is not shown again:\n\n${password}\n`,
);
