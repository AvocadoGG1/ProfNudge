# Changelog

## 0.2.5

### Changed

- The paste box says that names in your schedule, and sometimes words next to them, are looked up on Rate My Professors.
- The Track dialog says ProfNudge never sees your review. The old text said your review never leaves your browser, but it does go to Rate My Professors when you submit it.
- The privacy policy lists everything that is stored, who sees it, and what deleting your account leaves behind.

### Fixed

- Changes waiting to sync are kept, and your list no longer looks empty, when your sign-in runs out in the middle of a sync.
- Changes are kept when a web filter blocks a save with an empty "not found" page.

### Server

- One account can track up to 300 professors, and a reminder email lists up to 30. The rest follow the next day.
- Requests that are not signed in can no longer reach the database tables.
- Email-change requests are refused, since ProfNudge has no such feature.
- The Already reviewed, Skip and Unsubscribe links in new reminder emails open a working page again.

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
