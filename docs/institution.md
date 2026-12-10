# The institution

AthenIQ Institute is the university the rest of this estate serves. This document
describes the institution surfaces added in `apps/institution`, how they relate
to the console, the bridge and the LMS, and what a real institution still needs
before it should put its name on a degree.

The short version: **one service, one container, several hostnames.**

On 29 Nov 2026 the container runs as the Coolify resource `atheniq`
(`xw65pbpnsz7vlw2uhf0hbnpv`) on i2 (`192.168.1.52`), publishing host port `8098`.
The NPM edge on `192.168.1.71` is the only ingress and preserves `Host`; the
service chooses its surface from that name.

| Host | NPM proxy host | Forwards to | Surface |
| --- | --- | --- | --- |
| `atheniq.institute`, `www.atheniq.institute` | 206 | `192.168.1.52:8098` | public site, admissions, student portal |
| `atheniq.innotel.site`, `registrar.innotel.site` | 412 | `192.168.1.52:8098` | the same container: public site and the registrar console |
| `registrar.atheniq.institute` | 331 | `192.168.1.52:8098` | the registrar sign-in and panel (same container; cut over 30 Nov 2026) |

`INSTITUTION_ORIGIN` on the resource is `https://atheniq.institute` — the name
the site prints in its own links — and `REGISTRAR_ORIGIN` is
`https://registrar.atheniq.institute`. Both live in the gitignored
`deploy/coolify/.env.coolify` and are applied by
`node scripts/coolify-deploy.mjs`; a hostname change is an environment change and
a deploy, never an image edit.

Until 29 Nov 2026, proxy host 206 sent `atheniq.institute` to
`192.168.1.59:8085`, a static marketing page from a different repository. That
target still answers there, and the edge keeps the pre-change proxy-host record
as `/root/atheniq-206-20261129T022950.json` on `192.168.1.71`: PUT that record
back with `forward_host` `192.168.1.59` and `forward_port` `8085` to restore the
marketing page. Proxy host 331 has its own pre-change record, saved when
`registrar.atheniq.institute` moved from the console at `192.168.1.59:8091` to
this container on 30 Nov 2026: `/root/atheniq-331-20261130T001438.json`.

**One console.** This is the staff console, and it owns the catalog. The Next.js
console in `upstream/atheniq-console` keeps awards, degree plans and the service
routes the bridge calls, but it takes no registrar host and no longer authors
courses: its `/courses` and `/generate` pages answer `308` here
(`INSTITUTION_CONSOLE_URL`). Adding a second catalog editor was two answers to
"what is this course", and the institution's answer is the one the portal
registers against. One migration dependency comes with the cutover: the console's
mobile app (`upstream/atheniq-console/mobile`) defaults to
`https://registrar.atheniq.institute` for its API and privacy URL. Point
`EXPO_PUBLIC_API_BASE` and `privacyPolicyUrl` at the console's own host (or at
this service, once it serves those routes) before the registrar host moves.

## Who owns what

The estate already has one rule: the system that owns a fact is the only one
that may decide it. The institution extends the table rather than replacing it.

| Fact | Owner | Everyone else |
| --- | --- | --- |
| A person applied | Institution registry | admissions staff read it; nobody else |
| A person is admitted, and their student number | Institution registrar | the console receives the learner id `lrn_…` |
| A student's portal account and password | Institution registry | the bridge never sees a password |
| An `@atheniq.institute` address | Institution registry (reserved) → mail provider (delivered) | the portal displays its state |
| The Institute's course catalog and teaching schedule | Institution console (`src/catalog.ts`, `src/ai.ts`) | the public site, the portal and the LMS sync read it; the LMS serves the courseware; the Next.js console redirects its course pages here |
| Registration for a term course | Institution registry | the LMS enrollment is the next sync |
| Courseware, progress, gradebook | Open edX LMS | bridge writes completion and optional grade |
| What an AI classroom observed | Bridge ledger | portal and console read it |
| Eligibility for an award | Console (`lib/eligibility.ts`) | the bridge asks; the institution does not decide |
| Signature and verification | Signara | the console holds the award; the registrar links to it |

The student id issued here is `lrn_…` and is the **same id** the bridge mints
classroom tokens for and the console records. There is no mapping table: one
person, one id, from application to award.

## The student lifecycle

```
apply ─────────► application (status: submitted)
                    │
                    │ registrar reads, interviews, decides
                    ▼
admit ─────────► one write creates:
                    · student number   ATH-2027-0001
                    · student id       lrn_…
                    · portal account   scrypt password, forced change
                    · mailbox          first.last@atheniq.institute (reserved)
                    │
                    ▼
activate ──────► student signs in with the temporary password,
                    sets their own, reaches the portal
                    │
                    ▼
register ──────► seat held (seats are real; a full studio is full)
                    │
                    ▼
learn ─────────► AI classroom (bridge token, console launch)
                    │
                    ▼
complete ──────► completion fan-out → LMS, console, Signara
                    │
                    ▼
award ─────────► signed credential with a verify id, verifiable by anyone
```

