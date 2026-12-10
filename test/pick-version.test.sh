#!/usr/bin/env bash
# Exercise the version picker in an isolated Git repository.
set -euo pipefail

script=$(cd "$(dirname "$0")/.." && pwd)/scripts/pick-version.sh
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cd "$work"
git init -q
git config user.email test@example.com
git config user.name test
echo '{"version":"0.1.0"}' > package.json
git add package.json
git commit -qm init

expect() {
  local name=$1 want=$2 mode=$3 got
  shift 3
  got=$(env "$@" "$script" "$mode")
  if [ "$got" != "$want" ]; then
    printf 'FAIL %s\n  want:\n%s\n  got:\n%s\n' "$name" "$want" "$got" >&2
    exit 1
  fi
  echo "ok   $name"
}

expect 'stable without tags uses package.json' $'version=0.1.0\ntag=v0.1.0\ndraft=false' stable

git tag v0.1.0
git tag v0.1.2
git tag v0.1.10
git tag v0.1.11-rc1
git tag vnext
expect 'retrying the tagged commit reuses its stable version' \
  $'version=0.1.10\ntag=v0.1.10\ndraft=false' stable

git commit -qm next --allow-empty
expect 'stable version bumps the latest patch using numeric sort' \
  $'version=0.1.11\ntag=v0.1.11\ndraft=false' stable

echo '{"version":"0.2.0"}' > package.json
expect 'a newer package version takes precedence' $'version=0.2.0\ntag=v0.2.0\ndraft=false' stable

git tag v0.2.0
git commit -qam bump
expect 'stable version bumps when package.json equals a previous tag' \
  $'version=0.2.1\ntag=v0.2.1\ndraft=false' stable

expect 'tag push uses the exact tag' \
  $'version=1.2.3\ntag=v1.2.3\ndraft=false' tag GITHUB_REF_NAME=v1.2.3
if GITHUB_REF_NAME=vnext "$script" tag >/dev/null 2>&1; then
  echo 'FAIL invalid release tag' >&2
  exit 1
fi
echo 'ok   tag push rejects an invalid release version'

expect 'manual run on main uses a draft tag' \
  $'version=0.2.0\ntag=manual-7\ndraft=true' draft GITHUB_REF_NAME=main GITHUB_RUN_NUMBER=7

echo 'pick-version: all cases passed'
