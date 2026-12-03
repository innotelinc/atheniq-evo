# Deploying the institution on Coolify

This resource deploys the institution service: the public site and student portal
at `atheniq.institute` (since 29 Nov 2026), also reachable at
`atheniq.innotel.site` through NPM proxy host 412, and the institution's
registrar panel at `registrar.atheniq.institute` (proxy host 331, cut over on
30 Nov 2026; §3) —
applications, admission, account issuance and the student roster — from one
container and one registry volume.

`registrar.innotel.site` is **not** the AthenIQ console. Course authoring lives
on the registrar host, at `registrar.atheniq.institute/courses`: `server.ts`
registers every `/courses` route on the `registrar` surface only, so the same
path on the public host answers `404`. The console on port 3100
(`upstream/atheniq-console`) is the records and awards service — degree plans and
Signara credentials — and its `/courses` path sends an unauthenticated visitor
to Authentik rather than serving the catalog. The console is not in this Compose
file and is not published by this resource. That is why `CONSOLE_BASE_URL` stays
empty: the portal hides its console link rather than sending students to a
console this resource does not manage. To publish the console from Coolify
later, deploy it as a second resource on its own hostname; it answers at
`console.atheniq.institute` today from its own stack.

## Before deploying

- The repository must be pushed to the Git remote Coolify can read.
- DNS for `atheniq.institute` and `registrar.atheniq.institute` must point at
  the NPM edge (A/AAAA, or CNAME to its hostname), which forwards to the
  Coolify server on port `8098`. Those two are the hosts this resource is
  configured for; `atheniq.innotel.site` and `registrar.innotel.site` are
  forwards already in place on proxy host 412, kept as aliases rather than
  hosts to add.
- The Stalwart domain must already exist, the API key must grant `Inherit`
  permissions (Stalwart refuses account writes from a narrowed key), and
  `https://mail.innotel.us/jmap/` must answer. The service checks URL, key and
  domain at startup, so a wrong value fails the deploy before it serves a page.

## 0. Put the API token in a file

The deploy is driven from this repository, so the token lives in a gitignored
file rather than in a shell history or a chat message:

```bash
cp deploy/coolify/.env.coolify.example .env.coolify
```

In Coolify: **Keys & Tokens → API tokens → Create New Token**, name it
`atheniq-deploy`, and give it two permissions: `write` (the default `read`
cannot deploy) and `read:sensitive`. Copy the value once — the UI never shows it
again. Put it in `COOLIFY_TOKEN` and the instance URL in `COOLIFY_BASE_URL`
(`https://…` or `http://host:8000`, without `/api/v1`). Leave
`COOLIFY_SERVER_UUID` empty on a single-server instance.

**What `read:sensitive` adds over a write-only token.** Coolify's
`EnvironmentVariable` model hides `value` and `real_value` unconditionally, and
`ApplicationsController::removeSensitiveData()` (4.7.10) re-exposes them per
request only when `canReadResourceSecretsFromApi()` passes — `read:sensitive` or
`root`. Without it, `GET /applications/{uuid}/envs` returns the keys and none of
the values, so no comparison is possible; with it the same call returns the
value of every variable, the two secrets in this file included. The same gate
covers the resource's `dockerfile`, `docker_compose` and `docker_compose_raw`,
the `manual_webhook_secret_*` values and `http_basic_auth_password`, and it is
the ability `GET /applications/{uuid}/logs` requires — so build and runtime logs
become readable too. `write:sensitive` is a different, fourth permission for
writing those fields, and only a team admin can grant it; this procedure does
not need it, because setting an env var is a `write`.

```bash
git check-ignore -v .env.coolify   # must match .gitignore's `.env.*`
```

That check is worth running before pasting the token: `.env.coolify` is ignored,
while `deploy/coolify/.env.coolify.example` is committed. Nothing in this
repository prints either value.

## 0b. Or let the script do steps 1–4

`scripts/coolify-deploy.mjs` drives the API with the token from §0. It never
prints a secret value: dry runs show `"<64 chars>"` where a secret would be.

```bash
node scripts/coolify-deploy.mjs --init              # write .env.coolify with generated secrets
node scripts/coolify-deploy.mjs --dry-run           # read the panel, print what would change, send none
node scripts/coolify-deploy.mjs --allow-local-mail  # reserve-only mail: no mailboxes are created
node scripts/coolify-deploy.mjs                     # project, resource, env, domains, deploy, verify
```

