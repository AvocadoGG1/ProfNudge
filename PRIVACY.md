# ProfNudge privacy policy

_Last updated: December 2026_

ProfNudge sends you reminders to review professors you chose to track. This page lists what it collects, where it goes and how to delete it.

## What the ProfNudge server stores

- **Your email address**, to send reminders and email you sign-in codes.
- **The professors you track**: their Rate My Professors ID, name and school (all public on Rate My Professors), the term, and whether you've reviewed, skipped or are still waiting.
- **Your term end dates**, to know when to remind you.
- **How many reminders were sent** for each professor, and when the last one went out.
- **Whether you unsubscribed.**
- **Sign-in records** kept by our login provider, Supabase: when your account was created, when you signed in, and technical details such as your IP address.

## What goes to Rate My Professors

- When you search for a school or professor, your search text.
- When you paste a class schedule, up to 20 pieces of it that look like **names**, to look up your professors. ProfNudge can't always tell what is a professor's name, so this can include your own name, other capitalized words such as a course title or street, and whatever is on the same line after "Instructor:", such as a room, email address or grade. Leave out anything you don't want looked up.
- The review you submit yourself on their page.

These requests go straight from your browser to Rate My Professors, so they can see them the same way as when you use their site.

## What is never sent to ProfNudge

- Your review text, scores, tags, grade and every other answer you type into the review panel. They only fill in the form on the page.
- Your pasted schedule and course codes. Course codes, your chosen school and a copy of its professor list are saved in your browser.
- Your browsing history. ProfNudge only runs on ratemyprofessors.com pages.
- What happens on Rate My Professors pages. To notice that you submitted a rating, ProfNudge checks Rate My Professors' own response to your submission inside the page; only "this professor is reviewed" is recorded.

## Who sees it

- The ProfNudge maintainer.
- **Supabase**, which stores the data above and handles sign-in.
- **Resend**, which delivers the emails. It sees your email address and what each email says: your sign-in code, or the professors, school and term in a reminder.
- **GitHub**, which hosts the page that opens when you click Already reviewed, Skip or Unsubscribe in an email. It sees the visit, like any website.

Nothing is sold or shared for advertising.

ProfNudge's use of this data complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/policies), including the Limited Use requirements. It is used only to send the reminders you asked for and to help you fill in your review.

## Deleting your data

Click **Delete my account** in the extension popup, or open an issue at https://github.com/AvocadoGG1/ProfNudge/issues and the maintainer will delete it (the issue is public, so don't put your email address in it). Deleting your account removes the account, tracked professors, terms and settings right away. That button does not remove emails already sent, or the sign-in and delivery logs kept at Supabase and Resend, which can include your email address. Unsubscribing from emails stops all reminders immediately. You can turn them back on in the popup.
