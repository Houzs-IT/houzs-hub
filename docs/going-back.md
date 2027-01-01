# Going back to the previous version

For when a change that was just released breaks something. These steps were checked against `.github/workflows/deploy.yml`; they have not been rehearsed.

**Going back does not undo a database change.** A migration that ran stays applied, and the older code then runs against the newer database. Before going back, look at what the bad release added under `backend/src/db/migrations`. If the older code cannot work with it, do not go back: fix forward with a new change instead.

**There is one release you cannot go back past:** the one that adds the store of the maintenance switch (`MaintenanceSwitch`, migration tag `v2` in `backend/wrangler.toml`). Cloudflare refuses a rollback to a version from before a new store class, and an older commit does not know the tag. If that release itself is bad, fix forward with a new change.

## Who may do it

- The GitHub way needs write access to this repository.
- The by-hand way needs access to the company's Cloudflare account.

## 1. Quickest: run the last good release again

1. On GitHub, open **Actions**, then **Deploy**.
2. Open the newest green run on `main` from **before** the bad change.
3. Press **Re-run jobs**, then **Re-run all jobs**.
4. Wait for both jobs to turn green, then check the hub.

Choose **all** jobs: the built website is kept for one day only, so the deploy job alone cannot find it later. GitHub allows a re-run for 30 days after the first run.

The re-run checks and builds that older commit, applies no newer migration (it does not have the files), and publishes the older Worker and website. Secrets in Cloudflare are not changed.

## 2. Then take the change out of `main`

The next merge to `main` releases everything on `main` again, the bad change included. So open the bad pull request on GitHub, press **Revert**, and merge the new pull request. That release is the lasting fix. Keep any migration file of the bad change in place: a file that has run is never edited or removed.

## 3. If GitHub cannot run it

On a computer with Node 22, signed in to Cloudflare with `npx wrangler login`:

```bash
git checkout <the last good commit>
npm run install:all
npm run deploy
```

This builds and publishes the Worker and website. It does not touch the database. Do step 2 as well.

## Undoing a database change

Nothing does this for you. Newer migration files carry their undo step as a comment in the file; older ones have none. Have the step reviewed and put it in a **new** migration with the next number, then release it the normal way.
