#!/usr/bin/env bash
# Decide the version and tag a Release run publishes. Prints three lines,
# version=, tag= and draft=, that release.yml appends to GITHUB_OUTPUT.
# test/pick-version.test.sh covers every branch below and runs in CI.
#
#   tag     Use the version tag that triggered the build.
#   stable  Use package.json if it is newer than every stable tag. Otherwise,
#           bump the latest patch, or reuse its tag when retrying that commit.
#   draft   Use the package version under a manual-<run number> tag.
#
# Environment: GITHUB_REF_NAME and GITHUB_RUN_NUMBER as GitHub sets them.
# Reads package.json in the current directory and the local tags, so the
# checkout needs fetch-depth 0.
set -euo pipefail

stable_version='(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)'
pkg=$(node -p "require('./package.json').version")
draft=false
case "${1:?Specify tag, stable, or draft}" in
  tag)
    tag=${GITHUB_REF_NAME:?}
    if [[ $tag != v* ]]; then
      echo "Invalid release tag: $tag" >&2
      exit 1
    fi
    version="${tag#v}"
    ;;
  stable)
    # Newest plain X.Y.Z tag; prereleases and odd tags are ignored.
    latest=$( { git tag -l 'v*' | grep -E "^v$stable_version\$" || true; } | sed 's/^v//' | sort -V | tail -n1)
    if [ -z "$latest" ]; then
      version="$pkg"
    elif [ "$(git rev-parse "refs/tags/v$latest^{commit}")" = "$(git rev-parse HEAD)" ]; then
      version="$latest"
    elif [ "$pkg" != "$latest" ] && [ "$(printf '%s\n%s\n' "$latest" "$pkg" | sort -V | tail -n1)" = "$pkg" ]; then
      # package.json was bumped past the newest tag: honour it.
      version="$pkg"
    else
      IFS=. read -r major minor patch <<<"$latest"
      version="$major.$minor.$((patch + 1))"
    fi
    tag="v$version"
    ;;
  draft)
    version="$pkg"
    tag="manual-${GITHUB_RUN_NUMBER:?}"
    draft=true
    ;;
  *)
    echo "Unknown release mode: $1" >&2
    exit 1
    ;;
esac

if [[ ! $version =~ ^$stable_version$ ]]; then
  echo "Invalid release version: $version (expected X.Y.Z)" >&2
  exit 1
fi

echo "version=$version"
echo "tag=$tag"
echo "draft=$draft"
