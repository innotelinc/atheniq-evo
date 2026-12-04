# Porting the console into the institution

The goal is one platform: everything a staff member or student uses answers on
`registrar.atheniq.institute` and `atheniq.institute`, and
`console.atheniq.institute` is retired. This is a port of features, not a proxy
in front of the old host, so each slice moves the surface *and* the records it
reads into `apps/institution`, and the console stops answering that surface when
the slice is proven.

The console is `upstream/atheniq-console` (Next.js, pinned at `fed4a07b` in
`upstream.lock.json`; its deltas are committed there, so this repo carries no
patch for it). The sizes below were measured at `48cc22c`, the commit this port
was scoped from — not at the pin, which moved for the 1.1.0 release — so read
them as the shape of the job, not a current line count:

| Part | Size |
| --- | --- |
| API route handlers (`app/api/**/route.ts`) | 72 files, 5,572 lines |
| `lib/` (store, award, signara, eligibility, mail, auth, publish) | 8,211 lines |
| Route groups under `app/` | 40 |
| The institution today (`apps/institution/src`) | 5,804 lines |

That ratio is the reason this is sliced rather than rewritten: the institution
cannot absorb 13,000 lines in one change and still be reviewable.

## What decides the order

Two rules, both already in `docs/institution.md`:

1. **The system that owns a fact is the only one that may decide it.** A slice
   either moves ownership of a fact into the institution or it stays in the
   console. Porting a page whose records stay behind the old host is not a port.
2. **Nothing is retired until the replacement is proven on the real hosts.** The
   console keeps running; a slice removes one surface at a time.

Three things are load-bearing and must move inside a slice, not after it:

- **Mobile clients.** `EXPO_PUBLIC_API_BASE` is baked into the app at build time
  (`mobile/eas.json` points it at
  `console.atheniq.institute`). `/api/mobile/v1/**` is the only API the app has,
  and a released app cannot be redirected by an edge change.
- **RevenueCat.** `POST /api/internal/revenuecat/webhook` is called by
  RevenueCat's servers, which do not sign in.
- **Sessionless paths already exempted** in the console host's oauth2-proxy
  (`^/api/mobile/`, the RevenueCat webhook). Any surface that moves loses its
  existing exception and gains whatever the institution requires.

## Slices

Each slice lists what moves, what the institution must own first, and how it is
proven. A slice is finished when the institution answers the surface on the
registrar host and the console route 404s or redirects there.

### 0. One sign-in (prerequisite, no user-visible surface)

Everything below assumes the staff member is already signed in on the registrar.
The institution's staff session is HMAC-signed and owns `atheniq_staff`; the
console has its own login, TOTP and passkeys. Until one platform has one sign-in,
each ported surface arrives behind a second login instead of replacing one.

- Move the console's TOTP enrollment and passkey records into the institution's
  staff model, or adopt OIDC against the estate's Authentik (`docs/institution.md`
  already names that as the end state).
- **Proven by:** signing in once at the registrar, then reaching a ported staff
  route with no second prompt.

### 1. Public verification — `/verify` — **ported** (console route retires in slice 6)

The smallest self-contained surface and the only one with no session at all.

- Moved: `app/verify/page.tsx` and `app/verify/[id]/page.tsx` as one surface —
  `GET /verify` (form) and `GET /verify/:id` (result), served on **both**
  hostnames, with no session and `noindex`. The console's public "recently
  issued" table was deliberately not carried over: it publishes learner names to
  anyone, and this page's own promise is that it reveals nothing beyond the
  award.
- Moved with it: the records. `apps/institution/src/credentials.ts` owns
  `$INSTITUTION_DATA_DIR/credentials.json` — `verifyId`, subject, learner,
  evidence, signer, status, hash, revocation date and reason — written
  atomically, and refused if unreadable. `db.credentials` is no longer read.
- Not moved: the certificate PDF download (`/api/credentials/:id/certificate`).
  The bytes are Signara's render of the award; they arrive with the award flow in
  slice 2, not before it.
- `CREDENTIAL_VERIFY_URL` no longer links out from the page. It is now a
  fallback: an id the register does not hold is redirected there when it is set,
  and reported as not found when it is empty (the default). That fallback must
  answer without a session — the console host puts `/verify` behind Authentik, so
  pointing it at `console.atheniq.institute` would hand a verifier a login wall.
