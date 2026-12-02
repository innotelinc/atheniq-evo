#!/usr/bin/env bash
# Fetch the four upstream repositories at the commits this repo was built
# against, then apply the one patch series it carries (OpenMAIC's classroom
# integration).
#
# Why not submodules: three of these repositories are large (Open edX is a
# monolith), and a submodule pins a *tree*, not a patch applied on top of one.
# A lock file plus that patch keeps the delta reviewable in a pull request and
# keeps `git clone atheniq-evo` fast.
#
#   bash scripts/bootstrap.sh            # fetch + patch, and prove every pin still exists
#   bash scripts/bootstrap.sh --fetch    # fetch only
#   bash scripts/bootstrap.sh --check    # verify pins and patches, never move a checkout
#   bash scripts/bootstrap.sh --offline  # no network; fails unless every clone is already at its pin
#   bash scripts/bootstrap.sh --only OpenMAIC   # one upstream, for a single image
#
# A tree that is already at its pin is *not* taken as proof that the pin is still
# there. Each such clone asks the remote for the commit before it is used, so a
# force-push that deleted the commit fails the run instead of being masked by a
# cached copy. `--offline` is the only way to skip that, and it says so.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MODE="all"
ONLY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fetch) MODE="fetch" ;;
    --check) MODE="check" ;;
    --offline) MODE="offline" ;;
    --only) shift; ONLY="${1:-}" ;;
    --only=*) ONLY="${1#--only=}" ;;
    "") ;;
    *) echo "usage: $0 [--fetch|--check|--offline] [--only NAME]" >&2; exit 2 ;;
  esac
  shift
done

command -v node >/dev/null || { echo "node is required" >&2; exit 1; }
command -v git >/dev/null || { echo "git is required" >&2; exit 1; }

# name<TAB>path<TAB>repo<TAB>commit<TAB>patched, one per line.
LOCK="$(node -e '
const lock = require("./upstream.lock.json");
for (const u of lock.upstreams) console.log([u.name, u.path, u.repo, u.commit, u.patched ? "1" : ""].join("\t"));
')"

# One image does not need the other three clones: Open edX alone is a monolith.
if [ -n "$ONLY" ]; then
  LOCK="$(printf '%s\n' "$LOCK" | awk -F'\t' -v name="$ONLY" '$1 == name')"
  [ -n "$LOCK" ] || { echo "no upstream named $ONLY in upstream.lock.json" >&2; exit 2; }
fi

# Git for Windows enforces the old 260-character path limit by default and Open
# edX has migration filenames past it: the fetch succeeds, the checkout drops
# those files with "Filename too long", and the tree is left unusable. Setting
# this before the checkout is what makes the clone complete.
allow_long_paths() {
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*) git -C "$1" config core.longpaths true ;;
  esac
}

# The upstreams whose working tree really is at the pinned commit, space
# delimited. A patch can only be verified against the tree it was written for,
# so anything else is reported as unverified instead of checked in the dark.
AT_PIN=" "

# What this run did to each upstream, for the image's build stamp: a cached
# tree that was only probed reads differently from one that was cloned.
CLONED=""
REUSED=""
MOVED=""
PROBED=""

# Git for Windows can exit 0 while refusing to write a path past the old 260
# character limit, and the tree it leaves behind looks clean to `git status`
# because git cannot stat those files either. Its own stderr is the only signal.
checkout_pin() {
  local name="$1" path="$2" out count
  out="$(git -C "$path" checkout -q FETCH_HEAD 2>&1 || true)"
  case "$out" in
    "") return 0 ;;
    *"Filename too long"*)
      count="$(printf '%s\n' "$out" | grep -c 'Filename too long')"
      echo "  $name: checkout is incomplete — Windows refused $count path(s) over 260 characters" >&2
      echo "  $name: core.longpaths is already set here, so this machine also needs LongPathsEnabled:" >&2
      echo "  $name:   Set-ItemProperty HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem LongPathsEnabled 1" >&2
      echo "  $name: or clone atheniq-evo somewhere shorter, e.g. C:\\src\\atheniq-evo" >&2
      return 1
      ;;
    *)
      printf '%s\n' "$out" >&2
      return 1
      ;;
  esac
}

