## Why

Authors and reviewers need a shared way to identify urgent changes. Sequence cards must still show the order in which reviewers should read their changes.

## What Changes

- Add a subject flag to set or clear the Gerrit `priority` hashtag on any displayed review.
- Put eligible flagged reviews in a Priority section and add a Priority only filter.
- Give each flagged sequence review its own card. Keep a link to it in the original sequence.

## Capabilities

### New Capabilities

- `review-priority` defines shared priority, board placement, and access to sequence context.

### Modified Capabilities

None.

## Impact

The dashboard, compact ledger, and View menu use the existing Gerrit hashtag action and refresh path.
