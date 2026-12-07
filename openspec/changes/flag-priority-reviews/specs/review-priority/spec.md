# Spec Delta

## Purpose

Share a review's priority through Gerrit and surface priority changes on the dashboard.

## ADDED Requirements

### Requirement: Shared priority flag

The board SHALL let a signed-in user set or clear the `priority` hashtag on any review shown on any tab. The control SHALL appear next to the review subject or the member label in a grouped card. Gerrit authorization and the read-only preview SHALL still apply.

#### Scenario: A reviewer tags someone else's change

- **WHEN** a user selects the flag on a review they did not author
- **THEN** the board sends the hashtag update to Gerrit
- **AND** the flag shows the confirmed value

#### Scenario: Gerrit refuses a change

- **WHEN** Gerrit rejects the request
- **THEN** the board reports the error and keeps the previous flag state

### Requirement: Priority section

Each tab SHALL show its eligible flagged reviews as individual cards in Priority above the workflow sections. A flag SHALL apply to one Gerrit change, including when its branch is part of a family. Priority SHALL preserve tab eligibility and the selected sort.

#### Scenario: Only an eligible review moves

- **WHEN** one sequence change has priority and still needs my review
- **THEN** its card moves to Priority on Needs Review
- **AND** a priority change that has no pending review request for me cannot enter that section

### Requirement: Links between priority and sequence

The board SHALL replace each promoted sequence member's original row with a link to its Priority card. The card SHALL link back to the member's original step. The sequence SHALL preserve its order, next-review cue, and expandable context in Needs Review.

#### Scenario: Several sequence reviews have priority

- **WHEN** steps 4 and 6 are flagged and eligible
- **THEN** Priority shows two independent cards
- **AND** the sequence retains links in steps 4 and 6 and keeps the other reviews in their original positions

### Requirement: Priority only filter

The View menu SHALL provide a Priority only filter that combines with the other filters and shows only eligible flagged reviews. A flagged sequence review SHALL be able to open and close its sequence context under the filter. Context SHALL contribute no matches to the filter count.

#### Scenario: Show sequence context while filtered

- **WHEN** a user selects Show sequence on a Priority card with Priority only active
- **THEN** the sequence appears as context and focus goes to the original step
- **AND** hiding the context returns focus to the originating card
