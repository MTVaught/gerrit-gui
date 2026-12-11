# review-preferences Specification

## Purpose

Keep review window preferences under application control and apply valid edits automatically without changing Gerrit account diff preferences.

## Requirements

### Requirement: Application-owned review preferences

The application SHALL own Context, Fit to screen, Diff width, Tab width, Font size, Show tabs, Show trailing whitespace, Syntax highlighting, Automatically mark viewed files reviewed, Ignore Whitespace, and Diff theme. Opening a review, opening preferences, or changing these values SHALL NOT read or write Gerrit account diff preferences. Gerrit account preference changes SHALL NOT change application preferences.

#### Scenario: Gerrit settings differ

- **GIVEN** application preferences differ from the user's Gerrit account diff preferences
- **WHEN** the user opens a review and Diff Preferences
- **THEN** the application uses its local preferences
- **AND** no request reads or writes Gerrit account diff preferences

#### Scenario: Edit every preference

- **WHEN** the user changes each supported preference to a valid value
- **THEN** no request reads or writes Gerrit account diff preferences
- **AND** Gerrit's account diff preferences remain unchanged

#### Scenario: Local preferences in a read-only review

- **WHEN** the user changes a valid preference while Gerrit writes are unavailable or the review is read-only
- **THEN** the application applies and persists the preference locally
- **AND** review comments, votes, and reviewed-file writes retain their existing permission checks

### Requirement: Automatic application and dismissal

Each valid preference edit SHALL apply to the current review and start local persistence without a separate submit action. Diff Preferences SHALL stay open after edits, provide Close, omit Save and Cancel, and explain that changes apply automatically in this application. Close and Escape SHALL dismiss the dialog, restore focus to its opener, and retain successful changes.

#### Scenario: Make successive edits

- **WHEN** the user changes Context, Font size, and Ignore Whitespace
- **THEN** each valid edit updates the review without closing Diff Preferences
- **AND** the latest values persist without Save

#### Scenario: Close or press Escape

- **WHEN** the user makes valid edits and dismisses Diff Preferences with Close or Escape
- **THEN** applied changes remain active
- **AND** focus returns to the control that opened Diff Preferences
- **AND** reopening the dialog shows the saved values

#### Scenario: Preserve review work

- **GIVEN** a review has a selected file, comparison, code position, and comment draft
- **WHEN** the user changes a preference
- **THEN** the selected file, comparison, and comment draft remain intact
- **AND** the code position stays on the same source location where the changed layout permits
- **AND** the complete file remains loaded when Context limits visible lines

### Requirement: Validate number edits before application

Diff width SHALL accept integers from 20 through 1000, Tab width from 1 through 16, and Font size from 8 through 32. Empty, fractional, nonnumeric, and out-of-range entries SHALL NOT apply or persist. Invalid entries SHALL have accessible validation feedback. Fit to screen SHALL disable Diff width while retaining its saved value.

#### Scenario: Edit through a temporary invalid value

- **GIVEN** Font size is 13
- **WHEN** the user clears the field or enters an invalid value
- **THEN** the review and saved Font size remain 13
- **AND** the field identifies the invalid entry
- **WHEN** the user enters 16
- **THEN** the review and saved Font size become 16 without a submit action

#### Scenario: Retain a fixed width

- **GIVEN** Diff width is 120
- **WHEN** the user enables Fit to screen
- **THEN** Diff width becomes disabled and retains 120
- **WHEN** the user disables Fit to screen
- **THEN** the review uses the saved width of 120

#### Scenario: Dismiss an invalid entry

- **WHEN** the user dismisses Diff Preferences with an invalid number entry
- **THEN** the last valid applied value remains active and persisted
- **AND** reopening shows that valid value

### Requirement: Preserve local preferences across sessions

Desktop and browser mode SHALL retain valid application preferences across review reopening and application restart or page reload. Existing valid local preferences and the saved Diff theme SHALL remain in use. Missing or invalid fields SHALL use application defaults. The application SHALL NOT import Gerrit preferences or use a previous Gerrit sync marker to select values.

#### Scenario: Preserve an existing installation

- **GIVEN** valid local review preferences, a saved Diff theme, and a legacy Gerrit sync marker exist
- **WHEN** the updated application starts
- **THEN** the application retains the local preferences and saved theme
- **AND** the sync marker has no effect

#### Scenario: Start without valid local preferences

- **WHEN** local preferences are absent, unreadable, or contain invalid fields
- **THEN** the application uses defaults for affected fields without importing Gerrit settings
- **AND** Context defaults to Whole file and Automatically mark viewed files reviewed defaults to off

#### Scenario: Reopen after automatic persistence

- **WHEN** a valid preference edit succeeds and the user opens another review, reloads browser mode, or restarts desktop mode
- **THEN** the application uses the persisted value

### Requirement: Recover from local persistence failures

A failed preference write SHALL produce an accessible error and retain the last confirmed value for the affected preference. Other successful edits SHALL remain applied. The user SHALL be able to change the control again to retry without Save. Rapid edits and late write results SHALL NOT replace a newer successful choice with an older value.

#### Scenario: A local write fails

- **GIVEN** Font size is 13 and a Context edit has succeeded
- **WHEN** the user changes Font size to 16 and local persistence fails
- **THEN** Font size remains 13 and the failure is shown
- **AND** the Context edit remains applied
- **WHEN** the user selects 16 again and local persistence succeeds
- **THEN** Font size becomes 16 and its error clears

#### Scenario: Rapid edits keep the latest choice

- **WHEN** the user makes several valid edits before an earlier asynchronous write finishes
- **THEN** the latest successful value remains active and persisted
- **AND** a late result cannot restore an older choice or discard an edit to another field