Admission is the only place a password is minted, and the plaintext is returned
**once**, to the registrar, on the confirmation page. It is stored only as a
scrypt hash. If that page is lost, the registrar issues a reset; nobody can
recover the password, including the Institute.

## Dates are data

Every term in `content.ts` carries ISO dates for when applications open, the
priority deadline, when applications close, when registration closes, and when
teaching starts. `createApplication` refuses a term before its opening date or
after its closing date (inclusive, end of day UTC), and `register` refuses a
term once `registrationCloses` has passed. The admissions page, the top bar, the
program pages, the apply form, the timeline and the portal's term headers are
generated from those same fields, so a date cannot be advertised in one place
and enforced differently in another.

## The course catalog

Courses are data, not code. The institution console's **Courses** section is the one writer of
`$INSTITUTION_DATA_DIR/catalog.json`, and every surface reads it: the public
program pages and the academic schedule, the student's registration page, the
registrar's roster, and the LMS sync.

- **Add, edit, remove.** A course record is the catalog entry, the registration
  rules and the LMS runtime key in one. The code (`AI101`) and term (`2027A`)
  produce `course-v1:AthenIQ+AI101+2027A`. A code is not editable: removing and
  re-adding is the honest way to change one, because enrollment and classroom
  records name it.
- **A removal is refused while enrollments exist.** Archive the course instead;
  a delete that orphans a student's record is worse than a catalog that keeps a
  retired course.
- **Draft versus published.** Only a published course is listed for students and
  open for registration. A draft is a registrar's working record.
- **The seed is `content.ts`.** A new data directory materializes the published
  curriculum on first boot, so the public site never points at an empty catalog.
  After that the file is the source of truth.

### Generated with AI

`/courses/generate` turns a sentence into a complete draft: title, summary,
description, outcomes, prerequisites, audience, 3–6 modules with typed lessons
and minutes, an assessment per module, and a grading mix that must sum to 100%.
Two engines, one contract:

- **The model gateway** — `OMNIROUTE_BASE_URL`, `OMNIROUTE_MODEL`,
  `OMNIROUTE_API_KEY` (server-side only, never in a view or the browser). The
  reply is coerced back into the draft schema, so a malformed answer cannot
  reach the catalog.
- **The curriculum rules** — deterministic and dependency-free, used when no key
  is configured or the gateway fails. The preview says which engine wrote the
draft.

Nothing is saved until a registrar accepts the draft. Acceptance writes a normal
course record with `source: "ai"`, so it is edited and published exactly like a
hand-authored one.

### In sync with atheniq.courses

`POST /courses/sync` reads the LMS public catalog
(`GET /api/courses/v1/courses/`, no token) and matches by course code. The
console then shows, per course, whether the LMS serves it, and separately lists
courses the LMS serves that the catalog does not hold, with an **Import** action
that creates a local draft. A failed check records the reason and keeps the last
good picture; it never blanks the page.

The check in the console is read-only, but the catalog is no longer one-way.
`deploy/openedx/lms-publish.py` runs on the LMS host every five minutes
(`atheniq-lms-publish.timer`), reads `GET /api/admin/courses` here and
`GET /api/courses/v1/courses/` from the LMS, and closes the gap through the CMS
management command, because Open edX has no REST endpoint that creates a course:

- a **published** catalog course the LMS does not serve is created as
  `course-v1:<org>+<code>+<term>`, with the display name `CODE — Title`;
- a course whose title was edited here is renamed in the LMS;
- a course already present under that number and run is left alone, so the run
  is idempotent and safe on a timer;
- drafts are not published — a draft is the registrar's working record.

Installed on `atheniq`: the script at `/usr/local/sbin/atheniq-lms-publish`, the
units under `/etc/systemd/system`, and `/etc/atheniq/lms-publish.env` (mode 0600)
holding `ATHENIQ_ADMIN_TOKEN`, `ATHENIQ_LMS_USER` (the Studio user the command
acts as) and optionally the hosts and container name. `systemctl start
atheniq-lms-publish.service` runs it once; `journalctl -u` shows each creation
and rename. Deleting a course in the registrar does **not** delete it from the
LMS: retiring taught courseware is a Studio decision, not a catalog edit.

### The AI classroom follows the catalog

A course is the classroom's brief. Saving it — creating one, editing its title,
summary or outcomes, accepting an AI draft, importing an LMS course — starts an
OpenMAIC generation job from what was just saved, through the bridge's
`POST /v1/classrooms` (or `OPENMAIC_GENERATE_URL` when no bridge is configured).
The job is started after the response, so a registrar never waits on the
generator, and the result is recorded on the course as its classroom.

