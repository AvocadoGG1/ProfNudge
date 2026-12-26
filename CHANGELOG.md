# Changelog

## 0.2.4

Everything since 0.2.3 (the last Chrome Web Store release).

### Added

- The popup shows when reminder emails are paused and has a button to turn them back on (#18).
- "None of these" choice when a pasted name matches several professors (#16).

### Fixed

- A change is kept and retried when a school web filter or proxy blocks the save, instead of being dropped as if the server had refused it.
- Filling part of the review form no longer clears a comment, or the Online course box, already set on Rate My Professors (#22).
- Course codes match with or without a space (COMP110 and COMP 110), and deselected tags are cleared from the form (#15).
- The review panel says "marked as reviewed" only when the reminder was actually updated (#26).
- Pasted schedule tables take each course code from the instructor's own row, not a nearby row or room number (#23).
- Refreshing the professor list keeps the saved copy if the refresh fails (#16).
- The Track button on professor pages stays in step with changes made in the popup or by sync (#17).
- Signing in or switching accounts shows the right list right away, and signed-out edits stay with the account that owns the list (#20, #25).
- A rejected term date is put back instead of being sent again (#21).
- Course codes are removed when sync removes their professor (#24).
- Popup updates are no longer missed, buttons ignore double clicks, errors are readable in dark mode, and Undo gets keyboard focus (#19).
