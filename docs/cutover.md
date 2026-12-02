# Cutover: `registrar.atheniq.institute` and `classroom.atheniq.institute`

This is the change that puts the institution on the registrar hostname, gives
OpenMAIC a hostname the registrar may frame, and moves the Next.js console off
that hostname. Every command below is written to be run once you hold DNS and
edge access. **None of the registrar or classroom steps has been run against the
public hosts** — the iframe was proven locally over a same-site pair, and that
proof is repeated here for the real names.

The student-facing host is a different story: `atheniq.institute` was switched to
the institution on 29 Nov 2026. That switch is part of the starting state
recorded below, not a step.

## What is true today

Checked from outside; none of it is a plan, it is the starting state.

| Name | Resolves to | Answers today |
| --- | --- | --- |
| `atheniq.institute`, `www.atheniq.institute` | `73.68.203.71` (edge) → NPM proxy host 206 → `192.168.1.52:8098` | the institution: the public site, the portal and `/api/v1/institute` (Coolify resource `atheniq` on i2) |
| `registrar.atheniq.institute` | `73.68.203.71` (edge) → NPM proxy host 331 → `192.168.1.52:8098` | the institution's registrar sign-in and panel (cut over 30 Nov 2026) |
| `classroom.atheniq.institute` | `73.68.203.71` | nothing: the TLS handshake fails with `alert 112` (`unrecognized name`) — no vhost, no certificate |
| `bridge.atheniq.institute` | does not exist | — and it must stay that way; the bridge is internal |
| `console.atheniq.institute` | `73.68.203.71` (edge) → NPM proxy host 443 → `192.168.1.59:8091` | the console behind its oauth2-proxy sign-in (certificate 213): `/` and the staff pages `302` to Authentik, while `/privacy`, `/api/health/digest`, `/api/mobile/` and the RevenueCat webhook reach the app |
| `class.atheniq.courses` | a different install | OpenMAIC behind Authentik. A different registrable domain, so a registrar cookie cannot reach it |

The institution's environment names the public host: `INSTITUTION_ORIGIN` is
`https://atheniq.institute` and `REGISTRAR_ORIGIN` is
`https://registrar.atheniq.institute`, set on the Coolify resource `atheniq` and
mirrored in the gitignored `deploy/coolify/.env.coolify`. `INSTITUTION_ORIGIN`
is what the site prints in its own links, so it moves with the hostname.

The pre-change edge for `atheniq.institute` is kept on the proxy host
(`192.168.1.71`) as `/root/atheniq-206-20261129T022950.json`; PUTting it back
with `forward_host` `192.168.1.59` and `forward_port` `8085` restores the static
marketing page at that name.

One target for the institution: **i2, `192.168.1.52:8098`** — the Coolify
resource `atheniq`, the same container that already answers `atheniq.institute`
through NPM proxy host 206.

| Name | Edge → origin | Serves |
| --- | --- | --- |
| `registrar.atheniq.institute` | i2 `192.168.1.52:8098` | the institution: the container that already answers `atheniq.institute` |
| `classroom.atheniq.institute` | i3 `192.168.1.53:3001` | OpenMAIC (container port 3000), which only the i3 stack runs |
| `console.atheniq.institute` | `192.168.1.59:8091`, the console itself behind its oauth2-proxy | the Next.js console: awards, degree plans, mobile API |

The two deployments, and which steps belong to which:

- **i2, in use.** Coolify builds `docker-compose.coolify.yml`: the `institution`
  service and the one-shot `data-init`. It publishes host port `8098`, and a
  change is `node scripts/coolify-deploy.mjs` from this repository — no checkout
  and no `docker compose` on the host. There is no bridge, OpenMAIC or console in
  that resource, so §6 and the console in §5 do not run against it.
