# atheniq-evo — working notes

The estate: the public site and student portal (`apps/institution`), the console
upstream (`upstream/atheniq-console`, its own repo with its own AGENTS.md), the
monitoring stack and the deploy compose files. Runbook: `docs/runbook.md`.

## Three traps that cost hours

**1. A file bind mount is pinned to its inode.** Prometheus used to mount
`prometheus.host.yml` as a *file*. Editing it in place — or replacing it with
`mv`/`cp` — left the container reading the old inode, so `POST /-/reload` returned
200 and changed nothing, and every reload looked successful. The mount is now the
directory (`./prometheus:/etc/prometheus`) plus `--web.enable-lifecycle`. Apply a
config change with `scripts/prometheus-reload.sh`, which runs `promtool` over the
config *and* the rules before it POSTs; it exits non-zero and leaves the running
config alone if the edit is invalid. `systemd/prometheus-reload.{path,service}`
watch the file and `rules/` so the reload is not a manual step.

**2. `pkill -f <pattern>` matches its own shell.** `pkill -f "http.server 1808"`
killed the SSH session that issued it, because the pattern appeared in that
session's own command line. Kill a listener by port instead —
`fuser -k 1808/tcp` — or by a recorded PID. Never `pkill -f` a string that could
appear in the command you are running.

**3. Monitoring inside the monitored failure domain.** Prometheus, node-exporter,
Grafana and the edge shared one 8 GiB cgroup, so the 2026-11-30 stall blinded the
monitor for eight minutes while the edge was dead. Two out-of-band probers are the
current answer: `/usr/local/sbin/edge-probe.py` on `coolify` (192.168.1.85,
`EDGE_PROBE_PROBER=coolify`) and on `i3` (192.168.1.53, `EDGE_PROBE_PROBER=i3`).
They push to Alertmanager directly, without Prometheus. Moving Prometheus itself
off the edge host is still open.

## Monitoring facts worth not rediscovering

- Prometheus: `127.0.0.1:9090` on `192.168.1.71`. Alertmanager:
  `http://192.168.1.44:9093`, `group_by: [alertname, cluster]`, `group_wait 30s`,
  `group_interval 5m`, one email receiver. `alertmanager_notifications_total` on
  `/metrics` is how you prove a notification actually left.
- The probe keys `EdgeUnreachable` on the URL **hostname** (`instance` label). A
  resolve against a different URL opens a second alert instead of closing the
  first — prove fire/resolve against one fixed URL.
- `job="node_proxy"` carries the relabel config and is the only node job; do not
  add `job="node"` back.

## Secrets

`deploy/signara/estate.env` and the deployment `.env` files hold them. Refer to a
secret by name in the repo (`.env.example`), never by value, and never paste one
into a commit, an issue, a chat or a log. `REGISTRAR_PASSWORD` lives in
`.env.coolify`; the estate's Authentik admin credential is not in the repo and
there is no readable Vault token on the app host.

## Deploying

Coolify builds from the git remote, so **what is on `main` is what a redeploy
produces**. Code that only exists in a working tree is code that disappears on the
next deploy — that is exactly how four mobile API routes ended up serving
production from an uncommitted tree.