`MAIL_PROVIDER` has no default: it is `stalwart` for real mailboxes (with
`STALWART_URL` and `STALWART_TOKEN`), or `local`, which reserves addresses
without creating mailboxes and is refused unless `--allow-local-mail` is passed.
A blank or unknown value stops the run before anything is sent, because the
image itself refuses to start on either — a deploy that got that far would only
crash-loop. A file left at `local` by an old `--init` therefore cannot turn
mailboxes off without saying so.

What it does, in order: health-check the panel; resolve the server record named
by `COOLIFY_SERVER`; create the `atheniq` project if absent and keep its
description on the current hosts; create the Docker Compose resource from
`/docker-compose.coolify.yml` on `main` (or reuse it); set
`SESSION_SECRET`, the registrar credentials, the real URL pair, `TRUST_PROXY` and
`COOKIE_SECURE`; put both hostnames on the `institution` service through
`docker_compose_domains` and set the resource's description to what it serves
now; then `POST /deploy`, wait for the deployment record, and check the image
that came back. Re-running it is safe — an existing project and
resource are reused, and an env var is left alone when the value Coolify returns
matches the file. That comparison needs the `read:sensitive` permission from §0:
a write-only token gets the key back without its value, so every variable is
re-sent and the script prints `sent (panel value not readable by this token;
change unknown)` rather than claiming an update.

A run does not stop at the queue. It reads `https://<INSTITUTION_ORIGIN>/health`
before and after the deploy, then exits 1 unless the stamp is newer than the one
that was serving, names exactly the commits in `upstream.lock.json`, and the
`mail` it reports is the `MAIL_PROVIDER` this run set. A build
that reused the previous image leaves `builtAt` where it was — the case "Did the
deploy actually build?" below describes — so the script reports it as a failure
rather than a finished deploy. `--dry-run` reads the panel for the same reason:
it prints `would set` or `already current` for every variable, the description
and the build-argument setting, so the plan can be checked against the panel's
real state. Without a `COOLIFY_TOKEN` it says the state is unknown and prints the
plan alone.

`COOLIFY_SERVER` defaults to **`i2-local`**: `i3-local` is the intended
destination, but i3's Docker 29 session dies at `exporting layers`
(`deploy/signara/README.md`), so the build runs on i2 (42 GB free, Docker
29.10.0). Ingress is the NPM edge, not Coolify's proxy: the container publishes
host port `8098`, and NPM proxy hosts **412** (the two `innotel.site` names),
**206** (`atheniq.institute`, `www.atheniq.institute`) and **331**
(`registrar.atheniq.institute`) all forward to it.

## 1. Create the resource

1. In Coolify, open the project **atheniq** (create it if it does not exist).
2. **New Resource → Docker Compose**.
3. Choose the `atheniq-evo` repository and branch `main`.
4. Set the Compose file to `/docker-compose.coolify.yml`.
5. Save, then review the rendered Compose content.

The build context is the repository root, and the Dockerfile is
`apps/institution/Dockerfile`; there is no separate image registry
step. Coolify builds the image from the repository on each deploy.

**The build verifies the pins before it produces a deployable image.** Its first
stage runs `scripts/bootstrap.sh` — fetching all four upstreams at the commits in
`upstream.lock.json` and applying the integration patches — and then `npm test`,
which is the bridge and institution suite plus the edge-probe test. Coolify never
runs that suite itself, so the stage is what stands between a stale pin and
production: a pin the remote no longer has, a patch that no longer applies at the
pin, or a failing test exits non-zero and the deploy fails with no new image.

What that looks like in the build log — success:

```
  openedx-platform: pin 9c3de308c734 is still on the remote
  openedx-platform: already at 9c3de308c734
  ...
  OpenMAIC: applied 0001-atheniq-classroom-integration.patch
# tests 154
# suites 17
build-stamp: 154/154 tests passed, 4 pins, sources sha256:…
```

On a cold cache the same four lines read `cloning <commit>` instead, and the
build takes the extra minute. Both are the same gate, and neither trusts the
cache: `verify` fetches any tree that is not at its pin, and asks the remote for
the commit itself even when the tree *is* at it — see below.

and the failure to stop on:

```
  OpenMAIC: 0001-atheniq-classroom-integration.patch does NOT apply — the upstream commit moved
ERROR: failed to build: failed to solve: process "/bin/bash -o pipefail -c bash scripts/bootstrap.sh" did not complete successfully: exit code: 1
```