- **i3, the alternative.** `192.168.1.53` runs the full Compose stack from
  `/srv/atheniq-evo` and publishes the institution on host port `8081`, OpenMAIC
  on `3001` — those ports rather than `8080`/`3000` because i3 already answers on
  8080 and Signara's web container binds loopback `:3000` there. Nothing forwards
  to it today, and `:8081` is currently held by an unrelated container, so check
  `docker ps` before treating that port as this service's. Where a step below
  says `docker compose`, the bridge or `127.0.0.1:8081`, it means this stack, and
  `8081` replaces `8098` as the edge target.

## Why the order matters

The console's new middleware sends `/courses` and `/generate` to
`INSTITUTION_CONSOLE_URL`, whose default is `https://registrar.atheniq.institute`.
If that middleware is live while the registrar host still points at the console,
`/courses` redirects to itself and never resolves. So the institution must
answer at the registrar host **before** a console whose `/courses` hands off
there is deployed. A console built from the pinned commit already does: that
middleware is committed in `innotelinc/atheniq-console`. Steps 1–4 are in
that order; the console is step 5.

## 0. Prerequisites, off the edge

**The app moves with the registrar host.** The 1.2.0 build reads
`https://console.atheniq.institute` for `EXPO_PUBLIC_API_BASE` and
`https://atheniq.institute/privacy` for its policy
(`EXPO_PUBLIC_API_BASE` in `mobile/eas.json`). It used to default
to the registrar name; since 30 Nov 2026 that name serves the institution, which
has no mobile API, so a build pointed there answers every call with a sign-in
redirect. `console.atheniq.institute` is published and its gate is open for the
two sessionless callers: a Technitium A record to `73.68.203.71`, NPM proxy host
443 to `192.168.1.59:8091`, its own Let's Encrypt certificate (213),
`https://console.atheniq.institute/oauth2/callback` registered on the Authentik
provider `classroom`, and `^/api/mobile/` plus
`^/api/internal/revenuecat/webhook$` in the `generation-sso` oauth2-proxy's
`--skip-auth-route` list (`deploy/compose/atheniq-sso.yml` on `192.168.1.59`).
`npm run probe:edge` passes all five paths. Do not change `EXPO_PUBLIC_API_BASE`
anywhere else:
`npm run probe:edge` reads that value from `mobile/lib/api.ts`, so it checks the
host the app is built for.

**Ports.** In `.env` on i3:

```dotenv
INSTITUTION_PORT=8081
OPENMAIC_PORT=3001
CONSOLE_PORT=3100
```

**The institution's own values.** These are the production values for the three
`.atheniq.institute` names. The deployment answering `atheniq.institute` today is
the Coolify resource in `deploy/coolify/README.md`: its `INSTITUTION_ORIGIN` is
already `https://atheniq.institute`, while its registrar stays on
`https://registrar.innotel.site`. The block below is what the registrar cutover
changes.

```dotenv
INSTITUTION_ORIGIN="https://atheniq.institute"
REGISTRAR_ORIGIN="https://registrar.atheniq.institute"
SESSION_SECRET=<openssl rand -hex 32>
REGISTRAR_EMAIL="registrar@atheniq.institute"
REGISTRAR_PASSWORD_HASH='scrypt$…'        # preferred; REGISTRAR_PASSWORD only until it exists
COOKIE_SECURE=true
INSTITUTION_SEED_DEMO=false
MAIL_DOMAIN="atheniq.institute"
# The embedded classroom.
OPENMAIC_PUBLIC_URL="https://classroom.atheniq.institute"
CLASSROOM_COOKIE_DOMAIN=".atheniq.institute"   # arrives as ATHENIQ_CLASSROOM_COOKIE_DOMAIN
OPENMAIC_FRAME_ANCESTORS="https://registrar.atheniq.institute"   # OpenMAIC build arg
# The catalog's one owner, and the links that point at the records console.
INSTITUTION_CONSOLE_URL="https://registrar.atheniq.institute"
CONSOLE_BASE_URL="https://console.atheniq.institute"
# Not a link any more: /verify answers from the institution's own register, and
# this is only the fallback for an id that register does not hold. Leave it empty
# until there is a service that answers without a session — console.atheniq.institute
# sits behind Authentik, so as a fallback it hands a verifier a login wall.
CREDENTIAL_VERIFY_URL=""
```

