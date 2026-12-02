# atheniq-console patches

Nothing lives here. `upstream.lock.json` marks `atheniq-console` as
`"patched": false`, and the console deltas this estate needs — the bridge
service routes, the course-catalog handoff, Plus and RevenueCat, the app pointed
at the console host — are committed in `innotelinc/atheniq-console`.

New console work belongs there too: commit it, then move the pin. A patch here
is only for a change that has to ship from this repo before it can land
upstream.

```bash
bash scripts/bootstrap.sh --only atheniq-console --check   # pin still exists, nothing to apply
```