### The fetch is cached; the check is not

The four clones are their own stage (`upstreams`) whose only inputs are
`upstream.lock.json` and `scripts/bootstrap.sh`. Nothing under `apps/`,
`patches/` or `packages/` is an input to it, so a change to the site, a patch or
the suite reuses the clones instead of fetching Open edX again. `verify` then
runs `bootstrap.sh` as before — a pin probe per clone, `already at <commit>`,
patch, suite — so the gate is the same one, minus its slowest network step. Local
`docker compose build institution` and CI's image job both get this from the
builder cache; CI exports the intermediate stages (`type=gha,mode=max`) so the
clones survive between runners.

**What broke it on i2, and the setting that fixes it.** Until 1 Dec 2026 every
deploy of this resource cloned all four upstreams, including builds whose only
changed files were `apps/institution/Dockerfile` and `scripts/build-stamp.mjs` —
neither is an input to the clone stage. The cause was the application's **Build
arguments** setting, left on its default *Inject build args automatically*:
before a compose build, Coolify 4.7.10 rewrites the Dockerfile
(`modify_dockerfiles_for_compose()`) and inserts `ARG <NAME>` after every `FROM`
for each build-time variable, then passes `--build-arg <NAME>` for each. A
declared `ARG` is part of BuildKit's cache key even when no instruction reads it,
so a value that moves between deploys re-runs every stage after it — the clone
stage included. Measured on one machine: an `ARG` whose value changed re-ran a
following `RUN` that never mentions it, while the same `--build-arg` with no
declaration to receive it was ignored and the layer stayed cached, even after the
declaration was removed from an already-built image.

This resource now has **Build arguments → Managed manually in Dockerfile**
(`inject_build_args_to_dockerfile: false`), and `scripts/coolify-deploy.mjs` puts
it back if it is ever turned on. The Dockerfile declares no `ARG`, so the
`--build-arg` flags the panel still passes are inert, and nothing is lost: this
image reads every setting at run time.

**Nothing else in this project builds here.** The project has one application
(`atheniq`) and no services, checked on 1 Dec 2026 through `GET
/api/v1/applications` and `GET /api/v1/services`: every other application on the
instance belongs to another project, and the console and Signara are not Coolify
resources at all — they run from their own Compose stacks on their own hosts, so
this setting never reaches them. Worth remembering if the console is ever added:
`upstream/atheniq-console/Dockerfile` declares `ARG INSTITUTION_CONSOLE_URL` and
Next inlines it at build time, so that resource would need the value as a real
build argument — the one case where the injection setting would be doing work.

Measured after the change: a deploy whose only change was
`apps/institution/Dockerfile` produced a stamp at `07:50:11` from clones fetched
at `07:28:18` — the clone stage was reused and only `verify` ran — and took 40 s
from the record's `created_at` to `deploy_started_at`, against 96–100 s for every
build before it. Both numbers come from the deployment records and the stamp, not
from a build log: the token used for that run was write-only, and logs need
`read:sensitive` (§0).

**A cached tree at its pin is not taken as proof the pin exists.** Before a
reused clone is used, `bootstrap.sh` asks the remote whether it still has that
commit — a `--negotiate-only` exchange that offers the commit as a negotiation
tip and reads back the ones the server acknowledges. A pin that was
force-pushed away, pruned, or belongs to a repository that was rewritten is
never acknowledged, and the build fails there:

```
  OpenMAIC: cannot confirm pin 79f4115f8480 — the lock names a commit the remote no longer offers, or the remote is unreachable
ERROR: failed to build: failed to solve: process "/bin/bash -o pipefail -c BOOTSTRAP_REPORT=… bash scripts/bootstrap.sh" did not complete successfully: exit code: 1
```

The cost is one round trip per upstream, no object transfer (measured: 0.5 s,
against ~10 s for `git fetch --depth 1 <sha>`, which a shallow clone answers by
re-sending the tree, and ~55 s to re-clone). A remote that cannot be reached
fails the same way, so a network outage fails the build rather than passing it
silently. `bash scripts/bootstrap.sh --offline` skips the probe for a checkout
with no network, and is the only way to skip it.

Measured on one workstation, same Docker and same tree, with a change to
`apps/institution/src`:

| Build | Wall clock | Clone lines | Suite |
| --- | --- | --- | --- |
| clones cached, pin probe included | **20 s** | 0 | 154/154 |
| nothing cached (cold, congested link) | 147 s | 4 | 154/154 |
| forced re-fetch (`--no-cache-filter=upstreams`), before the pin probe | 122 s | 4 | 154/154 |

The gate still bites through the cache: corrupting the classroom patch made the
build exit 1 in 3 s with `does NOT apply — the upstream commit moved`.

Nothing from the verify stage ships except its record: the runtime stage copies
`apps/institution`, plus `/app/build/upstream.lock.json` — the pins the suite
actually ran against — and `/app/build/build-info.json`, the stamp described
below.

### Did the deploy actually build?

A deployment record is not proof of a build. Coolify reports a short, "finished"
deployment even when the image it deploys is the one already on the server, and
the API does not return the build log to a token without `read:sensitive`. The
image answers the question itself: `scripts/build-stamp.mjs` runs in the verify
stage, after the suite passes, and writes the pins it checked, the suite counts
and a digest of the sources; `/health` serves it.

```bash
curl -fsS https://atheniq.institute/health | node -e \
  "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.stringify(JSON.parse(s).build,null,2)))"
```

- **A stamp appears.** The image was built by this Dockerfile and the gate ran in
  it. `builtAt` is when the suite finished, `pins` are the commits it cloned, and
  `sources` is the digest of exactly the files the suite compiled.
- **`build` is absent.** The container was built without the gate — an older
  image, or a build that skipped the stage. Do not read a green deployment as a
  passed gate.
- **The stamp did not change across a deploy.** Nothing was rebuilt; the deploy
  put the previous image back up.
- **`mail` disagrees.** The same response serves `mail`: the provider this
  container is using. The panel's own `MAIL_PROVIDER` is unreadable to a token
  without `read:sensitive`, so a panel value still at `local` survives the env
  comparison and only shows up here. The run fails when `mail` is missing or is
  not the `MAIL_PROVIDER` in `.env.coolify`, and prints the provider it found.

The stamp also says what happened to the four upstreams, which is how a build can
be checked for cache reuse without a log:

```json
"clones": {
  "stageAt": "2026-12-01T07:09:14.000Z",
  "stageCloned": ["openedx-platform", "OpenMAIC", "signara", "atheniq-console"],
  "reused": ["openedx-platform", "OpenMAIC", "signara", "atheniq-console"],
  "moved": [],
  "probed": ["openedx-platform", "OpenMAIC", "signara", "atheniq-console"]
}
```

Two different claims, because two stages do the work:

- `stageAt` / `stageCloned` come from the `upstreams` stage's own report, and
  `stageAt` is **when that stage last ran** — the mtime of a file in its layer.
  A build cannot see its own cache hit, so the age of the cached thing is the
  signal: `stageAt` within a minute of `builtAt` means the clones were fetched
  by this build; `stageAt` minutes or hours older means the layer was reused.
- `reused` / `moved` / `probed` are what **verify** did with what it was handed.
  `reused` with an empty `moved` means verify did not refetch — it probed each
  pin and ran the suite against the tree it was given.

`scripts/build-stamp.mjs` refuses to write a stamp when the test log has no
summary or reports a failure, so a stamp cannot be fabricated by a green build
of a red suite.

**A production image without a stamp does not start.** `src/main.ts` exits 78
with `this image carries no verify stamp, so its pins and suite were never run`
when `NODE_ENV=production` and `/app/build/build-info.json` is absent or is not a
verify stamp. So the gate cannot be bypassed by deploying some other image: it
would either fail to start (Coolify shows the container restarting) or serve a
stamp naming the pins and counts it was built with. Local `node src/main.ts` runs
are unaffected, because they are not production.

## 2. Set the environment

Set these in the resource's **Environment Variables** before the first deploy.
Mark the secrets as secrets in Coolify.