Compose defaults `TRUST_PROXY` to true: the service is published through the
edge, which sets `X-Forwarded-Host` and appends the client to
`X-Forwarded-For`. That gives the sign-in limiter one bucket per client instead
of one for the edge. Set `TRUST_PROXY=false` when port 8080 is reachable
directly; forwarded headers are then ignored for both the surface and the
limiter.

The three secrets are generated, not chosen (`openssl rand -hex 32`, `-hex 24`,
`-hex 24`), and each pair holds one value on both sides of its boundary:
`BRIDGE_JWT_SECRET` = `ATHENIQ_BRIDGE_JWT_SECRET`,
`BRIDGE_SERVICE_TOKEN` = `ATHENIQ_BRIDGE_SERVICE_TOKEN` and
`CONSOLE_SERVICE_TOKEN`, `BRIDGE_HOOK_SECRET` = `ATHENIQ_BRIDGE_HOOK_SECRET`.

**Two values are baked into images at build time.** OpenMAIC's CSP
(`ALLOWED_FRAME_ANCESTORS`) and the console's redirect target
(`INSTITUTION_CONSOLE_URL`) are read by `next build`, not at runtime. A restart
will not change either. The classroom's is baked by CI into the image Compose
pulls, from the value `docker compose config` resolves out of `.env.example`
(`https://registrar.atheniq.institute`), and Compose names that image **by
digest**, so a `pull` cannot silently swap in a build baked for a different
ancestor. **A different ancestor is the one case that still compiles here**, and
a digest reference cannot be built onto — use a local tag for both commands:

```bash
OPENMAIC_IMAGE=openmaic:local OPENMAIC_FRAME_ANCESTORS=… \
  docker compose build openmaic
OPENMAIC_IMAGE=openmaic:local docker compose up -d --pull never openmaic
```

Under the default reference a plain `up` pulls first and would replace that
local build with the published one. The console is always built here:
`docker compose build console`.

## 1. Bring the target up, before any edge change

On i2 there is nothing to start by hand: Coolify builds the resource from `main`,
and its healthcheck does the rest.

```bash
node scripts/coolify-deploy.mjs                                        # build + restart on i2
curl -fsS https://atheniq.institute/health                             # the live public surface
curl -fsS -H 'Host: registrar.atheniq.institute' http://192.168.1.52:8098/health
```

On the i3 alternative, the stack replaces those three commands:

```bash
cd /srv/atheniq-evo            # wherever the repository lives on i3
bash scripts/bootstrap.sh      # fetches upstream/ at the pinned commits and patches it
docker compose pull openmaic   # the exact digest CI built and proved; no compile here
npm run up                     # up --wait, then the classroom's CSP check
docker compose ps
```

`npm run up` starts the stack and then runs `npm run check:openmaic-csp` as the
one-shot `csp-check` service, so the guard the rest of this run depends on is
part of bring-up rather than a command someone remembers: a container that is up
but serves the wrong `frame-ancestors` fails the start command. If the stack is
already running, `bash scripts/up.sh --no-deps` re-runs only the check.

A digest pin says *which* build runs; it does not say the build was made for this
estate. If `OPENMAIC_FRAME_ANCESTORS` names an origin the image does not (or the
image names one this file does not), the check exits non-zero, prints both lists
and the two commands that fix it — instead of leaving a blank iframe in step 6 to
diagnose. The Compose service asks the classroom over the Compose network, so no
port has to be guessed; running the script directly on the host defaults to
`http://127.0.0.1:3000/` — pass `--url http://127.0.0.1:3001/` on i3, where the
classroom is published on the alternate port.