A save that changes nothing the generator reads (a seat count, a status) keeps
the room it has: the classroom reference carries a digest of the requirement it
was built from. An archived course is not regenerated. If the generator refuses,
the course is still saved and the reason is logged; the page keeps the last
classroom it had.

A course's **AI classroom** page embeds that classroom, signed with a 15-minute
instructor token issued by the bridge. It needs `ATHENIQ_BRIDGE_URL`,
`ATHENIQ_BRIDGE_SERVICE_TOKEN` and `OPENMAIC_PUBLIC_URL`; without them the page
says embedding is not configured (generation needs the bridge pair, not the
public origin).
For the iframe to carry the HttpOnly `atheniq_classroom` cookie, the console and
OpenMAIC must be same-site: set `ATHENIQ_CLASSROOM_COOKIE_DOMAIN` to the shared
parent domain in production (or run both on the same host in development). The
page's CSP allows exactly that one frame origin.

On the real hosts that pair is:

| Role | Host | Serves |
| --- | --- | --- |
| Console | `registrar.atheniq.institute` | this service, port 8080 |
| Classroom | `classroom.atheniq.institute` | OpenMAIC, reached by the browser |
| Bridge | internal (`http://192.168.1.59:8787`) | the console calls it server-side; only the service token is a way in |

`classroom.atheniq.institute` is under the same registrable domain as the
registrar, which is why the cookie works there: set
`ATHENIQ_CLASSROOM_COOKIE_DOMAIN=.atheniq.institute`, `COOKIE_SECURE=true` and
`OPENMAIC_PUBLIC_URL=https://classroom.atheniq.institute` on the institution.
The host is served **by the bridge**, not by OpenMAIC directly: the edge sends
`classroom.atheniq.institute` to `192.168.1.59:8787`, and the bridge verifies the
`atheniq_classroom` token before proxying to OpenMAIC on its private network.
That is deliberate — OpenMAIC runs as one owner, so publishing its own port
would hand every generated classroom to anyone with the address. The proxy also
rewrites `frame-ancestors` to name the registrar, since OpenMAIC's build-time
policy does not.

The earlier host, `class.atheniq.courses`, is a different registrable domain and
sits behind Authentik; a cookie set by the registrar cannot reach it, and its
single sign-on redirect list does not include an `atheniq.institute` name, so it
cannot serve this embed. It remains the LMS-facing classroom host.

Proof, in order: sign in at the registrar, open a course's **AI classroom**,
press **Start classroom** (the bridge creates it), then **Sign in to classroom**.
The iframe then loads `https://classroom.atheniq.institute/classroom/<stage>`
through the bridge's gateway, which is the only route into OpenMAIC.
`docs/cutover.md` has the same proof as commands for both real hosts.
The response sets `atheniq_classroom` with `Domain=.atheniq.institute; Secure;
HttpOnly; SameSite=Lax`, and the iframe at `classroom.atheniq.institute` renders
the room as the registrar's identity instead of asking for a sign-in. A room is a generation job before it is a stage: the launch response names one
only once the run has written its outline. Opening the classroom page therefore
asks the bridge for the room again (`GET /v1/classrooms/<id>`), which reads
OpenMAIC's run (`GET /api/generation-runs/<run>`) as the room's own learner and
keeps the stage it finds on the record. The iframe then deep-links to
`/classroom/<stage>`. The same read returns the run's state (`generating`,
`paused`, `completed`, …), which is kept on the course: a room that exists but
has no stage yet shows what the generator is doing instead of an embedded
library that reads as "this course has no classroom". A paused run says so,
naming its job, so staff can tell "still being written" from "stopped on an
upstream limit" without opening OpenMAIC. A sign-in wall inside the frame means
the cookie did not cross: compare the two hostnames, the cookie's `Domain`, and
that both are HTTPS.

### Narration runs on the classroom's own voice server

OpenMAIC renders each scene's narration through the speech slot in its
deployment file (`openmaic.yml`), not through a workspace setting: a custom
speech endpoint is a deployment-layer choice by design. This estate points that
slot at `local-tts` (`preset: openai-tts`, `tts-1`) on the voice server in
`deploy/speech`, answering the OpenAI `audio/speech` shape. It renders with
Deepgram Aura when `DEEPGRAM_API_KEY` is set (MP3, the better voice) and falls
back to Piper on the same CPU (WAV, unbilled) whenever Aura refuses — an outage
or a spent balance cannot stop a classroom mid-narration. That fallback is why
the paused backfill runs could finish at all: the Gemini key they had been using
was on a project with a 100-request daily TTS cap, which a single classroom
exhausts on its own.

