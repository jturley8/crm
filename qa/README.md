# Automation: check, release, iterate

| Command | What it does |
|---|---|
| `npm run lint` | Lints the browser scripts together and the server files. |
| `npm test` | 207 unit and API tests. |
| `npm run qa` | Boots a fresh server on a throwaway database, seeds it, then in a real browser crawls every screen, clicks every button, tries each view and the account menu. Fails on any error. Needs `pip install playwright && playwright install chromium`. |
| `npm run check` | All three. Run this before every release. |
| `npm run release` | Runs `check`, bumps the build number, updates `CHANGELOG.md` from the commit messages, tags the commit and writes `../crm-build-N.zip`. |

GitHub runs lint, tests, QA and a Docker build on every push and pull request (`.github/workflows/ci.yml`), and again every Monday.