| Variable | Value | Notes |
| --- | --- | --- |
| `SESSION_SECRET` | 32+ random characters | Signs portal and registrar cookies. Required. |
| `REGISTRAR_EMAIL` | `registrar@atheniq.institute` | Bootstrap registrar sign-in. |
| `REGISTRAR_PASSWORD_HASH` | `scrypt$…` | Preferred. Generate it with the command below. |
| `REGISTRAR_PASSWORD` | a 12+ character password | Alternative to the hash; remove after first boot. |
| `MAIL_PROVIDER` | `stalwart` | No default. `local` reserves addresses without creating mailboxes; the deploy script refuses it unless `--allow-local-mail`. |
| `MAIL_DOMAIN` | `atheniq.institute` | Must exist in Stalwart; checked at startup. Use `innotel.us` if that is the mail domain. |
| `STALWART_URL` | `https://mail.innotel.us` | Stalwart JMAP base URL; checked at startup. |
| `STALWART_TOKEN` | `API_…` | Secret. Required with `MAIL_PROVIDER=stalwart`; checked at startup. |
| `STALWART_QUOTA_BYTES` | `0` or a byte count | `0` means no per-mailbox quota. |
| `CONSOLE_BASE_URL` | leave empty | The console is not published by this resource. |
| `CREDENTIAL_VERIFY_URL` | leave empty | Fallback for a verification id the institution's own register does not hold. `/verify` answers from `$INSTITUTION_DATA_DIR/credentials.json`; an id that misses is redirected here when set, and reported as not found when empty. Anything set here must answer without a session. |
| `INSTITUTION_ORIGIN` | `https://atheniq.institute` | The public host, and what the site prints in its own links. Set by the deploy script. |
| `REGISTRAR_ORIGIN` | `https://registrar.atheniq.institute` | Must be a different hostname from `INSTITUTION_ORIGIN`. Set by the deploy script. |

Generate the registrar hash locally, in the repository root:

```bash
node --input-type=module -e \
  "import { hashPassword } from './apps/institution/src/auth.ts'; console.log(hashPassword(process.argv[1]))" \
  'choose-a-long-password'
```

The service refuses to start in production if `SESSION_SECRET` is missing or
short, if both registrar credentials are empty, if `COOKIE_SECURE=false`, or if
the Stalwart preflight fails. That is deliberate: a half-configured deployment
should fail at startup, not after an admission.

## 3. Point the NPM edge at the published port

Coolify's Traefik proxy is **not** in the request path. The `institution`
service publishes host port `8098` (see `docker-compose.coolify.yml`), and the
NPM edge (`192.168.1.71`, the "cerulean" instance) owns every hostname:

```
proxy host 206
  atheniq.institute       -> http://192.168.1.52:8098
  www.atheniq.institute   -> http://192.168.1.52:8098
  certificate npm-98 (custom, covers both), SSL forced

proxy host 412
  atheniq.innotel.site    -> http://192.168.1.52:8098
  registrar.innotel.site  -> http://192.168.1.52:8098
  certificate 186 (*.innotel.site), SSL forced

proxy host 331
  registrar.atheniq.institute -> http://192.168.1.52:8098
  certificate 155, SSL forced, no Authentik
```

Until 29 Nov 2026 proxy host 206 forwarded `atheniq.institute` to
`192.168.1.59:8085`, a static marketing page from another repository, whose
every service path answered `404` while its homepage answered `200`. The switch
to this container was made through the NPM API. The pre-change proxy-host record
is on the proxy host at `/root/atheniq-206-20261129T022950.json`; restoring the
marketing page is that record PUT back with `forward_host` `192.168.1.59` and
`forward_port` `8085` (`id`, `created_on`, `modified_on` and `owner_user_id` are
read-only and have to be dropped from the payload).

Proxy host 331 is its own switch. Until 30 Nov 2026 it forwarded
`registrar.atheniq.institute` to the console at `192.168.1.59:8091`, which
answered with an Authentik redirect (`client_id=classroom`). It now forwards to
this container; the pre-change record is
`/root/atheniq-331-20261130T001438.json` on `192.168.1.71`, PUT back the same
way to restore the old panel.

The deploy script owns the Coolify **Domains** list and always writes three
entries: `INSTITUTION_ORIGIN`, `REGISTRAR_ORIGIN` and the public host's old
`https://atheniq.innotel.site`, which NPM proxy host 412 still forwards and which
would otherwise be dropped on every run. `registrar.innotel.site` is no longer
in that list; it keeps answering because proxy host 412 forwards it and the app
treats any `registrar.` hostname as the panel.

Nothing listens on the Domains entries anyway: the `coolify-proxy` container on
i2 is stopped and its restart policy is `no`, so the list is documentation — the
record of what the edge is supposed to forward. Enabling that proxy would make
the entries real, so they have to stay complete.

