# atheniq-console patches

One patch lives here: `0001-app-1.1.0-release.patch`.

## 0001-app-1.1.0-release.patch — the app's 1.1.0 release

| File | Change |
| --- | --- |
| `mobile/app.json` | version `1.1.0`, iOS `buildNumber` `8`, Android `versionCode` `8` — was 1.3.0 / 7 / 7. |
| `mobile/store/submission.json` | version `1.1.0` and the new `whatsNew` copy for the store listing. |
| `mobile/store/premium.md` | the "App configuration" line now names build 8, not the stale build 2. |
| `mobile/store/RELEASE-1.1.0.md` | **new** — release notes and the submission sheet: what's new, what is in the build, the build/submit commands, the release order, and what is still manual. |

These are the only edits the release needs; the app code itself is unchanged, so
the patch is four files and no source.

`upstream.lock.json` marks `atheniq-console` as `"patched": true`, which is what
makes `scripts/bootstrap.sh` apply it. Without that flag the file is a patch
nobody runs, and the next bootstrap re-clones `1.3.0` and the release is gone.

```bash
bash scripts/bootstrap.sh --only atheniq-console          # fetch the pin, apply
bash scripts/bootstrap.sh --only atheniq-console --check  # does it still apply?
```

The patch was generated from a worktree at the pinned commit
`48cc22c48653d63b1b72c2853c03da77ce01bb1d`:

```bash
cd upstream/atheniq-console
git add -N mobile/store/RELEASE-1.1.0.md
git diff --binary -- mobile/app.json mobile/store/premium.md \
  mobile/store/submission.json mobile/store/RELEASE-1.1.0.md \
  > ../../patches/atheniq-console/0001-app-1.1.0-release.patch
git reset
```

## Retiring it

The six integration patches that used to live here were absorbed into
`innotelinc/atheniq-console` at `48cc22c`, so this directory held none until the
1.1.0 release. When this one is committed in that repository too — the version
bump belongs there as much as here — bump `upstream.lock.json` to the new
commit, set `"patched": false`, and delete the patch in the same commit. Keeping
both is how a checkout ends up applying a change the upstream already carries,
which fails the `--reverse --check` and looks like a broken pin.
