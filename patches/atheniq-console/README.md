# atheniq-console patches

Nothing lives here. `upstream.lock.json` marks `atheniq-console` as
`"patched": false`, and a bootstrap of this upstream fetches the pin and applies
nothing.

## The 1.1.0 release patch is gone, on purpose

`0001-app-1.1.0-release.patch` existed for about an hour: the app's release
edits had been made inside the gitignored clone, where the next bootstrap would
have dropped them. Rather than leave the bump in two places, the same four files
were committed in `innotelinc/atheniq-console` as `97b4f06` ("Release the app at
1.1.0, with the store copy to match"), the pin moved to that commit, and the
patch was deleted:

| File | In `97b4f06` |
| --- | --- |
| `mobile/app.json` | version `1.1.0`, iOS `buildNumber` `8`, Android `versionCode` `8` — was 1.3.0 / 7 / 7. |
| `mobile/store/submission.json` | version `1.1.0` and the `whatsNew` copy for the listing. |
| `mobile/store/premium.md` | the "App configuration" line names build 8. |
| `mobile/store/RELEASE-1.1.0.md` | the release and submission sheet. |

A patch and a commit that carry the same change is the failure mode to avoid:
the bootstrap would find the patch already applied (`--reverse --check`
succeeds), report it as applied, and a later reader would think the delta was
still outstanding.

## The six integration patches before it

Those were absorbed into `innotelinc/atheniq-console` at `48cc22c` for the same
reason, which is why this directory is empty between releases. New console work
belongs in that repository, not here; a patch is for a change that has to ship
from this repo before it can land upstream.

## Checking

```bash
bash scripts/bootstrap.sh --only atheniq-console         # fetch the pin, no patches
bash scripts/bootstrap.sh --only atheniq-console --check  # pins still exist
```
