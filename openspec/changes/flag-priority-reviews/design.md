## Context

The board classifies workflow sections before choosing the lead for each sequence or branch family. Both board layouts render the whole group as context, and Needs Review collapses the steps that do not need a review from the current user.

## Goals / Non-Goals

Keep priority shared per change, preserve review eligibility and sequence order, and give both layouts the same behavior. Gerrit remains responsible for authorizing hashtag writes.

## Decisions

- Reuse the hashtag action and dashboard cache refresh so Gerrit supplies the confirmed value.
- Compute promoted cards from the tab's filtered candidates. Keep the existing sequence anchors and replace moved member rows with links. This preserves step numbers and context, including family branches that belong to a sequence.
- Use one shared Priority only filter. A separate context section opens on demand when the filter hides the original sequence. The original tab rules still determine which sequence steps collapse.
- Keep the existing tab counts. Report individual priority matches in the filtered summary.

## Risks / Trade-offs

Promotion adds an independent card to a page that may still have a sequence card. Cross-links and the original step label identify both views. Keep ordinary tab membership and context rules so promotion cannot expose an ineligible or private change.