Compiling OpenMAIC here is now the exception — only a build with a different
frame origin needs it — and it wants a few gigabytes of headroom: it compiles
with `NODE_OPTIONS=--max-old-space-size=3072`. On an 8 GB Windows workstation
whose Docker VM had 3.9 GB, `pnpm install` finished in 41 minutes and the engine
then died during `next build` (`failed to receive status: rpc error: code =
Unavailable ... EOF`), so raise Docker's memory well above that heap (6 GB is a
workable floor) or build on i3 as above.

The `openmaic image` workflow fetches
OpenMAIC at the pinned commit (`scripts/bootstrap.sh --only OpenMAIC`), builds it
with the frame origin `docker compose config` resolves — `OPENMAIC_FRAME_ANCESTORS`
from `.env`, `https://registrar.atheniq.institute` by default — so the image and
the assertion cannot disagree with what Compose ships. It asserts the
`frame-ancestors` line on the running container, and publishes the image under
both `latest` and `sha-<commit>` in two places:
`ghcr.io/innotelinc/atheniq-evo-openmaic` and the public
`docker.io/innotel/atheniq-evo-openmaic`. Its run summary prints the published
digest, and warns when `docker-compose.yml` and `.env.example` still pin an older
one. **Deploying a new build is that pin moving, and nothing else**: copy the
digest from the summary into both files, then `docker compose pull openmaic &&
docker compose up -d && npm run check:openmaic-csp`. `:latest` is still published
for a hand pull, but nothing in the estate resolves it any more:

```bash
docker pull docker.io/innotel/atheniq-evo-openmaic@sha256:<digest from the run summary>
docker pull docker.io/innotel/atheniq-evo-openmaic:latest   # a hand look, not a pin
```

The Docker Hub copy is public, so pulling it needs no credentials and no GitHub
package scope. Pulling the GHCR package back does need `read:packages`, which
this account's token does not carry (`repo` and `workflow` only), so
`docker pull ghcr.io/innotelinc/atheniq-evo-openmaic` still answers
`error from registry: denied` on a workstation; that push runs anyway, and the
run's artifact (`gh run download <run> --name openmaic-image`, then `docker
load`) remains a third way to move the bytes — it is saved whether or not either
push lands. Docker Hub publishing reads the `DOCKERHUB_USERNAME` and
`DOCKERHUB_TOKEN` repository secrets; with them unset the run warns and pushes
to GHCR only.

On the i3 stack, prove each surface by hostname against loopback — this is the
check that matters before a proxy can confuse you:

```bash
curl -fsS http://127.0.0.1:8081/health
curl -s -o /dev/null -w 'registrar /   %{http_code}\n' -H 'Host: registrar.atheniq.institute' http://127.0.0.1:8081/
curl -s -o /dev/null -w 'registrar /courses %{http_code} -> %{redirect_url}\n' -H 'Host: registrar.atheniq.institute' http://127.0.0.1:8081/courses
curl -s -o /dev/null -w 'openmaic  /   %{http_code}\n' http://127.0.0.1:3001/
npm run check:openmaic-csp -- --url http://127.0.0.1:3001/
```

*Proves it:* `/health` answers `ok`, an unauthenticated registrar path answers
`303` to `/signin` (not the public site), `/courses` answers `200` once signed in
and `303` when not — never `404` — and OpenMAIC's CSP line reads
`frame-ancestors 'self' https://registrar.atheniq.institute` with no
`X-Frame-Options` beside it. If `X-Frame-Options: SAMEORIGIN` is still there, the
image was built without `OPENMAIC_FRAME_ANCESTORS` and the frame will be blocked
no matter how right the cookie is.

That composition is already exercised locally, with the two public names mapped
to a local stack: the image built with the argument above served this exact
line, the registrar's iframe rendered its classroom with `bridged: true` and
the `.atheniq.institute` cookie, and Chromium refused the same frame from a host
the policy does not name. What this step adds is the edge in front of it.

## 2. DNS

Two records in Technitium, zone `atheniq.institute`, TTL 300 (the registrar and
classroom already point at the edge; only `console` is new):