**The registrar host was cut over on 30 Nov 2026.** Proxy host 331 sends
`registrar.atheniq.institute` to this container, and `REGISTRAR_ORIGIN` is
`https://registrar.atheniq.institute`. `registrar.innotel.site` still answers
through proxy host 412. The Authentik gate the old forward produced came from
the console itself at `192.168.1.59:8091`, not from a forward-auth directive in
NPM, so moving the upstream removed it and the institution's own sign-in is the
only one in the path.

The service reads `X-Forwarded-Host` because `TRUST_PROXY=true`; NPM sets it, so
the hostname still chooses the surface. A `registrar.` hostname is the panel —
both `registrar.innotel.site` (through proxy host 412) and
`registrar.atheniq.institute` (through proxy host 331) answer with the
registrar sign-in and, signed in, the registrar panel. Neither ever serves the
public site, and the public names never serve the panel.

Do not point any domain at port 3100 from this resource; there is no service
listening there.

## 4. Deploy and verify

1. Deploy. The Dockerfile healthcheck calls `/health` every 15 seconds.
2. Check the deployment logs for the preflight, then the listener:

   ```
   atheniq-institution: mail preflight ok (atheniq.institute at https://mail.innotel.us)
   atheniq-institution: listening on 0.0.0.0:8080
   ```

   No preflight line with `MAIL_PROVIDER=local` is expected; that is the
   reserve-only mode.
3. Verify externally:

```bash
curl -fsS https://atheniq.institute/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://atheniq.institute/
curl -fsS -o /dev/null -w '%{http_code}\n' https://atheniq.institute/admissions
curl -sS -o /dev/null -w 'record %{http_code} %{content_type}\n' https://atheniq.institute/api/v1/institute
curl -sSI https://atheniq.institute/api/v1/institute | grep -i 'cache-control'
curl -fsS https://atheniq.innotel.site/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://atheniq.innotel.site/
curl -fsS -o /dev/null -w '%{http_code}\n' https://registrar.innotel.site/
curl -s -o /dev/null -w 'registrar /signin  %{http_code}\n' https://registrar.atheniq.institute/signin   # 200, the institution's own form
curl -fsS -o /dev/null -w 'verify form     %{http_code}\n' https://atheniq.institute/verify          # 200, the form
curl -s -o /dev/null -w 'verify unknown  %{http_code}\n' https://registrar.atheniq.institute/verify/00000000deadbeef00000000  # 404, no credential found
curl -fsS https://atheniq.institute/health | grep -o '"gate":"verify"'                                  # the gate ran in this image
```

Sign in at `https://registrar.atheniq.institute/signin` (or
`https://registrar.innotel.site/signin`) with `REGISTRAR_EMAIL` and the password
or hash you set.

4. Submit one test application, admit it, and confirm the confirmation says the
mailbox is active. If it says the mailbox is still reserved, read the container
logs for `mailbox provisioning failed`, fix the Stalwart token or domain, then
open the record from the roster's reserved-address list and use **Retry
mailbox**. The roster and the dashboard list every reserved address.

## When the mail preflight fails

The process exits with status 78 and prints one line naming the setting, so the
failure is in the deployment log rather than in a student's admission:

```
atheniq-institution: mail preflight failed: <reason>
```

| Reason | What it means | Fix |
| --- | --- | --- |
| `Stalwart is unreachable at https://…` | DNS, TLS or the host is down | Correct `STALWART_URL`, or bring Stalwart up |
| `Stalwart refused the API key (401)` | The bearer token is wrong or expired | Put a new key with `Inherit` permissions in `STALWART_TOKEN` |
| `Stalwart refused the API key (403)` | The key exists but may not query domains | Grant `sysDomainQuery` to the key's account |
| `Stalwart has no domain atheniq.institute` | `MAIL_DOMAIN` is not a domain in Stalwart | Create the domain in Stalwart, or set `MAIL_DOMAIN` to one that exists |

With `restart: unless-stopped` Coolify restarts the container until the check
passes, so the log shows the same reason each time. A passing preflight does not
prove delivery; the admitted mailbox in step 4 is the real test.

## Stalwart checklist

- Domain `MAIL_DOMAIN` exists under **Management → Domains**.
- The API key's account holds the three `sys*` permissions above.
- MX, SPF, DKIM and DMARC are published for the mail domain.
- `https://mail.innotel.us/jmap/` answers; the key is sent as
  `Authorization: Bearer …`.
- A test sign-in to the mailbox works with the student's temporary password.

## How this resource is actually deployed