```sh
cd deploy/speech && docker compose -p openmaic-speech up -d --build
```

The key lives in `speech.env` beside that file (mode 0600, not in git); the only
key in it today is Deepgram's.

The service joins OpenMAIC's network as `atheniq-speech:5050`, so the slot's
`baseUrl` is `http://atheniq-speech:5050/v1`. Changing the engine is an edit to
that image plus a restart; `openmaic.yml` needs a container recreate
(`docker compose up -d --force-recreate openmaic`) because it is read once at
startup.

#### Voices

A classroom asks for one of the OpenAI voice names (`alloy`, `onyx`, …), so the
server translates that into an Aura model: one endpoint can speak in several
voices, and the deployment chooses between them by naming a different voice in
its speech slot.

| Voice | Aura model |
| --- | --- |
| `alloy` (the default) | `aura-2-thalia-en` |
| `echo` | `aura-2-orpheus-en` |
| `fable` | `aura-2-andromeda-en` |
| `onyx` | `aura-2-arcas-en` |
| `nova` | `aura-2-helena-en` |
| `shimmer` | `aura-2-cora-en` |

`DEEPGRAM_VOICES` extends or overrides the table (`alloy=aura-2-zeus-en,…`),
`DEEPGRAM_MODEL` is what an unknown or absent name falls back to, and an id that
is already an `aura-…` name is used as it stands. `/health` lists the table in
force, and every clip's response carries `x-speech-voice` with the model that
spoke it, so a voice change is confirmable rather than assumed.

A voice is a *deployment* choice, not a per-course one: the classroom's job
endpoint takes a requirement, and a run's own voice preference is not something
it accepts. Two programs narrating in different voices therefore means two
speech deployments, not a setting in the catalog.

#### Re-voicing a room

A run that paused before the voice changed keeps the clips it had. `revoice.py`
beside the service re-renders those clips: it finds the stage's clips that are
not in the current format, reads the line each one speaks from the stage's own
scenes, renders it again through the service, and repoints the asset at the new
bytes. Clip ids do not change, so no scene, outline or classroom link moves, and
the affected rows are copied to `asset_entries_revoice_backup` and
`asset_blobs_revoice_backup` first.

```sh
python3 revoice.py --stage stage-3vFVj-6AMR2M            # what it would do
python3 revoice.py --stage stage-3vFVj-6AMR2M --apply    # do it
```

### Backfilling classrooms

A catalog that predates generation has courses with no room. The machine API
ows that repair:

```sh
curl -sS -X POST https://registrar.atheniq.institute/api/admin/classrooms/backfill \
  -H "Authorization: Bearer $ATHENIQ_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{}'
```

The console's courses page offers the same walk as a button — “Generate N
classrooms” — while any course is without a room, so the repair does not need a
token to hand. It walks the catalog in code order and starts a room for every
course whose stored requirement digest does not match, one at a time; a second
call is a no-op. `{"codes":["AI101"]}` narrows it and `{"limit":5}` bounds one run.
OpenMAIC refuses more than five concurrent generations (`ACTIVE_RUN_LIMIT`), so
run the backfill again after a wave finishes; a refusal records nothing and the
next call retries it.

### Completions reach the LMS

The bridge writes a classroom completion to Open edX's completion API, against
the course block (`block-v1:…+type@course+block@course`) unless
`LMS_GRADE_USAGE_ID` names a graded block. It addresses the learner by LMS
username, so a completion without one is recorded as skipped rather than
written to a guess. The LMS bearer is minted from `LMS_CLIENT_ID` and
`LMS_CLIENT_SECRET` (an OAuth2 client-credentials application whose user is
staff) and cached until it nears expiry, so a long-running bridge does not go
quiet when a static token lapses. Only the LMS step is required: an estate
without the console or the credential service still records the completion as
delivered instead of retrying it forever.

### A registration becomes an enrollment

The seat is the registrar's decision; the courseware is the LMS's. A student who
registers in the portal is handed to the bridge (`POST /v1/enrollments`, service
token) in the same request, and the bridge writes Open edX's
`POST /api/enrollment/v1/enrollment` for the course's own runtime key, addressing
the learner by LMS username when one is known and otherwise by the student's
`@MAIL_DOMAIN` address. The answer — `enrolled`, `skipped` or `failed`, with the
LMS's own words — is kept on the enrollment and shown in the LMS column of the
student's page in the console.

The order matters and is deliberate: the registry records the seat first, and a
bridge or LMS that cannot deliver never undoes a registration the student has
already made. A `failed` answer means the LMS has no account for that address
yet, or the course key is not built there; it is the registrar's signal to
provision the learner or publish the course, not a reason to refuse the seat.

