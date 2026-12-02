# Patches

Small, reviewable deltas on the upstream repositories — not forks. Each series is
generated against the commit in `upstream.lock.json` and applied by
`scripts/bootstrap.sh`.

Only OpenMAIC has a patch. The console's deltas — the bridge service routes, the
course-catalog handoff, the Plus subscription and the app pointed at the console
host — are committed in `innotelinc/atheniq-console`, so
`patches/atheniq-console/` holds nothing but a note saying so.

```bash
bash scripts/bootstrap.sh --check   # do they still apply to the pinned commits?
```

## openmaic/0001-atheniq-classroom-integration.patch

| File | Change |
| --- | --- |
| `lib/server/identity/host/atheniq-classroom.ts` | **new** — verifies the bridge's `atheniq_classroom` cookie (HS256 via Web Crypto) and answers an owner principal `atheniq:<sub>`, with publish rights only for staff roles. |
| `instrumentation.ts` | registers that method, and only when `ATHENIQ_BRIDGE_JWT_SECRET` is set. |
| `app/api/atheniq/classroom/route.ts` | **new** — the binding the UI may know: bridged?, course, learner. No token leaves the server. |
| `app/api/atheniq/completion/route.ts` | **new** — HMAC-signed completion callback; identity and course come from the token, never the body. |
| `components/atheniq/atheniq-completion-reporter.tsx` | **new** — the one control rendered, only when bridged. |
| `app/classroom/[id]/page.tsx` | mounts the reporter beside the classroom. |

Uses OpenMAIC's documented host identity extension point (`OwnerAuthMethod`) and
its documented host-code directory, so no core identity file is modified and the
boundary test that guards those headers still holds: the cookie is read only
inside `lib/server/identity/host/`.

## Verified against the pinned commit

```bash
cd upstream/OpenMAIC
pnpm install --frozen-lockfile
NODE_OPTIONS=--max-old-space-size=6144 pnpm exec tsc --noEmit -p tsconfig.json
pnpm build
```

Both pass at the pinned commit: `tsc` exits 0 and `next build` emits
`/classroom/[id]`, `/api/atheniq/classroom` and `/api/atheniq/completion`. Two
gotchas worth knowing before running them:

- `tsc` needs the larger heap. The default 2 GB aborts with "Ineffective
  mark-compacts near heap limit" on this monorepo.
- The install's own `postinstall` shells out to `pnpm run build:packages`, so
  `pnpm` must be on PATH; a corepack shim or a global install is enough.

## Regenerating after an upstream bump

```bash
cd upstream/OpenMAIC && git checkout <new commit> && git apply ../../patches/openmaic/*.patch
# fix conflicts, then regenerate from the touched paths only:
git add -- instrumentation.ts 'app/classroom/[id]/page.tsx' \
  lib/server/identity/host/atheniq-classroom.ts app/api/atheniq components/atheniq
git diff --cached --binary -- instrumentation.ts 'app/classroom/[id]/page.tsx' \
  lib/server/identity/host/atheniq-classroom.ts app/api/atheniq components/atheniq \
  > ../../patches/openmaic/0001-atheniq-classroom-integration.patch
git reset
```

Name the paths rather than using `git add -A`: `node_modules/` and
`public/vendor/standalone-player/` are untracked in that checkout, and staging
them takes minutes and produces a patch no one can review.

Update `upstream.lock.json` in the same commit. A patch that no longer applies is
a signal to read the upstream change, not to force it.