Deployed 25 Nov 2026 from `scripts/coolify-deploy.mjs` against the panel at
`http://192.168.1.85:8000`:

- **Server** `i2-local` (`192.168.1.52`); resource `xw65pbpnsz7vlw2uhf0hbnpv`
  in project `AthenIQ`, environment `production`.
- **Build** happens on i2 from the private GitHub App; the image tag is the
  commit, so the running container always names its source commit.
- **The NPM edge terminates TLS and is the only ingress.** Proxy host **412**
  answers both hostnames with certificate 186 (`*.innotel.site`, SSL forced) and
  forwards plain HTTP to `http://192.168.1.52:8098`, the port the container
  publishes. No TLS handshake, no SNI matching and no proxy config sits between
  NPM and the app.
- **Traefik is removed from the path.** The `coolify-proxy` container on i2 is
  stopped with `--restart=no`; `:80`/`:443` there are no longer bound. Coolify
  still renders Traefik labels into the compose file on every deploy, but nothing
  consumes them. `coolify-proxy-guard.service` on i2 watches Docker start events
  and stops `coolify-proxy*` again within seconds, so a deploy or the panel's
  Proxy page cannot quietly put the proxy back in front of the app. Disable the
  guard only if the proxy is wanted again.
- **The published port is part of the compose file.** `ports: ['8098:8080']`
  lives in `docker-compose.coolify.yml`, so a redeploy keeps it. Do not rely on
  the resource's Ports page: for a Docker Compose resource, the compose file is
  what Coolify deploys.
- **`/data` is chowned for you.** The compose file's one-shot `data-init` service
  runs `chown -R 1000:1000 /data` before `institution` starts, so a fresh volume
  no longer needs a manual `chown` on the host: that was the only reason the
  first deployment had to be corrected by hand.
- **The deploy token used for this run was revoked** once the deployment
  finished. Create a fresh token in §0 before running the script again; a
  revoked token answers `401` and the script stops at its health check.

**29 Nov 2026:** the resource was rebuilt from `main` and `INSTITUTION_ORIGIN`
moved from `https://atheniq.innotel.site` to `https://atheniq.institute`; proxy
host 206 was then repointed from the static marketing page (`192.168.1.59:8085`)
to this container (`192.168.1.52:8098`). Both deployments finished with the
application `running:healthy`. Verified from outside: `/api/v1/institute` answers
`200 application/json` with `cache-control: public, max-age=300` and
`access-control-allow-origin: *`; `/`, `/admissions`, `/admissions/apply`,
`/verify` and the four `/academics/<slug>` pages answer `200`; a POST to
`/admissions/apply` carrying `Origin: https://atheniq.institute` returns a
validation `422` rather than a `403`, so the host passes the origin check, and
the registrar's own password signs in with `303` and a staff cookie. The
pre-change proxy-host record stays at `/root/atheniq-206-20261129T022950.json`.
The Domains tab ended up with the two values that run sent,
`https://atheniq.institute` and `https://registrar.innotel.site`; the script now
also keeps `https://atheniq.innotel.site`.

**30 Nov 2026:** proxy host 331 was repointed from `192.168.1.59:8091` (the
console behind Authentik) to this container, and `node scripts/coolify-deploy.mjs`
ran a deploy with `REGISTRAR_ORIGIN=https://registrar.atheniq.institute`. The
Domains tab now holds three hosts — `https://atheniq.institute`,
`https://registrar.atheniq.institute` and `https://atheniq.innotel.site` — and
the deployment finished. Verified from outside: `atheniq.institute/health` is
`200`; `registrar.atheniq.institute/` and `/signin` render the institution's
console sign-in (`200`); and a POST to `/signin` with the resource's
`REGISTRAR_EMAIL`/`REGISTRAR_PASSWORD` answers `303` and sets the staff cookie.
The pre-change 331 record is `/root/atheniq-331-20261130T001438.json`.

Check it from outside:

```bash
curl -fsS https://atheniq.institute/health
curl -sS -o /dev/null -w 'record %{http_code}\n' https://atheniq.institute/api/v1/institute
curl -fsS https://atheniq.innotel.site/health
curl -fsS -o /dev/null -w '%{http_code}\n' https://registrar.innotel.site/
curl -s -o /dev/null -w '%{http_code}\n' https://registrar.atheniq.institute/signin
```

An admission and the resulting mailbox have not been exercised yet; those are
steps 4 of §4, and they need the registrar password or hash that is set in the
resource's environment.