Registrations recorded before this existed are handed over by the same walk:

```sh
curl -sS -X POST https://registrar.atheniq.institute/api/admin/enrollments/backfill \
  -H "Authorization: Bearer $ATHENIQ_ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{}'
```

The console's overview offers it as **Send registrations to the LMS**. It skips
any seat the LMS already confirmed, so a second run only retries what failed, and
it reports the learners it could not place by address — those addresses have no
LMS account, which no retry creates; they have to be admitted there first.
Completed enrollments are left alone, because completing a seat already says the
courseware was used.

## Accounts and the `@MAIL_DOMAIN` address

Rules the registry enforces:

- **One address per student.** `first.last@atheniq.institute`, ASCII-folded and
  lower-cased; a collision becomes `first.last2@`, then `3`, and so on.
- **The address is permanent.** It is not derived from the program or the
  intake, so a student who changes program keeps it.
- **The mailbox starts `reserved`, then becomes `active`.** `MAIL_PROVIDER=local`
  reserves the address in the registry only. With `MAIL_PROVIDER=stalwart`,
  admission creates the account at the provider in the same request, and a
  failure leaves the address reserved rather than blocking the portal account.
  Reserved addresses are never silent: the roster lists them with a per-student
  retry, and the dashboard names how many are waiting.
- **The account is issued, not self-service.** An application creates no account.
  Acceptance creates one. There is no public sign-up form that can mint a student
  id, and no route that lets a browser choose its own student number.

### Connecting Stalwart

The Institute uses Stalwart at `mail.innotel.us`. The registry remains the
source of truth for who exists; Stalwart is the delivery system.

1. **Create the domain in Stalwart** under Management → Domains. It must equal
   `MAIL_DOMAIN` (`atheniq.institute` by default). If the Stalwart domain is
   `innotel.us`, set `MAIL_DOMAIN=innotel.us` so issued addresses and accounts
   agree; the service refuses to provision an address outside that domain.
2. **Create an API key** under Account › Credentials › API Keys and put it in
   `STALWART_TOKEN`. Give it `Inherit` permissions. Stalwart refuses an account
   change when the caller does not hold every permission of the target account,
   so a key narrowed to the `sys*` names alone cannot create a normal user: it
   answers `not authorized to grant permissions: jmapQuotaGet …`. The key is a
   bearer credential and must stay out of the browser and version control.
3. **Set** `MAIL_PROVIDER=stalwart` and `STALWART_URL=https://mail.innotel.us`.
   `STALWART_QUOTA_BYTES` is optional (`0` means no per-mailbox quota).
4. **Publish** MX, SPF, DKIM and DMARC for the mail domain. Stalwart's domain
   page generates the records when DNS management is manual.
5. **Test** one admission. The registrar's confirmation should say the mailbox is
   active, and the student's temporary password should open both the portal and
   the mailbox. Changing the portal password or resetting access updates the
   Stalwart credential as well.

**When the mail server authenticates through a directory.** Stalwart can run on
an internal directory or on an external one (OIDC, LDAP, SQL). With an external
directory — the usual setup when single sign-on already exists — the server
refuses any password on an account (`Cannot set credentials for accounts in an
external directory`), and on the open-source edition that applies to every
domain, whatever a domain's own `directoryId` says. The service detects this on
the first admission: it creates the mailbox without a credential, and the
student signs in to mail through the directory rather than with the temporary
password. The registrar's confirmation says so. Portal passwords and mail
passwords are then separate systems, which is the point of SSO.

At startup the service runs one `x:Domain/query` for `MAIL_DOMAIN`. That single
call proves all three settings: the URL answers, the key is accepted, and the
domain exists. If any of them is wrong the service exits with
`mail preflight failed: <reason>` and a line naming the setting to fix, rather
than starting and failing during an admission. A passing preflight does not
prove delivery — the admitted mailbox is still the real test.

If Stalwart goes down after startup the admission still succeeds and the address
stays `reserved`. The roster lists every reserved address with its own **Retry
mailbox** action, and the console dashboard carries a banner while any remain; a
retry issues a new temporary password and asks the provider again. With
`MAIL_PROVIDER=local` the retry explains that there is no provider to reach
rather than pretending to try. The registrar console and portal both show the
status, so a mixed migration is visible per student.

Stalwart's management API is JMAP at `/jmap/`, not a REST endpoint. The calls are
in `apps/institution/src/mail.ts`; the account and domain objects are documented
at `stalw.art/docs/ref/object/account` and `.../domain`.

## Data and its limits

The registry is one JSON file, `$INSTITUTION_DATA_DIR/registry.json`, written
atomically with mode 0600. That is honest for one institution on one process and
wrong for a university with concurrent registrars:

- **Single writer.** Writes are synchronous, so two processes pointed at the same
  file will not serialize. Run exactly one institution container.