| Name | Type | Value |
| --- | --- | --- |
| `console` | A | `73.68.203.71` |
| `classroom` | A | `73.68.203.71` (exists — confirm it is unchanged) |
| `registrar` | A | `73.68.203.71` (exists — unchanged) |

```bash
for h in registrar classroom console; do printf '%-10s %s\n' "$h" "$(dig +short "$h.atheniq.institute" @192.168.1.71)"; done
```

The bridge gets no record. It is reached as `http://bridge:8787` inside the
Compose network and `127.0.0.1:8787` on the host.

## 3. The edge

Two layers answer for `atheniq.institute` today — an openresty front and an NPM
instance on `192.168.1.71` — and the TLS error on `classroom` shows which one
decides: `alert 112` is a name with no certificate. Add the two names **where
`registrar` is defined now**, and if openresty fronts NPM, add them in both, or
the outer layer will answer with the same `unrecognized name`.

For each name:

- **Forward** the institution to `192.168.1.52:8098` (i2); on the i3 alternative
  it is `192.168.1.53:8081`. OpenMAIC is `192.168.1.53:3001` either way. Not
  `localhost`, not the container name.
- **Preserve `Host`** — `proxy_set_header Host $host`. The institution refuses to
  guess its surface from anything else.
- **TLS**: a certificate covering the name. Let's Encrypt HTTP-01 needs port 80 of
  the name to reach the ACME client; if openresty holds 80, use DNS-01 against
  Technitium, or reuse the existing certificate if it covers the name.
- **No Authentik forward auth on `registrar`.** The institution has its own
  sign-in, and its POSTs check `Origin` against `Host`. An outpost in front means
  two logins and a session the institution never issued. If you want forward auth
  for the console, put it on `console.atheniq.institute` only.
- **If the console host keeps forward auth, exempt the two sessionless paths.**
  The app calls `/api/mobile/` for everything it does and RevenueCat calls
  `/api/internal/revenuecat/webhook` from its own servers; neither can perform a
  browser sign-in, so the console host's oauth2-proxy must list both in its
  `--skip-auth-route` list or the app is unusable and renewals never arrive.
  `npm run probe:edge` names the gate that answered, and it asks the host in
  `EXPO_PUBLIC_API_BASE` — the app's own value — so it follows the app here
  without being told twice. `docs/monetization.md` → “Edge bypass” has the
  patterns.
- **Websockets and long responses** on `classroom`: OpenMAIC streams generation
  output, so leave `proxy_buffering off`, raise the read timeout to 300s, and
  allow a 200 MB body (its own `proxyClientMaxBodySize` is 200 MB).

NPM's *Advanced* tab is nginx, so the equivalent there is:

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-Proto $scheme;
proxy_buffering off;
proxy_read_timeout 300s;
client_max_body_size 200m;
```

The Caddy form, if the estate moves to it, is in `docs/institution.md`.

```bash
for h in atheniq.institute registrar.atheniq.institute classroom.atheniq.institute console.atheniq.institute; do
  printf '%-30s ' "$h"
  echo | openssl s_client -servername "$h" -connect "$h:443" 2>/dev/null \
    | openssl x509 -noout -subject 2>/dev/null || echo 'NO CERTIFICATE'
done
```

*Proves it:* each name returns a certificate whose `CN`/`SAN` covers that exact
name — the failure on `classroom` is exactly the absence of this line — and
`atheniq.institute` still renders the public site.

## 4. Prove both hosts from outside, with no console involved

```bash
curl -fsS https://registrar.atheniq.institute/health
curl -s -o /dev/null -w 'registrar /        %{http_code}\n' https://registrar.atheniq.institute/
curl -s -o /dev/null -w 'registrar /signin  %{http_code}\n' https://registrar.atheniq.institute/signin
curl -s -o /dev/null -w 'classroom /        %{http_code}\n' https://classroom.atheniq.institute/
curl -sI https://classroom.atheniq.institute/ | grep -i 'content-security-policy'
```

*Proves it:* `/health` is `200`, `/` and `/signin` render the institution's own
console sign-in form (`200`) — not an Authentik redirect — and
the classroom host answers with its CSP named above. A `502` here is the edge
pointing at the wrong origin port (`8098` on i2, `8081` on i3); a `404` on
`/signin` is the edge pointing at something that is not the institution.

## 5. Now the console

The console is not part of the i2 resource, so this step runs on the i3 stack or
wherever the console is deployed. Only now is it safe to run a console that
hands `/courses` off upstream on any host whose `/courses` would land back on
itself.

```bash
INSTITUTION_CONSOLE_URL=https://registrar.atheniq.institute \
  docker compose build console
