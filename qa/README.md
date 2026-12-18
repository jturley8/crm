# Automation: check, release, iterate

| Command | What it does |
|---|---|
| `npm run lint` | Lints the browser scripts together and the server files. |
| `npm test` | 207 unit and API tests. |
| `npm run qa` | Boots a fresh server on a throwaway database, seeds it, then in a real browser crawls every screen, clicks every button, tries each view and the account menu. Fails on any error. Needs `pip install playwright && playwright install chromium`. `QA_SHARD=2/4 npm run qa` runs one of four groups on its own fresh server; CI runs all four at once. |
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

## Going further: everything that runs by itself

| What | File | Needs |
|---|---|---|
| Phone alerts on deploys and failures | `.github/actions/notify` | Secret `NTFY_TOPIC` (and the free ntfy app, subscribed to that topic) |
| Auto-merge when CI is green | `automerge.yml` | Repo setting "Allow auto-merge", branch rule requiring the `check` job, then label a PR `automerge` |
| A temporary copy of the app per PR | `preview.yml` | Secrets `FLY_API_TOKEN_ORG` (`fly tokens create org`) and `PREVIEW_PASSWORD` |
| Nightly check of staging | `nightly-staging.yml`, `qa/staging_smoke.py` | Variable `STAGING_URL`, secret `STAGING_PASSWORD` (the staging admin password) |
| Weekly dependency updates | `dependabot.yml` | Nothing. Dependabot PRs run CI like any other |
| Production on Fly.io | `deploy-production.yml`, `fly.production.toml` | See below |

Every workflow skips itself quietly until its secret or variable exists.

### Production (one-time setup)
1. `fly apps create jturley8-crm` (change `app` in `fly.production.toml` if taken).
2. `fly volumes create crm_data --size 3 --region lax --app jturley8-crm`
3. `fly secrets set CRM_PASSWORD='a-different-long-password' --app jturley8-crm`
4. Keep 30 days of automatic volume snapshots: `fly volumes list --app jturley8-crm`, then `fly volumes update <volume-id> --snapshot-retention 30`.
5. `fly tokens create deploy --app jturley8-crm` and save it as secret `FLY_API_TOKEN_PROD`.
6. In GitHub: Settings → Environments → New environment `production` → tick "Required reviewers" and add yourself. This is the approval button.
7. Release: GitHub → Actions → "Deploy production" → Run workflow (branch `main`). It deploys, checks `/healthz` and notifies you. Starting it by hand is the approval; on a paid GitHub plan you can also add required reviewers to the `production` environment.
8. Roll back: Actions → "Deploy production" → run it on an older `build-N` tag.

Before real data goes in: restore a backup once on staging, and sign up for a free uptime monitor (UptimeRobot, Better Stack) pointed at `https://<app>.fly.dev/healthz`.