- **No query surface.** Reports are computed in memory. A few thousand students
  is fine; a hundred thousand is not.
- **No audit log.** The file records decisions (`decidedAt`, `decisionNote`,
  `temporaryPasswordIssuedAt`) but not who made them. Registrar accounts and an
  append-only audit trail are the first production hardening item.

The migration path is a relational store behind the same `Registry` methods
(`createApplication`, `decide`, `register`, `changePassword`, `resetAccess`,
`summary`). No route needs to change; see "Recommendations" for the order.

```json
{
  "version": 1,
  "applications": [{ "id": "app_…", "status": "admitted", "studentId": "lrn_…" }],
  "students": [{
    "id": "lrn_…",
    "number": "ATH-2027-0001",
    "schoolEmail": "nadia.rahman@atheniq.institute",
    "passwordHash": "scrypt$16384$8$1$…",
    "mustChangePassword": false,
    "mailbox": { "address": "nadia.rahman@atheniq.institute", "status": "reserved", "provider": "local" }
  }],
  "enrollments": [{ "studentId": "lrn_…", "courseCode": "AI201", "status": "registered" }],
  "counters": { "student": 1 }
}
```

## Deployment and the edge

The Compose service is `institution` (port 8080, volume `institution-data`),
published on i2 as host port `8098`. The edge must:

- terminate TLS for every name,
- **preserve `Host`** (the service routes on it),
- forward the public names to the same upstream, and
- forward `registrar.atheniq.institute` to the same upstream as the public names.

What runs today is NPM (`cerulean-npm` on `192.168.1.71`, ports 80/81/443): proxy
host 206 answers `atheniq.institute` and `www.atheniq.institute`, proxy host 412
answers `atheniq.innotel.site` and `registrar.innotel.site`, and proxy host 331
answers `registrar.atheniq.institute`; all three forward to `192.168.1.52:8098`
with `proxy_set_header Host $host`. Host 206 uses the custom certificate
`npm-98`, host 331 uses certificate `155`, and both force SSL. i3's `192.168.1.53:8081` is **not** this
service — an unrelated container holds that port — so nothing should forward
there for these names.

If the estate moves to Caddy, the same rules look like this:

```caddyfile
www.atheniq.institute {
  redir https://atheniq.institute{uri} permanent
}

atheniq.institute {
  reverse_proxy institution:8080
}

registrar.atheniq.institute {
  reverse_proxy institution:8080
}

classroom.atheniq.institute {
  reverse_proxy 192.168.1.59:8787
}
```

`classroom` must be same-site with `registrar` for the embedded classroom (see
above); the bridge stays internal and needs no hostname. The Next.js console
(`upstream/atheniq-console`) is the records and awards service and takes no
registrar host; if its own UI needs one, give it a separate name such as
`console.atheniq.institute`.

OpenMAIC also refuses framing it was not built to allow: without
`ALLOWED_FRAME_ANCESTORS=https://registrar.atheniq.institute` its build-time CSP
says `frame-ancestors 'self'` and sends `X-Frame-Options: SAMEORIGIN`. The bridge
gateway corrects both in flight (`BRIDGE_FRAME_ANCESTOR`), so the embed works
without rebuilding OpenMAIC; a direct host that bypasses the bridge would still
need the build argument.

The ordered version of this cutover — the DNS records, the two vhosts, the ports
the edge forwards to, and how each step is proven — is `docs/cutover.md`.

If another proxy sits in front, it must pass `Host` through, not rewrite it to
the container name. Only set `TRUST_PROXY=true` when `X-Forwarded-Host` and
`X-Forwarded-For` are set by a proxy you control; otherwise a client can choose
its own surface.

The same flag governs the sign-in limiter. When it is true, the client address
is the rightmost valid entry in `X-Forwarded-For` — the address the trusted
proxy appended — so a client cannot escape its bucket by prefixing a fake
entry. When it is false, forwarded headers are ignored and the socket peer is
used. Compose defaults `TRUST_PROXY` to true because the service is published
through an edge; set it false when port 8080 is exposed directly.

### First run: `/setup`

A fresh install has no registrar credential and no session secret, so the
normal router cannot start. When `SESSION_SECRET`, `REGISTRAR_EMAIL` and both
registrar password variables are empty and there is no
`$INSTITUTION_DATA_DIR/setup.json`, the service serves only `/health` and
`/setup`, and prints a one-time link:

```
atheniq-institution: setup required — no configuration found
  open       https://registrar.atheniq.institute/setup?token=…
  token      printed once per start; restarting the service rotates it
```