# Ask the remote whether it still has one commit, without transferring it.
#
# `--negotiate-only` sends the commit as a negotiation tip and prints the ones
# the server says it already has; a commit the remote no longer offers —
# force-pushed away, pruned, or from a repository that was rewritten — is not in
# that list and the server stops the exchange. That is one round trip (measured:
# 0.5 s) instead of the ~10 s a `fetch --depth 1 <sha>` costs, because a shallow
# clone cannot offer its own commit as a "have" and the fetch re-sends the tree.
probe_pin() {
  local name="$1" path="$2" commit="$3" out
  if ! out="$(git -c protocol.version=2 -C "$path" fetch --negotiate-only --negotiation-tip="$commit" origin 2>&1)"; then
    printf '%s\n' "$out" >&2
    echo "  $name: cannot confirm pin ${commit:0:12} — the lock names a commit the remote no longer offers, or the remote is unreachable" >&2
    return 1
  fi
  if ! printf '%s\n' "$out" | grep -q "^$commit"; then
    echo "  $name: pin ${commit:0:12} is NOT on the remote any more — the lock names a commit it no longer has" >&2
    return 1
  fi
  echo "  $name: pin ${commit:0:12} is still on the remote"
}

fetch_one() {
  local name="$1" path="$2" repo="$3" commit="$4"

  if [ ! -d "$path/.git" ]; then
    if [ "$MODE" = "check" ]; then
      echo "  $name: not cloned — a real bootstrap would clone ${commit:0:12} (nothing verified)"
      return 0
    fi
    if [ "$MODE" = "offline" ]; then
      echo "  $name: not cloned, and --offline forbids fetching it" >&2
      return 1
    fi
    CLONED="$CLONED$name "
    echo "  $name: cloning ${commit:0:12}"
    mkdir -p "$path"
    git -C "$path" init -q
    allow_long_paths "$path"
    git -C "$path" remote add origin "$repo"
    # A shallow fetch of the exact commit: enough to build and patch, without
    # pulling a decade of history for four repositories.
    git -C "$path" fetch --depth 1 origin "$commit"
    checkout_pin "$name" "$path"
    AT_PIN="$AT_PIN$name "
    return 0
  fi

  local current
  current="$(git -C "$path" rev-parse HEAD 2>/dev/null || echo none)"
  if [ "$current" = "$commit" ]; then
    REUSED="$REUSED$name "
    # The tree being at the pin says nothing about the remote. Ask it, unless
    # this run was explicitly told it may not use the network.
    if [ "$MODE" != "offline" ]; then
      probe_pin "$name" "$path" "$commit" || return 1
      PROBED="$PROBED$name "
    fi
    echo "  $name: already at ${commit:0:12}"
    AT_PIN="$AT_PIN$name "
    return 0
  fi

  # A check must not rewind a working clone: someone checking a stale pin would
  # lose the tree they are working in. Prove the pinned commit is still on the
  # remote, say where the tree actually is, and leave it alone.
  if [ "$MODE" = "check" ]; then
    echo "  $name: tree is at ${current:0:12}, pin is ${commit:0:12}"
    if git -C "$path" fetch --depth 1 origin "$commit" >/dev/null 2>&1; then
      echo "  $name: pin ${commit:0:12} is still fetchable — a real bootstrap would check it out"
    else
      echo "  $name: pin ${commit:0:12} is NOT fetchable — the lock names a commit the remote no longer has" >&2
      return 1
    fi
    return 0
  fi

  if [ "$MODE" = "offline" ]; then
    echo "  $name: tree is at ${current:0:12}, pin is ${commit:0:12}, and --offline forbids fetching" >&2
    return 1
  fi

  MOVED="$MOVED$name "
  echo "  $name: fetching ${commit:0:12}"
  allow_long_paths "$path"
  git -C "$path" fetch --depth 1 origin "$commit"
  git -C "$path" checkout -q FETCH_HEAD
  AT_PIN="$AT_PIN$name "
}

