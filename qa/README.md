# Automation: check, release, iterate

| Command | What it does |
|---|---|
| `npm run lint` | Lints the browser scripts together and the server files. |
| `npm test` | 207 unit and API tests. |
| `npm run qa` | Boots a fresh server on a throwaway database, seeds it, then in a real browser crawls every screen, clicks every button, tries each view and the account menu. Fails on any error. Needs `pip install playwright && playwright install chromium`. |
| `npm run check` | All three. Run this before every release. |
| `npm run release` | Runs `check`, bumps the build number, updates `CHANGELOG.md` from the commit messages, tags the commit and writes `../crm-build-N.zip`. |

GitHub runs lint, tests, QA and a Docker build on every push and pull request (`.github/workflows/ci.yml`), and again every Monday.

## Staging on Fly.io (one-time setup, about 10 minutes)
Staging is a second copy of the app with its own database and password, updated automatically each time CI passes on `main`.

1. Install flyctl (`brew install flyctl`) and run `fly auth login`.
2. In the repo folder: `fly apps create jturley8-crm-staging` (pick another name if taken, and change `app` in `fly.staging.toml`).
3. `fly volumes create crm_data --size 1 --region lax --app jturley8-crm-staging`
4. `fly secrets set CRM_PASSWORD='a-long-password' --app jturley8-crm-staging`
5. `fly tokens create deploy --app jturley8-crm-staging`, copy the token, and add it in GitHub under repo Settings → Secrets and variables → Actions as `FLY_API_TOKEN`.
6. Run the first deploy: GitHub → Actions → "Deploy staging" → Run workflow. From then on every merge to `main` that passes CI redeploys it.

Open `https://jturley8-crm-staging.fly.dev`, sign in as `admin` with that password, and try the build. Use fake data only.
