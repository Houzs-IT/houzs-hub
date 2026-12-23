# Houzs IT Hub

Read [docs/code-rules.md](docs/code-rules.md) before you write or change code. It covers naming, comments, where files go, and what CI checks.

The rules people break most:

- New API routes mount through their tree's `index.ts` (`routes/sys`, `routes/portal`, `routes/mcp`), after its sign-in guard. Never mount a feature route straight from `backend/src/index.ts`: it skips sign-in.
- No em or en dashes, JSDoc, TODO comments, `any`, `@ts-ignore` or `console.log`. File names are kebab-case, or PascalCase `.tsx` for components.
- Name things after what they hold, callback parameters included: no single letters beyond `i`, `e` and `c`, and no `x`, `v`, `hit`, `one` or `bad`. Helpers start with a verb.
- Do not rename existing code or move files unless the task asks for it.
- Local dev uses the throwaway Docker Postgres from the README, so test submits and deletes are fine locally. If `DATABASE_URL` in `backend/.env` is a Supabase address, `npm run dev` talks to the live database instead: then never run deletes or test submits.

A pull request that changes what people see needs before and after screenshots, taken with test records. See "Before and after screenshots" in [docs/code-rules.md](docs/code-rules.md).

Before you finish, run from the repo root: `npm run typecheck`, `npm run check:rules`, `npm --prefix backend test` and `npm run build`.