- **Proven on the hosts:** `atheniq.institute/verify` and
  `registrar.atheniq.institute/verify/<id>` answer `200`/`404` from the deployed
  image, with no session, while `registrar.atheniq.institute/signin` still
  answers `200` for staff.
- **Proven by:** `apps/institution/test/verify.test.ts` — a valid `verifyId`
  renders as valid, a revoked one renders as revoked with its date and reason, an
  unknown one renders "no credential found" (404), the results carry `noindex`,
  none of it sets a cookie, the registrar host answers `/verify` without signing
  in while every other registrar path still redirects to `/signin`, a unique id
  prefix resolves and an ambiguous one does not, and the register round-trips
  through its file and refuses a file it cannot read.
- **Still open:** the production register starts empty. Awards recorded by the
  console are in the console's `db.credentials`, which this service cannot read,
  so until slice 2 writes awards here an older certificate's id is reported as
  not found. The page says so ("an award this register has never held") and points
  at the registrar's address rather than pretending the record does not exist.

### 2. Awards and eligibility

- Moves: `lib/award.ts`, `lib/eligibility.ts`, `app/credentials/**`,
  `app/api/credentials/**` (POST/PATCH), and the Signara submission flow.
- The institution becomes the owner of "a credential was awarded", which the
  bridge currently asks the console about (`docs/institution.md` — "the bridge
  asks; the institution does not decide"). The bridge's call has to move in the
  same change, or two systems will issue awards.
- **Proven by:** the registrar awards an eligible completion, Signara returns a
  signed credential, the verification page from slice 1 shows it, and an
  ineligible one is refused by the institution.

### 3. Degree plans and student records

- Moves: `app/students/**`, `app/staff/**`, `app/api/students/**`,
  `app/api/staff/**`, and the plan records.
- This is where the registry and the console overlap: the institution already
  owns the student, the student number and the enrollment. The console's student
  pages become views over the institution's registry, not a second copy.
- **Proven by:** the roster the registrar sees and the roster the console showed
  agree for every student, including a student created in the institution after
  the move.

### 4. The mobile API

- Moves: `app/api/mobile/v1/**` (20 route files, 1,634 lines), including login,
  catalog, lessons, progress, coach, purchases and registrar issue.
- This slice ends the console's public life: once the app's API is on the
  registrar, `console.atheniq.institute` exists only for the web UI slices not yet
  moved.
- The app release that points `EXPO_PUBLIC_API_BASE` at
  `https://registrar.atheniq.institute` ships **before** the old paths are
  removed, and the RevenueCat webhook path moves with it (its subscription in the
  RevenueCat dashboard is updated by hand, in the same window).
- **Proven by:** the released app signs in, lists courses, reports progress and
  completes a purchase against the registrar; the RevenueCat webhook answers 200
  from an external caller with no session.

### 5. Payments, news and the remaining staff surfaces

- Moves: `app/pay/**`, `app/news/**`, `app/api/checkout/**`,
  `app/api/purchases/**`, `app/api/premium/**`, `app/site/**`.
- **Proven by:** each surface answers on the registrar host and the console host
  no longer serves it.

### 6. Retire the host

- `console.atheniq.institute` stops being a proxy host; the console container is
  removed from `192.168.1.59`; `docs/cutover.md` and `docs/institution.md` lose
  their console rows.
- **Proven by:** the name no longer resolves to the console, and every path in the
  inventory above answers on the registrar host.

## What deliberately does not move

- **The OLX publish pipeline** (`lib/publish.ts`, 576 lines). It builds and pushes
  course bundles into the LMS; the institution reports catalog drift instead
  (`sync.ts`). Moving it would put an LMS writer inside the portal process.
- **The LMS and Signara themselves.** They keep their own hosts and deployments.
- **Vaultwarden, mail rotation and alerts** are operations, not platform surfaces.

## Orders of dependency, in one line

Sign-in (`0`) precedes every staff surface; the credential records (`1`) precede
awards (`2`); the records move (`3`) precedes the mobile API (`4`), because the
app reads enrollments and progress; the app release precedes removing its old
paths (`4`, then `6`).