### Requirement: Whitespace filtering via Gerrit server diff

The review SHALL request diffs from Gerrit's `/diff` endpoint with `context=ALL`, `intraline=true`, and the selected `whitespace` policy (`IGNORE_NONE`, `IGNORE_TRAILING`, `IGNORE_LEADING_AND_TRAILING`, or `IGNORE_ALL`), and render Gerrit's returned chunks, `common` whitespace-ignored regions, and `edit_a`/`edit_b` intraline highlights directly. Diff responses SHALL be cached per `(comparison, path, whitespace)` so revisiting a file or whitespace policy does not issue another diff request, and changing `Ignore Whitespace` on an open file SHALL update the editor in place without losing scroll position or drafts.

#### Scenario: A block gains one leading tab

- **GIVEN** every line in a code block gains one leading tab
- **WHEN** the user selects All or Leading and trailing
- **THEN** the review requests and caches Gerrit's diff for that whitespace policy
- **AND** Gerrit's `common` lines have no diff highlight while preserving each side's original indentation
- **WHEN** the user selects None or Trailing
- **THEN** the leading tab changes have diff highlights
- **AND** switching back to an already-fetched whitespace policy reuses the cached diff without another request

#### Scenario: A loop wraps an existing block

- **GIVEN** a new loop header and closing brace surround four existing statements
- **AND** the statements gain one leading tab
- **AND** a separate edit changes a value from 2 to 3
- **WHEN** the user selects All or Leading and trailing
- **THEN** the new loop header, closing brace, and value edit have diff highlights with Gerrit's intraline highlights
- **AND** the four statements have no diff highlight

### Requirement: Preserve source locations and Gerrit diff parity

Whitespace filtering SHALL preserve displayed source text and source line and column locations. It SHALL use Gerrit's server-computed line chunks and intraline spans (`edit_a`/`edit_b`) directly rather than recomputing diffs locally. Rebase highlights SHALL retain their Gerrit classification and cover only non-common edits visible under the selected whitespace policy.

#### Scenario: An indented statement also changes a name

- **GIVEN** a statement gains a leading tab and changes an identifier
- **WHEN** the user selects All or Leading and trailing
- **THEN** the identifier edit remains highlighted at its actual source location
- **AND** the displayed text retains the original indentation on each side

#### Scenario: Repeated code occurs beyond an unchanged line

- **GIVEN** a removed statement and an identical inserted statement have an unchanged Gerrit line between their chunks
- **WHEN** the review computes a whitespace-filtered comparison
- **THEN** the removal and insertion remain separate visible edits
- **AND** the comparison does not match those statements across the unchanged line

#### Scenario: Rebase and ordinary edits share a changed region

- **GIVEN** adjacent changed chunks contain ordinary edits and edits classified by Gerrit as due to rebase
- **WHEN** the user changes the whitespace policy
- **THEN** each remaining visible edit keeps its ordinary or rebase color
- **AND** a filtered whitespace-only rebase edit has no rebase highlight

### Requirement: Saved preferences update all desktop reviews

Successful application and diff preference changes SHALL update all open desktop review windows and the embedded viewer without manual reload or focus change. Updates SHALL retain each review's selected file, comparison, source position where possible, and unsaved text. Windows opened later SHALL use the latest saved values. Invalid edits and failed writes SHALL NOT broadcast a new saved value.

#### Scenario: Change font size in one review
- **WHEN** the user saves Font size 16 in one of two desktop review windows
- **THEN** both reviews use Font size 16 after the automatic update
- **AND** each retains its own selected file, comparison, source position where possible, and unsaved text

#### Scenario: Change application appearance
- **WHEN** the user changes Theme or Diff theme through an existing settings control
- **THEN** open desktop reviews apply the saved theme without closing dialogs or resetting review navigation

#### Scenario: Preference persistence fails
- **WHEN** a preference write fails in one window
- **THEN** that window reports the existing preference error
- **AND** other windows keep the last confirmed value

### Requirement: Concurrent preference edits preserve saved fields

Desktop preference and application-setting writes SHALL merge only the fields being changed with the latest saved state. Concurrent changes to different fields SHALL both survive. For the same field, the last successful write accepted by the app SHALL determine its saved value. Late read results and notifications SHALL NOT restore an older state. A failed write SHALL NOT undo another successful write.

#### Scenario: Edit different fields at once
- **WHEN** one window changes Font size while another changes Ignore Whitespace from the same starting preferences
- **THEN** both successful edits remain saved and appear in both windows

#### Scenario: Edit the same field at once
- **WHEN** two windows save different Font size values
- **THEN** both converge on the last successful value accepted by the app
- **AND** a late response to the earlier write cannot restore its older value

#### Scenario: Keep unrelated application settings
- **WHEN** the board changes the separate-window setting while a review changes Diff theme
- **THEN** both successful changes persist without either replacing the other

### Requirement: Existing desktop diff preferences survive shared storage setup

The first use of shared desktop preference storage SHALL retain valid existing local review preferences and the saved Diff theme. Setup SHALL fill missing or invalid fields with the existing application defaults and SHALL NOT replace already initialized shared values with stale renderer values. Browser-mode persistence and Gerrit account preference isolation SHALL retain their existing behavior.

#### Scenario: Upgrade an existing desktop installation
- **WHEN** an installation with Font size 15 and Show tabs enabled first initializes shared desktop review preferences
- **THEN** those valid values remain active in embedded and separate reviews and after restart
- **AND** the existing saved Diff theme remains in use

#### Scenario: A later renderer has stale local preferences
- **WHEN** shared desktop preferences already exist and another renderer loads older local preferences
- **THEN** the shared values remain authoritative and the stale values do not replace them
