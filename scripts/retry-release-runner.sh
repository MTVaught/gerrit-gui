#!/usr/bin/env bash
set -euo pipefail

: "${GH_REPO:?}" "${RELEASE_RUN_ID:?}"
repo="repos/$GH_REPO"
run="$repo/actions/runs/$RELEASE_RUN_ID"

if [ "$(gh api "$run" --jq '.status == "completed" and .run_attempt == 1')" != true ]; then
  echo 'Release already has a retry or is still running.'
  exit 0
fi

job=$(gh api "$run/attempts/1/jobs" --jq '
  [.jobs[] | select(.name == "build / build (macos-latest, mac)" and
    .conclusion == "cancelled" and (.runner_id // 0) == 0 and (.steps | length) == 0)]
  | .[0].id // empty')
if [ -z "$job" ]; then
  echo 'No cancelled macOS job without an assigned runner.'
  exit 0
fi

capacity_error=$(gh api "$repo/check-runs/$job/annotations" --jq '
  any(.[]; .annotation_level == "failure" and
    (.message | contains("The job was not acquired by Runner of type hosted")))')
if [ "$capacity_error" != true ]; then
  echo 'No hosted runner allocation error. Leaving the release for diagnosis.'
  exit 0
fi

gh api --method POST "$repo/actions/jobs/$job/rerun" >/dev/null
echo "Queued one retry for macOS job $job and its dependent release job."