docker compose up -d console
```

**The build must carry the webhook route**, which is committed in
`innotelinc/atheniq-console`, so a console built from the pinned commit answers
it; a tree older than that answers the exempted path with `404`, and the probe
reports that path as `404` rather than `405`. On 30 Nov 2026
`192.168.1.59:/opt/atheniq-console` was rebuilt from a console tree carrying this repo's integration changes — the previous
tree kept at `/opt/atheniq-console.prev-20261130T013313`, `data/` carried over —
which is what the three passing paths below are measured against.

```bash
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://console.atheniq.institute/courses
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' https://console.atheniq.institute/generate
curl -s -o /dev/null -w '%{http_code}\n' https://console.atheniq.institute/api/courses
```

*Proves it:*

```
308 https://registrar.atheniq.institute/courses
308 https://registrar.atheniq.institute/courses/generate
200
```

`/generate` landing on `/generate` instead of `/courses/generate` means the image
predates the path translation. A second `308` when you follow the first one means
the registrar host is still the console: stop, the loop is live.

## 6. The classroom proof, on the real hosts

This section needs the i3 stack: the i2 resource runs the institution and nothing
else, so it has no bridge to mint a classroom token with.

**In a browser, signed in as the registrar.** This is the proof the whole cutover
exists for:

1. Sign in at `https://registrar.atheniq.institute/signin` with
   `REGISTRAR_EMAIL` and the password or hash you set.
2. **Courses** → open a course → **AI classroom** (or create one, then open it).
3. Press **Start classroom** (the bridge creates it) and then **Sign in to
   classroom**.
4. DevTools → Application → Cookies: `atheniq_classroom` on `Domain=.atheniq.institute`,
   `Secure`, `HttpOnly`, `SameSite=Lax`, ~15 minutes of life.
5. Network, filtered to the frame: `https://classroom.atheniq.institute/api/atheniq/classroom`
   answers `{"bridged":true,…}` with the registrar's identity, and the frame
   renders the room instead of asking for a sign-in.

**From the host, without a browser.** Mint a token through the bridge inside the
network — the token is a credential, so only its length and prefix are printed —
then ask the public classroom host what it thinks of it:

```bash
COURSE_KEY=course-v1:AthenIQ+AI101+2027A     # a course the catalog holds

TK=$(docker compose exec -T -e COURSE_KEY="$COURSE_KEY" institution node --input-type=module -e '
  const r = await fetch("http://bridge:8787/v1/sso/classroom", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${process.env.ATHENIQ_BRIDGE_SERVICE_TOKEN}`,
    },
    body: JSON.stringify({
      learnerId: "stf_registrar",
      name: "Registrar preview",
      email: process.env.REGISTRAR_EMAIL,
      courseKey: process.env.COURSE_KEY,
      role: "instructor",
    }),
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok || !body.token) { console.error(r.status, JSON.stringify(body).slice(0, 300)); process.exit(1); }
  process.stdout.write(body.token);
' )
printf 'token: %s chars, prefix %s\n' "${#TK}" "${TK:0:8}"

curl -s -H "Cookie: atheniq_classroom=$TK" \
  https://classroom.atheniq.institute/api/atheniq/classroom; echo
