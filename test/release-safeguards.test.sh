#!/usr/bin/env bash
# Use generated artifacts and a fake gh to exercise release failure paths.
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/artifacts"
assets="$work/artifacts"
name=gerrit-review-board-1.2.3-linux-x86_64.AppImage
printf 'fixture' > "$assets/$name"
hash=$(openssl dgst -sha512 -binary "$assets/$name" | openssl base64 -A)
cat > "$assets/latest-linux.yml" <<YAML
version: 1.2.3
files:
  - url: $name
    sha512: $hash
    size: 7
path: $name
sha512: $hash
YAML
"$root/scripts/check-release-assets.sh" --exact 1.2.3 "$assets" linux
printf 'changed' > "$assets/$name"
if "$root/scripts/check-release-assets.sh" --exact 1.2.3 "$assets" linux >"$work/error" 2>&1; then
  echo 'Modified installer passed its manifest check.' >&2
  exit 1
fi
grep -F 'SHA-512 does not match' "$work/error"

cat > "$work/gh" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'release view')
    if [ "${TEST_VIEW_ERROR:-}" = true ]; then
      echo 'HTTP 502: Bad Gateway' >&2
      exit 1
    fi
    echo false ;;
  'api repos/fixture/repo/actions/runs/42')
    printf '{"status":"completed","run_attempt":%s}\n' "$TEST_ATTEMPT" | jq -r "$4" ;;
  'api repos/fixture/repo/actions/runs/42/attempts/1/jobs')
    printf '{"jobs":[{"id":13,"name":"build / build (macos-latest, mac)","conclusion":"cancelled","runner_id":%s,"steps":[]}]}\n' "$TEST_RUNNER_ID" | jq -r "$4" ;;
  'api repos/fixture/repo/check-runs/13/annotations')
    jq -nr --arg message "$TEST_ANNOTATION" "[{annotation_level:\"failure\",message:\$message}] | $4" ;;
  'api --method') printf '%s\n' "$*" >> "$TEST_MUTATIONS" ;;
  *) printf 'Unexpected gh mutation: %s\n' "$*" >> "$TEST_MUTATIONS"; exit 1 ;;
esac
MOCK
chmod +x "$work/gh"
export PATH="$work:$PATH"
export TEST_MUTATIONS="$work/mutations" GH_REPO=fixture/repo GH_TOKEN=fixture RELEASE_RUN_ID=42
touch "$TEST_MUTATIONS"

if TAG=v1.2.3 TARGET=fixture ASSETS_DIR="$assets" "$root/scripts/publish-release.sh" >"$work/error" 2>&1; then
  echo 'A published release was accepted for replacement.' >&2
  exit 1
fi
grep -F 'already published' "$work/error"
test ! -s "$TEST_MUTATIONS"

if TEST_VIEW_ERROR=true TAG=v1.2.3 TARGET=fixture ASSETS_DIR="$assets" "$root/scripts/publish-release.sh" >"$work/error" 2>&1; then
  echo 'A transient gh release view error fell through to draft creation.' >&2
  exit 1
fi
grep -F 'Failed to inspect release v1.2.3' "$work/error"
test ! -s "$TEST_MUTATIONS"

export TEST_ATTEMPT=1 TEST_RUNNER_ID=0 TEST_ANNOTATION='The job was not acquired by Runner of type hosted even after multiple attempts'
TEST_ATTEMPT=2 "$root/scripts/retry-release-runner.sh"
TEST_RUNNER_ID=37 "$root/scripts/retry-release-runner.sh"
TEST_ANNOTATION='Job was cancelled' "$root/scripts/retry-release-runner.sh"
test ! -s "$TEST_MUTATIONS"

"$root/scripts/retry-release-runner.sh"
test "$(cat "$TEST_MUTATIONS")" = 'api --method POST repos/fixture/repo/actions/jobs/13/rerun'

echo 'release safeguards: all cases passed'
