# No patches for atheniq-console

The six patches that lived here (bridge integration, institution-owned catalog,
AthenIQ Plus, Plus priority and the SDK pin, the institute tab, the app on the
console host) are all in `innotelinc/atheniq-console` itself as of `48cc22c`.
`upstream.lock.json` pins that commit and no longer applies anything on top of
it, so a fresh bootstrap reproduces what production serves instead of a console
thirteen commits behind it with a patch series that no longer matches.

They are still in this repository's history (`git log -- patches/atheniq-console`)
if you need to read what each one changed. To add a new local delta, put a
`.patch` file in this directory and set `"patched": true` for the upstream in
`upstream.lock.json`; `scripts/bootstrap.sh` applies whatever it finds.

Retiring them was checked, not assumed: every substantive added line in all six
patches is present in `48cc22c`. The handful that are not were replaced on
purpose later — the green `rgba(16,185,129,…)` chips and `colors.brandSoft` text
became the paper palette, `StatusBar style="light"` became `"dark"`, and
`EXPO_PUBLIC_API_BASE` moved from the registrar host to the console host.