Open that link on the host the service answers on. Without the token `/setup`
is `403`; once setup completes it is `404` for good. The form hashes the
registrar password with scrypt, generates a 64-hex-character session secret,
tests Stalwart (`STALWART_URL`, `STALWART_TOKEN`, `MAIL_DOMAIN`) when that
provider is chosen and writes nothing if the test fails, and stores the result
in `setup.json` through a temporary file and a rename with mode `0600`. It does
not seed demonstration records unless asked.

Restart the service to apply the file. A non-empty environment variable wins
over it, which is why Compose passes the bootstrap-owned variables empty; the
Coolify deploy script fills them directly and skips the wizard. A partial
environment — say `REGISTRAR_EMAIL` set but no password — is a configuration
error, not a fresh install. `setup.json` holds the session secret and the
Stalwart key: treat it like `.env` in backups and access policy.

Production checklist for the container:

```dotenv
INSTITUTION_ORIGIN=https://atheniq.institute
REGISTRAR_ORIGIN=https://registrar.atheniq.institute
SESSION_SECRET=<32+ random chars>
REGISTRAR_PASSWORD_HASH=<scrypt$…>     # preferred over REGISTRAR_PASSWORD
COOKIE_SECURE=true
INSTITUTION_SEED_DEMO=false
MAIL_DOMAIN=atheniq.institute
```

The normal router refuses to serve in production with an unset or short
`SESSION_SECRET`, no registrar credential, `COOKIE_SECURE=false`, or a failing
Stalwart preflight (unreachable `STALWART_URL`, rejected `STALWART_TOKEN`, or a
`MAIL_DOMAIN` that Stalwart does not serve). A service that starts misconfigured
is worse than one that explains why it will not start. The one exception is the
setup server above: with nothing configured at all, it serves only `/health`
and `/setup` until the file exists.

**Backups.** `institution-data` is the whole institution record. Back it up on a
schedule, restore it into a scratch container monthly, and keep the copy off the
host. A JSON registry with no restore rehearsal is not a backup.

**Demonstration records.** `INSTITUTION_SEED_DEMO` writes records carrying
`"provenance": "demo"`. The purge removes those, plus unmarked records from
releases before that field, which it recognizes by their fixed seed ids
(`app_demo0001`, `lrn_demo0001`). It never matches a name or an email: a real
applicant may share the demo student's name.

The service holds the registry in memory and writes the whole file back on the
next change, so **stop it first** — a purge against a running service is undone
by the next admission or registration. The registry lives in the
`institution-data` volume at `/data`, which a host script cannot see, so run the
command inside the image, which already has that volume mounted:

```bash
docker compose stop institution
npm run purge:demo:compose -- --data-dir /data --dry-run
npm run purge:demo:compose -- --data-dir /data
docker compose start institution
```

A deployment that keeps the registry on a host path (`npm run site` with
`INSTITUTION_DATA_DIR=data/institution`) runs the same file in place:

```bash
npm run purge:demo -- --data-dir data/institution --dry-run
npm run purge:demo -- --data-dir data/institution
```

The dry run reports counts and writes nothing. A real run copies `registry.json`
to a timestamped `registry.json.bak-…` beside it, then rewrites the registry
atomically. Demo enrollments are removed by their own marker and by their
reference to a demo student; student counters are left unchanged so existing
numbers are never reused. A second run finds nothing and creates no further
backup.

## Security posture

| Control | Implementation |
| --- | --- |
| Passwords | scrypt (N=16384, r=8, p=1), 16-byte salt per password, constant-time compare |
| Sessions | HMAC-SHA256 signed cookie, HttpOnly, SameSite=Lax, Secure in production, 8-hour expiry; a per-student session version is bumped on password change and registrar reset, so earlier cookies stop working |
| Surface separation | different cookie names and signed roles; a student token is refused as staff |
| CSRF | `Origin` must match `Host` on every POST; `Sec-Fetch-Site: cross-site` is refused by the browser/edge policy |
| Output | every visitor-supplied value is escaped at interpolation |
| CSP | `default-src 'self'`, no inline scripts or styles, `frame-ancestors 'none'` |
| Sign-in abuse | per-process attempt limiter (8 per 10 minutes per IP + account) |
| Personal data | portal and registrar send `noindex, nofollow`; only the public site is indexable |
| Seed data | only with `INSTITUTION_SEED_DEMO=true`; a visible ribbon says the records are demonstrations |

Not yet present, and required before real student data: registrar accounts with
roles (admissions / registrar / exams), an audit log of every decision and reset,
MFA for staff, and a documented retention schedule.

## What is deliberately not built

- **Payments.** The application is free; fees are invoiced by the registrar. No
  card data touches this service. The catalog lookup for a payments provider
  returned nothing suitable, so no provider was integrated.
- **SSO.** Students sign in with an Institute password. The right end state is
  OIDC against the same identity provider as mail and the console, with
  `atheniq.institute` as the issuer.
