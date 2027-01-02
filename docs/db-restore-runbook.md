# Nightly database backup: setup and restore

**What runs.** Every night at 03:25 Malaysia time `.github/workflows/nightly-db-backup.yml`
copies the production database (schema `public`, everything this application owns), encrypts
the copy on the GitHub machine with a public key, stores it in a private Cloudflare R2 bucket,
then reads it back and compares it. On the 3rd of each month
`.github/workflows/backup-restore-drill.yml` downloads the newest copy, opens it, loads it into
a scratch Postgres on the GitHub machine and compares every table's row count with the list
written when the copy was taken. The drill never touches production.

**A green run means a copy was stored and read back.** While any setting below is missing,
both jobs end RED and the first line of the run names what is missing. There is no quiet
"skipped" state.

**Kept:** 30 nights under `houzs-hub/daily/` and 12 months under `houzs-hub/monthly/`
(the first backup of each month). The bucket's lifecycle rules do the deleting, never the job.

**Status: proven on a throwaway local Postgres 16 only** (`scripts/backup/selftest.sh`).
UNTESTED against production and against R2 until the setup below is done: run the nightly job
once by hand, then the drill once by hand, and correct this page with what you saw.

## One-time setup (owner)

One bucket and one key pair serve every Houzs system; each system writes under its own prefix.
If the bucket and key pair already exist for another system, skip to step 4.

1. **Key pair**, on your own computer:

   ```sh
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:4096 -out backup-private.pem
   openssl pkey -in backup-private.pem -pubout | base64 | tr -d '\n' > backup-public.b64
   ```

   `backup-private.pem` is the only thing that opens a backup. Keep one copy offline. If it is
   lost, every backup is unreadable.
2. **Bucket**: Cloudflare dashboard, R2, Create bucket. Public access off, no custom domain.
   Never reuse an application's file bucket.
3. **Bucket token**: R2, Manage API tokens, Create: Object Read & Write, this bucket only. Note
   the Access Key ID, the Secret Access Key and the Account ID.
4. **Lifecycle rules** on the bucket (Settings, Object lifecycle rules), two for this system:
   prefix `houzs-hub/daily/` delete after 30 days; prefix `houzs-hub/monthly/` delete after
   365 days. Do not add a rule for all objects: it would delete the monthly copies too.
5. **GitHub secrets** of this repository (Settings, Secrets and variables, Actions):

   | secret | value |
   | --- | --- |
   | `DATABASE_URL` | already there (the deploy uses it); nothing to do. A pooler address on port 6543 is switched to the session port 5432 by the job itself. |
   | `BACKUP_R2_ACCOUNT_ID` | the Account ID |
   | `BACKUP_R2_ACCESS_KEY_ID` | the Access Key ID |
   | `BACKUP_R2_SECRET_ACCESS_KEY` | the Secret Access Key |
   | `BACKUP_R2_BUCKET` | the bucket's name |
   | `BACKUP_PUBKEY` | the one line in `backup-public.b64` |
   | `BACKUP_PRIVKEY` | the content of `backup-private.pem`. Only the restore drill reads it. |

   `BACKUP_PRIVKEY` in GitHub is what lets the drill run by itself. It also means that whoever
   can change this repository's workflows could open a backup, so keep that group small. Leave
   it out and the nightly backup still works; only the drill stays red.
6. Actions, **Nightly database backup**, Run workflow. A good run ends with
   `backup stored: houzs-hub/daily/<date>/ (2 encrypted files, read back and compared)`.
   Then run **Monthly restore drill** once; a good run ends with `restore check passed`.

## Restoring

1. Download the night's two files (`<name>.tgz.enc` and `<name>.key.enc`) from the bucket, in
   the Cloudflare dashboard or with `scripts/backup/r2.sh newest houzs-hub ./download`.
2. Open them with the private key:

   ```sh
   BACKUP_PRIVKEY="$(cat backup-private.pem)" bash scripts/backup/seal.sh open \
     download/<name>.tgz.enc download/<name>.key.enc ./opened
   ```

   `opened/backup/` now holds the real database: `<name>.dump`, `manifest.txt` (the row count
   of every table) and `extensions.txt`. Keep it on your own machine and delete it afterwards.
3. Load it into an EMPTY scratch Postgres of the same major version first, and let the check
   compare every table with the manifest:

   ```sh
   RESTORE_DB_URL=postgresql://postgres:<password>@127.0.0.1:5432/<empty database> \
     bash scripts/backup/restore-check.sh opened/backup
   ```
4. Putting it into a new production database is a decision, not a command: everything entered
   after the backup was taken is lost. The dump keeps owners and grants, so into a new Supabase
   project use `pg_restore --no-owner --dbname "<its Session pooler connection string>"
   opened/backup/*.dump`, then point the Worker's Hyperdrive configuration and the
   `DATABASE_URL` secret at it.

## The health page watches every system's backup

Every hour the hub asks GitHub for the runs of the nightly backup workflow of each repository listed
in `backend/src/services/health/backup-age.ts`, and its own health report gets one line per
system: fine while the last good run is 36 hours old or less, a warning when it is older or when
the run fails at the step "Check the backup is set up" (secrets missing).

It reads with the GitHub keys the hub already holds for starting the mail sync
(`GH_DISPATCH_TOKEN_HOUZS_IT`). The runs of a public repository can be read with any GitHub key, so
for those the hub falls back to the other key it holds (`GH_DISPATCH_TOKEN_HOUZS_CENTURY`). A public
repository without the workflow shows "None", a warning: no backup of our own is made. A private
repository whose owner the hub holds no key for is shown as "Not connected" and is not watched. To watch one, give the hub a fine-grained GitHub token with
**Actions: Read-only** on that repository as a Worker secret, and name that secret in the
repository's line in `backup-age.ts`.

## What it does not cover

- Supabase's own schemas (`auth`, `storage`, `realtime`, `vault`, `extensions`, `graphql`,
  `pgbouncer`): Supabase creates them in every project and the hub keeps nothing in
  them. A schema that is neither the application's nor Supabase's is named in a warning.
- Uploaded files (ticket attachments and meeting files in R2). They are not in the database.
- Anything entered between the last backup and the loss: up to one day.