curl -s -H "Cookie: atheniq_classroom=${TK%?}x" \
  https://classroom.atheniq.institute/api/atheniq/classroom; echo
```

*Proves it:* the first call answers `{"bridged":true,"courseKey":"course-v1:…",
"classroomId":"cls_…","learner":{"role":"instructor"}}`; the tampered token does
**not** answer `bridged:true`. The `-e` form passes the course into the container's environment
without putting it in the compose file or the container's configuration.

If the browser and the curl disagree, the browser is sending a different cookie
than you think: compare the cookie's `Domain` with the frame's origin, and check
that both are `https`.

| Symptom on the real hosts | Cause | Check |
| --- | --- | --- |
| The frame is blank, console shows `Refused to frame` | OpenMAIC's CSP does not name the registrar | the `frame-ancestors` line above; rebuild with `OPENMAIC_FRAME_ANCESTORS` |
| The frame renders OpenMAIC's sign-in wall | the cookie did not cross | `Domain=.atheniq.institute`, `Secure`, both HTTPS, same registrable domain |
| `/api/atheniq/classroom` answers `{"bridged":false}` | no cookie reached OpenMAIC | the DevTools cookie list, then the curl above |
| `INVALID_CREDENTIAL` | the two JWT secrets differ | `BRIDGE_JWT_SECRET` on the bridge vs `ATHENIQ_BRIDGE_JWT_SECRET` on OpenMAIC |
| The room loads and then drops to sign-in after ~15 minutes | the classroom cookie's life is 900 seconds by design | re-enter from the course page; that mints a new one |
| `POST /v1/classrooms` answers `502` | the bridge cannot reach OpenMAIC | `docker compose exec institution curl -s http://bridge:8787/health` |

## 7. After the proof

- The institution is now the only staff console, and `registrar` is its host.
- The console keeps awards, degree plans and the mobile API on
  `console.atheniq.institute`; its `/courses` and `/generate` are one hop away.
- `atheniq.courses` and `class.atheniq.courses` are untouched: the LMS and the
  other OpenMAIC install have their own hosts and their own Authentik
  applications. Nothing in this cutover changes them.

## Rolling back

The edge is the switch, and the old console is still running:

1. Point `registrar.atheniq.institute` back at its pre-cutover origin,
   `192.168.1.59:8091` (NPM proxy host 331). Its pre-change record is on the edge
   at `/root/atheniq-331-20261130T001438.json`; PUT it back rather than editing
   fields by hand. The Authentik gate came from the console itself, so restoring
   the upstream restores it — there was no NPM forward-auth directive to re-add.
   The institution keeps answering on `192.168.1.52:8098`; only the public name
   moves.
2. `classroom.atheniq.institute` can be left published — it harms nothing while
   the registrar does not frame it — or its vhost removed.
3. The console's `/courses` will still `308` to the institution. That is a working
   redirect while the institution is up, not a loop: the loop only exists when the
   registrar host points at the console. If you need the old catalog pages back,
   redeploy the console image built before the course-catalog handoff.

`atheniq.institute` is its own switch. Its pre-change proxy-host record is on the
edge at `/root/atheniq-206-20261129T022950.json` (forward `192.168.1.59:8085`);
PUT it back to restore the static marketing page. Nothing else here depends on
it.

Nothing in this cutover migrates data. `institution-data` is a fresh volume: the
catalog it serves after step 1 is the seed in `content.ts` until a registrar edits
it, so take the chance to confirm the seed is what you want on the record.

## What this does not cover

- The bridge, the LMS and Signara keep their own deployment stories
  (`docs/runbook.md`, `deploy/signara/README.md`). Only the registrar and
  classroom names move here.
- Student-facing hosts. `atheniq.institute` and its portal already answer from
  this service (NPM proxy host 206 → `192.168.1.52:8098`) since 29 Nov 2026, so
  this cutover leaves them alone.
- The mobile app build described in step 0 is a prerequisite, not part of this
  runbook: an app release cannot be rolled back by an edge change.