- **LMS enrollment sync.** A registration holds a seat in the registry. Pushing
  it to Open edX's enrollment API is the next integration; until then the
  registrar reconciles before teaching begins.
- **Document upload and interview scheduling.** Admissions is a form, a
  conversation and a decision. Files and calendars are provider-shaped problems.
- **A CMS for programs.** Programs, terms and faculty still live in
  `content.ts` and change by pull request. Courses do not: they are catalog
  records the console edits, described above.
- **Accreditation.** The public site says plainly that the Institute is new and
  does not yet hold accreditation. Do not replace that sentence with a logo.

## Recommendations, in order

### First, before recruiting students

1. **Registrar roles and an audit log.** Replace the single bootstrap account
   with named staff accounts, roles, and an append-only event log. Every
   admission, reset and status change is attributable.
2. **Mail provider and deliverability.** Pick one, wire create/suspend, publish
   SPF/DKIM/DMARC, and test admissions mail against Gmail and Outlook.
3. **Privacy notice, terms and accessibility statement.** The application form
   collects personal data; the notice must say what is kept, why, where, for how
   long, and how to ask for it back or have it removed. Target WCAG 2.2 AA and
   say which standard you are testing against.
4. **Backups and restore rehearsal.** Automate, encrypt, and actually restore.
5. **Rate limiting and a WAF at the edge.** The in-process limiter is a floor,
   not a substitute for edge protection on sign-in and application endpoints.

### Then, to run a cohort

6. **SSO for students and staff.** OIDC, then use it for mail and the console.
   Force MFA for staff.
7. **LMS enrollment sync.** On registration, call the LMS enrollment API and
   store the result per enrollment (`synced | failed | not_connected`). Make the
   registrar's reconcile view show only failures.
8. **Payments.** Evaluate an education-aware provider (Flywire, Stripe
   Invoicing, Adyen) for tuition, installments, refunds and scholarship
   reconciliation. Keep card data entirely with the provider; the registry stores
   only an invoice reference and status.
9. **Admissions at scale.** Interview scheduling, document upload with virus
   scanning and retention, decision templates, and a waitlist that is visible to
   applicants rather than an email inbox.
10. **A real SIS boundary.** Move the registry to Postgres, add an audit table,
    and expose a read API for the console. Keep the `Registry` interface so the
    routes do not move.

### Then, to be a university rather than a school

11. **Student identity and exams.** A verifiable student credential (photo ID or
    a signed digital card), proctoring policy, and an academic integrity process
    that names who decides.
12. **Calendar and mail integration.** Term dates as ICS, course schedules in the
    student's calendar, and transactional mail for registration and results.
13. **Library, careers and alumni.** These are services with their own vendors.
    Add them as links and entitlements, not as bespoke code in this repository.
14. **Accessibility and content operations.** A CMS for program pages, an
    editorial owner for every public claim, and a quarterly link and content
    audit. The public site is a regulated surface once it recruits.
15. **Analytics with consent.** Funnel from application to enrollment, completion
    by program, and award verification counts. No third-party tag without a
    consent decision.

## The app reads the site

The iOS app is a client of this service, not a second edition of it. Its
learning surfaces — catalog, lessons, progress, certificates — come from the
console's `/api/mobile/v1`. The institution itself — the intake that is open,
the four programs with their fees, the commitments and the statistics — comes
from

    GET /api/v1/institute

on the public host: `{ ok: true, data: { … } }`, `cache-control: public,
max-age=300`, no cookie and no session. Every field is built from `content.ts`
in this process, so a term that has closed on the site cannot read as open in
the app, and the phone cannot claim a deadline the pages do not. The shape is
the rendered set and nothing wider: faculty, the calendar rows and the long
program prose stay on the pages that can show them, so adding a field to this
record means teaching the app to draw it.

The app asks `https://atheniq.institute` unless `EXPO_PUBLIC_SITE_URL` names
another host. The route is registered on the public surface only: on the
registrar host it answers with the same sign-in redirect as everything else.

The app does not open on this tab. It opens on Courses, which the console
serves, and the Institute tab is a read of a route that may not be deployed
yet — if the record does not load, the tab says so and offers the way back to
the catalog rather than leaving an empty first screen.

## Content is not configuration — except courses

Programs, terms, faculty and the admissions calendar live in
`apps/institution/src/content.ts`, and a change to them is a reviewed pull
request. Courses moved: their record is `catalog.json`, written by the institution
console, because a registrar adding a section or correcting credits is an operational
act, not a code change. `content.ts` keeps the seed curriculum and the program
plans. If programs outgrow the file for the same reasons, move them behind the
same pattern — an atomic store with one writer and a validation layer — rather
than editing a TypeScript file between terms.
