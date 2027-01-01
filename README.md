<a id="readme-top"></a>

<div align="center">

<img src="extension/public/icon-128.png" alt="ProfNudge icon" width="96">

# ProfNudge

**Finish the class. Leave the review.**

[**Install from the Chrome Web Store**](https://chromewebstore.google.com/detail/profnudge/iheikcnfpflpekidkiaimcioeoandgff) · [How it works](#how-it-works) · [Privacy](#privacy) · [Report a bug](https://github.com/AvocadoGG1/ProfNudge/issues/new)

</div>

ProfNudge is an open-source browser extension that reminds you to rate your professors when the term ends, and turns the review into a one-minute job. It works with Rate My Professors at any school.

> ProfNudge is not affiliated with, endorsed by, or sponsored by Rate My Professors.

<details>
<summary>Table of contents</summary>

1. [How it works](#how-it-works)
2. [Built with](#built-with)
3. [Privacy](#privacy)
4. [Repo layout](#repo-layout)
5. [Development](#development)
6. [When RMP changes its form](#when-rmp-changes-its-form)
7. [Contributing](#contributing)
8. [License](#license)
9. [Contact](#contact)
10. [Acknowledgments](#acknowledgments)

</details>

## How it works

1. **Track:** paste your class schedule into *Add professors* in the ProfNudge popup, or click *Track* on a professor's Rate My Professors page.
2. **Get nudged:** when your term ends you get one email listing everyone you haven't reviewed yet (three emails max, then it stops).
3. **Review in a minute:** *Review now* opens the rating page. Tap scores and tags, answer a few sentence starters, hit *Fill form*. You check it and click Submit yourself.

<p align="center">
  <img src="store/screenshots/1.png" alt="Step 1: choose a term and track a professor" width="32%">
  <img src="store/screenshots/2.png" alt="Step 2: get one email when the term ends" width="32%">
  <img src="store/screenshots/3.png" alt="Step 3: fill in the review in a minute" width="32%">
</p>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Built with

[![TypeScript][ts-badge]][ts-url]
[![WXT][wxt-badge]][wxt-url]
[![Supabase][supabase-badge]][supabase-url]
[![PostgreSQL][postgres-badge]][postgres-url]
[![Resend][resend-badge]][resend-url]
[![Vitest][vitest-badge]][vitest-url]

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Privacy

The server only knows your email and which professors to remind you about. **Your review text, scores and grade are never sent to ProfNudge.** See [PRIVACY.md](PRIVACY.md).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Repo layout

```
extension/   WXT + TypeScript browser extension
supabase/    Postgres schema + Edge Functions (send-nudges, nudge-action)
SPEC.md      v1 design decisions
```

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Development

### Backend (Supabase + Resend)

1. Create a Supabase project and a Resend account.
2. From the repo root, run the deploy script. It logs in, links the project, applies migrations
   (schema + daily cron job), sets function secrets, stores the cron secret in Vault,
   deploys both Edge Functions and writes `extension/.env`:
   ```bash
   bash scripts/deploy-backend.sh <project-ref>
   ```
3. Finish the three dashboard steps the script prints: verify your Resend domain, point
   Supabase Auth's SMTP at Resend, and turn on the **Send Email** auth hook so sign-in codes go
   out through [`send-auth-email`](supabase/functions/send-auth-email/index.ts) (students type a
   code; school mail scanners would use up a magic link).
4. Host the email confirm page. Supabase serves Edge Function HTML as plain text, so the
   *Already reviewed / Skip / Unsubscribe* links open [`docs/confirm.html`](docs/confirm.html)
   instead. Enable GitHub Pages (branch `main`, folder `/docs`) and enter
   `https://<user>.github.io/<repo>/confirm.html` when the deploy script asks for the confirm page URL.

### Extension

```bash
cd extension
cp .env.example .env   # fill in Supabase URL + anon key
npm install
npm run dev            # opens Chrome with the extension loaded
npm run build          # production build in .output/chrome-mv3
npm run zip            # zip for the Chrome Web Store
```

### Chrome Web Store releases

Use the production Supabase URL and anon key in `extension/.env`. Set
`VITE_SUPPORT_URL` to your support page URL to show the **Support ProfNudge**
link in the popup. Leave it empty to hide the link.

From the repo root, with Python 3.10+ and the extension dependencies installed:

```bash
python scripts/publish_cws.py build
python scripts/publish_cws.py upload --dry-run
python scripts/publish_cws.py upload --dry-run --submit
```

Each command builds and checks the ZIP under `extension/.output/`. The dry runs
show the intended action without credentials or Store API calls.

For an actual release, bump `extension/package.json` and its lockfile to a version
higher than the current [Chrome Web Store listing][store]. The owner can create a
**Desktop app** OAuth client in Google Cloud and run
`python scripts/publish_cws.py auth --client-json <path>` for initial setup. Keep the
client JSON and credentials outside the repo. See
[`scripts/publish_cws.py`](scripts/publish_cws.py) for the credentials path and
publisher ID setup.

`python scripts/publish_cws.py status` reads Store status.
`python scripts/publish_cws.py upload` uploads a draft the owner can submit in the
Developer Dashboard. To upload and submit in one command, the owner can run
`python scripts/publish_cws.py upload --submit`. The Store publishes that
submission automatically on approval using the item's existing visibility settings.


<p align="right">(<a href="#readme-top">back to top</a>)</p>

## When RMP changes its form

All Rate My Professors selectors live in [`extension/lib/rmp.ts`](extension/lib/rmp.ts). If autofill stops working, that is the only file that should need changes.

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contributing

Pull requests are welcome. Before opening one, run these in `extension/`:

```bash
npm run compile
npm test
npm run build
```

[SPEC.md](SPEC.md) explains the design decisions. Found a bug or have an idea? [Open an issue](https://github.com/AvocadoGG1/ProfNudge/issues).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## License

Released under the MIT License. See [LICENSE](LICENSE).

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Contact

Andrew Garcia Leopold - [@AvocadoGG1](https://github.com/AvocadoGG1) - [andrewleopold.com](https://andrewleopold.com)

Project link: [github.com/AvocadoGG1/ProfNudge](https://github.com/AvocadoGG1/ProfNudge)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Acknowledgments

- [Best-README-Template](https://github.com/othneildrew/Best-README-Template)
- [Shields.io](https://shields.io)

<p align="right">(<a href="#readme-top">back to top</a>)</p>

<!-- Badge images and links -->
[ts-badge]: https://img.shields.io/badge/TypeScript-3178C6?style=for-the-badge&logo=typescript&logoColor=white
[ts-url]: https://www.typescriptlang.org/
[wxt-badge]: https://img.shields.io/badge/WXT-67D55E?style=for-the-badge&logo=wxt&logoColor=black
[wxt-url]: https://wxt.dev/
[supabase-badge]: https://img.shields.io/badge/Supabase-3FCF8E?style=for-the-badge&logo=supabase&logoColor=black
[supabase-url]: https://supabase.com/
[postgres-badge]: https://img.shields.io/badge/PostgreSQL-4169E1?style=for-the-badge&logo=postgresql&logoColor=white
[postgres-url]: https://www.postgresql.org/
[resend-badge]: https://img.shields.io/badge/Resend-555555?style=for-the-badge&logo=resend&logoColor=white
[resend-url]: https://resend.com/
[vitest-badge]: https://img.shields.io/badge/Vitest-6E9F18?style=for-the-badge&logo=vitest&logoColor=white
[vitest-url]: https://vitest.dev/

[store]: https://chromewebstore.google.com/detail/profnudge/iheikcnfpflpekidkiaimcioeoandgff