# The lock names the upstream `OpenMAIC`; its directory is `patches/openmaic`.
# On Windows those are one directory and on Linux two, so a literal `patches/$name`
# finds nothing here and the patch silently never applies — the failure looks like a
# clean bootstrap. Resolve the directory without caring about case.
patch_dir() {
  local name="$1" match
  if [ -d "patches/$name" ]; then
    printf 'patches/%s\n' "$name"
    return 0
  fi
  match="$(find patches -mindepth 1 -maxdepth 1 -type d -iname "$name" 2>/dev/null | head -n 1)"
  [ -n "$match" ] || return 1
  printf '%s\n' "$match"
}

patch_one() {
  local name="$1" dir
  PATCH_FILES=0
  dir="$(patch_dir "$name")" || return 0
  shopt -s nullglob
  local patches=("$dir"/*.patch)
  shopt -u nullglob
  [ ${#patches[@]} -gt 0 ] || return 0
  PATCH_FILES=${#patches[@]}

  # `git -C dir apply <path>` resolves the path inside dir, so the patch files
  # have to be named absolutely or none of them is ever found.
  for patch in "${patches[@]}"; do
    local target="upstream/$name"
    if git -C "$target" apply --reverse --check "$ROOT/$patch" >/dev/null 2>&1; then
      echo "  $name: $(basename "$patch") already applied"
      continue
    fi
    if ! git -C "$target" apply --check "$ROOT/$patch" >/dev/null 2>&1; then
      echo "  $name: $(basename "$patch") does NOT apply — the upstream commit moved" >&2
      return 1
    fi
    if [ "$MODE" = "check" ]; then
      echo "  $name: $(basename "$patch") applies cleanly"
      continue
    fi
    git -C "$target" apply "$ROOT/$patch"
    echo "  $name: applied $(basename "$patch")"
  done
}

echo "atheniq-evo bootstrap ($MODE)"
while IFS=$'\t' read -r name path repo commit _patched; do
  [ -n "$name" ] || continue
  fetch_one "$name" "$path" "$repo" "$commit"
done <<< "$LOCK"

# What the run did, for the image's build stamp. Absent unless asked for, so a
# developer bootstrapping a checkout does not write files they did not ask for.
json_list() {
  local out="" name
  for name in $1; do out="${out:+$out,}\"$name\""; done
  printf '[%s]' "$out"
}

write_report() {
  [ -n "${BOOTSTRAP_REPORT:-}" ] || return 0
  mkdir -p "$(dirname "$BOOTSTRAP_REPORT")"
  printf '{"cloned":%s,"reused":%s,"moved":%s,"probed":%s}\n' \
    "$(json_list "$CLONED")" "$(json_list "$REUSED")" "$(json_list "$MOVED")" "$(json_list "$PROBED")" \
    > "$BOOTSTRAP_REPORT"
}

if [ "$MODE" = "fetch" ]; then
  # The image's clone stage asks for the report in this mode: it is the only
  # record of when those clones were made.
  write_report
  echo "Fetched. Run without --fetch to apply patches."
  exit 0
fi

echo "Applying integration patches"
while IFS=$'\t' read -r name _path _repo _commit patched; do
  [ -n "$name" ] || continue
  case "$AT_PIN" in
    *" $name "*)
      PATCH_FILES=0
      patch_one "$name"
      # A lock entry that says it is patched and a run that applied nothing is the
      # silent skip this whole file exists to prevent: exit non-zero instead of
      # calling the tree bootstrapped.
      if [ "$patched" = "1" ] && [ "${PATCH_FILES:-0}" -eq 0 ]; then
        echo "  $name: upstream.lock.json marks it patched, but no patch under patches/ matched it" >&2
        echo "  $name: refusing to report a bootstrap that applied nothing" >&2
        exit 1
      fi
      ;;
    *)
      echo "  $name: patches not checked — its tree is not at the pin, so a patch result would mean nothing"
      ;;
  esac
done <<< "$LOCK"

write_report

echo
echo "Next:"
echo "  cp .env.example .env      # then fill in the secrets"
echo "  npm test                  # the bridge's integration suite"
echo "  docker compose up --build # bridge + classroom + console"
