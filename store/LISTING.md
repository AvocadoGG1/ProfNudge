# Chrome Web Store listing

Copy these into the Chrome Web Store Developer Dashboard. Upload `extension/.output/profnudge-<version>-chrome.zip` (build it with `npm run zip` in `extension/`).

## Store listing tab

**Name:** ProfNudge

**Summary** (132 characters max, taken from `description` in `extension/wxt.config.ts`):

> Reminds you to review your professors when the term ends. Works with Rate My Professors. Not affiliated with Rate My Professors.

**Category:** Education

**Language:** English

**Description:**

> You meant to review your professor. Then the term ended, and you forgot. ProfNudge fixes that.
>
> HOW IT WORKS
> 1. Track: paste your class schedule into the ProfNudge popup, choose your school, and confirm the professors and term. You can also click "Track" on a professor's Rate My Professors page.
> 2. Get nudged: when the term ends, you get one email listing every professor you haven't reviewed yet. At most 3 reminders per class, then it stops.
> 3. Review in a minute: open the rating page and the ProfNudge panel walks you through it. Tap scores and tags, finish a few sentence starters, and ProfNudge fills in the Rate My Professors form. You check it and click Submit yourself.
>
> When you submit, ProfNudge marks that professor as reviewed and stops reminding you. You can also mark one as reviewed or skip it from the email.
>
> FEATURES
> • Find professors from a pasted class schedule and track them together for one term.
> • Add someone else by searching for professors at your school.
>
> PRIVATE BY DESIGN
> • Your review text, scores, tags and grade are never sent to ProfNudge. It only fills in the form on the page.
> • Your pasted schedule is never sent to ProfNudge. Names in it, and sometimes words next to them, are looked up on Rate My Professors, straight from your browser.
> • The server stores your email, which professors you track and whether each is reviewed or skipped, your term end dates, reminders sent, and whether reminders are paused.
> • Delete your account, tracked professors and settings from the popup at any time.
>
> OPEN SOURCE
> ProfNudge is free and open source (MIT): https://github.com/AvocadoGG1/ProfNudge
>
> ProfNudge is not affiliated with, endorsed by, or sponsored by Rate My Professors.

**Icon:** `extension/public/icon-128.png`

**Screenshots** (1280×800): `store/screenshots/*.png`

**Small promo tile** (440×280): optional, not made yet.

**Official URL / Homepage:** https://github.com/AvocadoGG1/ProfNudge

**Support URL:** https://github.com/AvocadoGG1/ProfNudge/issues

## Privacy practices tab

**Single purpose:**

> Remind students to review professors they took on Rate My Professors when their term ends, and help them fill in the review form.

**Permission justifications:**

- **storage:** Saves tracked professors, term end dates and the sign-in session locally. Also saves the chosen school, cached roster and course codes for paste-in tracking.
- **Host permission `https://www.ratemyprofessors.com/*`:** Searches schools and professors for paste-in tracking, adds the Track button to professor pages, and opens the review panel on the add-rating page. It fills the rating form on request and notices when a rating is submitted so reminders stop.
- **Host permission `https://<project>.supabase.co/*`:** ProfNudge's own backend. Syncs your tracked professors and term end dates so the reminder email can be sent, and handles email sign-in.

**Remote code:** No, I am not using remote code. (All JavaScript ships in the package; the backend is called with plain API requests.)

**Data usage** — check these and nothing else:

- **Personally identifiable information:** email address (sign-in and reminders), and names in a pasted schedule, sometimes with words next to them (looked up on Rate My Professors).
- **Authentication information:** the emailed sign-in code and the sign-in session.
- **User activity:** ProfNudge watches for a click on Rate My Professors' Submit button and for its reply, and saves that the professor was reviewed.
- **Website content:** the names and IDs of professors you choose to track, retrieved from Rate My Professors.

Certify all three: not sold to third parties; not used or transferred for purposes unrelated to the single purpose; not used for creditworthiness or lending.

**Privacy policy URL:** https://github.com/AvocadoGG1/ProfNudge/blob/main/PRIVACY.md

## Distribution tab

- **Visibility:** Public (or Unlisted for a soft launch with friends first).
- **Regions:** United States to start; Rate My Professors also covers Canada and the UK.

## Before submitting

- [x] Sending domain verified in Resend (`mail.andrewleopold.com`), `MAIL_FROM` uses it, click tracking off, `EMAIL_HTML=true`.
- [ ] The confirm page that email links open (the `CONFIRM_URL` secret) loads, and its button works.
- [ ] A friend signs in with a non-Gmail address and gets the code.
- [ ] `npm run zip` from a clean build, and the zip loads with "Load unpacked" after extracting.
