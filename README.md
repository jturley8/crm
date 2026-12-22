# BoxToBox CRM

Contacts, projects, time tracking, multi-currency invoicing (USD/GBP/EUR), online payments, recurring billing, reports.
Node + SQLite, no build step. One process, one data folder.

## Quick start (hosted, about 10 minutes)
You only need a host with a **persistent disk** and a **password**. Everything else is set up inside the app.

- **Fly.io:** `fly launch --copy-config --no-deploy`, `fly volumes create crm_data --size 1`, `fly secrets set CRM_PASSWORD='a-long-password'`, `fly deploy`. (`fly.toml` is included.)
- **Render:** New → Blueprint → this repo (`render.yaml` is included; it asks for `CRM_PASSWORD`).
- **Any server with Docker:** `CRM_PASSWORD='a-long-password' docker compose up -d` (add HTTPS with the commented-out Caddy block in `docker-compose.yml`).
- **Plain Node:** `npm install` then `CRM_PASSWORD=... node server.js`.

Then open the site, sign in as `admin`, and follow the **Get set up** checklist on the dashboard:
1. **Companies**: your business name, address, logo, bank details, optional payment link.
2. **Settings → Public web address**: the https address clients use.
3. **Settings → Email (SMTP)**: pick your provider, enter the details, **Send a test email**.
4. **Settings → Online payments (Stripe)**: paste your secret key, **Test connection**, **Connect webhook automatically**.

No `.env` editing is needed. Values saved in the app win over environment variables (which still work as a fallback, e.g. for scripted deploys).
Passwords and keys saved in the app are encrypted in the database with a key stored beside it (`<data>/.secret`, or `SECRET_KEY`). **Back up the whole data folder** (including `.secret`); a restored database without its key just asks you to re-enter the secrets.
**Simple mode** (Settings, on by default for new installs) hides Quotes, Expenses, Recurring, Reports and Users from the menu. Nothing is removed.

## Look & feel
Light and dark themes, a green default accent (change it per person under Settings → Appearance), and the Figtree typeface bundled in `public/fonts` (SIL Open Font License, so nothing loads from the internet). Each company's invoice colour is set separately on the Companies page.

## Payments (Stripe)
- Card payment: save your key in Settings and click **Connect webhook automatically** (needs the public https address). Mark an invoice "sent" and share its pay link; clients see a "Pay by card or bank" button and the invoice flips to Paid automatically (idempotent on retries). Enable ACH, BACS Direct Debit and other methods in the Stripe dashboard.
- Prefer something else? Put a PayPal.me / Wise / Stripe Payment Link in **Companies → Payment link**; it appears as a button on that company's invoice page and PDF. Payments made that way are recorded by hand on the invoice.
- Every invoice also shows bank-transfer details for its currency (Companies → your company).

## Sign in with Google / Microsoft

Settings → "Sign in with Google or Microsoft". Register the app with the provider (the screen shows the redirect address and steps), paste the client ID and secret, and optionally restrict to your email domain. Buttons then appear on the login page. It only lets in people who already have a user under Users (matched by verified email); it never creates accounts. Microsoft requires your directory (tenant) ID, so only your organisation can sign in. Password login keeps working as a backup. Provider sign-in skips the app's own authenticator-code step, so require 2-step verification in Google Workspace / Microsoft 365. Sign-ins and refusals appear in the activity log.

## HTML emails

Invoices, reminders and quotes are sent as a clean branded HTML email (accent colour, your logo when the site has a public https:// address, and a "View and pay" button), with a plain-text copy always included. Turn it off per company under Companies → Email style.

## Organizations, people and guided setup

- **Contacts has two tabs: Organizations and People.** An organization (the company you work for) has its own page showing everyone at it, all their projects and invoices, and what it owes you. Typing a company name on a person finds or creates the organization; renaming an organization renames it on every person. New people at an organization start with its address, phone, country and tax ID. Existing data is grouped into organizations automatically on upgrade or import (same name in any capitalisation = same organization).
- **Guided setup** – on a fresh install the Dashboard opens a short wizard (business details, bank details, email, first client). Skip any step; "Start guided setup" on the Dashboard card reopens it.
- **Colour-coded areas** – each part of the app has its own colour in the sidebar, headings and tables, in light and dark.
- **Quick invoice** – a two-step guide (Invoices page or a client page): pick or type a client, then bill their unbilled time or one line item. It creates a draft and opens it for review.
- **Names and addresses in parts** – first/last name; street, apartment, city, state/county, ZIP/postcode. The full name and address are still stored as combined text, so invoices, PDFs and emails look the same. Existing records are split automatically (US and UK addresses are recognised).
- **Breadcrumbs** – every detail screen shows where you are (Contacts › Acme › Pat) with a link back at each level; the client-facing pages link back to the portal, and your own preview of them links back to the CRM.
- **Invoice flow** – each invoice shows where it is (Draft → Sent → Paid) and offers one clear next step: **Send invoice** on a draft (saves, then emails it, or marks it sent and copies the client link if email isn't connected), **Record payment** once sent, **Send reminder** when overdue. A summary strip shows total, paid, balance and due date; Share (client view, pay link, PDF) and More (duplicate, back to draft, void, delete) are tucked into menus; the save bar stays at the bottom of the screen. Quotes work the same way (Draft → Sent → Accepted → Invoiced): **Send quote**, then **Mark accepted**, then **Convert to invoice**. The invoice list filters with Draft / Sent / Overdue / Paid / Void buttons.
- **Safety nets** – a button or form that is clicked twice runs once; Esc closes any dialog; invoices and quotes print the organization's address when the person has none.
- **Auto-fill** – payment terms and job titles are dropdowns; vendors autocomplete and fill category, currency and client from the last expense with that vendor; client pickers show "Organization — Person".

## Moving your data to a new version

**Easiest: use the button.** Sign in as an admin, then Settings → **Move data from an older version**. Choose the old `crm.db` (from the old app's `data` folder), optionally paste the old `.secret` contents so saved email/Stripe settings carry over, and press **Preview**. You see old vs current record counts, then confirm with your password and by typing REPLACE. A safety backup of the current data is taken first and listed under Backups; any backup there has a **restore** link, so the move can be undone. Everyone signs in again afterwards (old passwords apply). Only admins can do this.

Or from the command line:

Stop the app, then from the new folder:

```
npm run import -- /path/to/old/crm/data          # the old data folder (or the old crm.db file)
npm run import -- /path/to/old/crm/data --dry-run # just show what is in it
```

It copies the database and the `.secret` key (so saved email and Stripe settings keep working), brings the structure up to date, and tells you the record counts. Everyone signs in again afterwards, with the old passwords. If the new copy already has data, it refuses unless you add `--force`, and it backs up what is there first (in `data/backups`). In Docker: `docker compose run --rm crm node scripts/import-data.js /old-data` with the old folder mounted at `/old-data`. The old copy is only read, never changed.

## Email sign-in (Google / Microsoft 365)

Settings → Email: pick **Google**, **Microsoft 365** or **Other SMTP**. For Google/Microsoft: register the app once with the provider (the screen shows the exact redirect address and steps), paste the client ID and secret, press **Sign in**. The app then sends through that account with OAuth, so no mailbox password is stored (the refresh token is encrypted like the other secrets). Google: use an **Internal** consent screen on Workspace, or the sign-in expires after 7 days. Microsoft: add the delegated `SMTP.Send` permission and allow Authenticated SMTP on the mailbox. After sign-in the app sends you a test email automatically, the card shows who it is sending as, and if a send ever fails the card shows the reason in plain English (for example "Authenticated SMTP is turned off"). **Other SMTP** (SendGrid, Postmark, Resend, Mailgun, your own server) remains available.

## Invoice Ninja-inspired extras

- **Client portal** – on a client's page, "Client portal" creates one private link showing their open and paid invoices, quotes and a statement PDF, with "View and pay" buttons. Create a new link any time (the old one stops working) or turn it off.
- **Deposits** – set a deposit on an invoice; the pay page offers "Pay deposit" or "Pay in full". The amount is always decided on the server.
- **Automatic late fees** – per company (Companies → Late fees): a percentage of the balance, added once, after N days overdue. Switch it off per invoice.
- **Terms & conditions** – shown on the pay page and PDF; optionally require clients to agree before paying online.
- **Billable expenses** – mark an expense as billable to a client, then "+ Billable expenses" on a draft invoice adds it as a line. Voiding or removing the line frees the expense again.
- **Bulk actions** – tick invoices on the Invoices list, then email them or mark them as sent. Skipped ones are listed with the reason.
- **Email alerts** – get an email when a client first opens an invoice or pays online (Companies → Email me when…).
- **Live timer** – "Start timer" in the sidebar; "Stop & save" logs a normal time entry. It survives reloads.
- **Projects board** – List / Board toggle; drag cards between Proposed, Active, On hold and Done, or use ← →.

## Email, reminders & activity
- Connect email under Settings → Email (SMTP) and every invoice gets **Email invoice** (PDF attached; a draft becomes "sent")
  and, when overdue, **Send reminder**. Mail is sent from your "send from" address under the company's name, with the company email as reply-to.
  Edit the wording per company on the Companies page. If email fails you get a clear error; nothing else is affected.
- Each invoice keeps an activity timeline: created, sent, emailed, viewed by client, payments.
- **Statement PDF** on a client lists everything outstanding (with bank details) – handy for chasing several invoices at once.
- **Duplicate** an invoice to reuse it as a new draft.

## Quotes, reminders & recurring billing
- **Quotes** (nav → Quotes): build a quote with the same line items, tax and currency rules as invoices. Email it (PDF attached) or send the link; the client opens a page and **accepts or declines** with their name. You are emailed when they answer (if SMTP is set up). **Convert to invoice** creates a draft invoice (optionally a project too) and links the two; a quote can only be converted once. Quotes expire on their "valid until" date.
- **Automatic overdue reminders**: turn on per company (Companies → *Automatic overdue reminders*) and choose the days, e.g. `3,10,20` = a reminder 3, 10 and 20 days after the due date. Needs SMTP. Sent only 8:00–18:00 in your business timezone, never more than one every 3 days, never for paid/draft/void invoices or clients without an email. Pause one invoice with the checkbox on it. Every send is in the invoice's activity timeline.
- **Recurring invoices** are anchored to the start date (31st → 28th/29th → 31st, no drift). After downtime only the 3 most recent are created. With *auto-send* on, the invoice is really emailed.
- **Business timezone** (Settings): decides what "today" means for issue dates, overdue status and reports. Set automatically from your browser on first sign-in.

## Users & groups
Sign in with an email (or username) and password. The first account is **admin** (an upgrade from the old single password keeps that password; `CRM_PASSWORD` sets this owner account's starting password; the owner can then change it in the CRM, and setting `CRM_PASSWORD` to a new value later resets it (use this if you're locked out)). Users → *Users & groups* lets administrators add people and put them in a **group**. A group sets, per area (contacts, projects, time, quotes, invoices, expenses, recurring, reports, companies, settings, backups/export, users), whether members have **no access, view only, or view & edit**. Built-in groups: Administrators (everything, fixed), Staff, Bookkeeper, Read-only; make your own as needed.
- Enforced on the server, not just hidden in the menu. Changing a person's group or password, or disabling them, signs them out immediately.
- There is always at least one active administrator; only administrators can create/edit administrators or groups, so a "user manager" can't promote themselves.
- Each invoice's activity timeline records who did what. Login is throttled per IP and per account.
- Not included (by design, to keep it simple): limiting a user to particular companies, and two-factor sign-in.

## Two-factor, sessions & activity log
- **Settings → Your account**: turn on two-factor (any authenticator app; 8 single-use recovery codes shown once), change password, see signed-in devices, "Sign out other devices".
- Codes can't be replayed; wrong codes count toward the sign-in lockout. Lost phone: an administrator uses **Users → Reset 2FA**.
- **Users → Activity log** (administrators): every change and refused attempt, sign-ins and failures — who, when, IP. Record contents and passwords are never logged. Kept 400 days.

## Leads, notes and follow-ups
- **Leads** (sidebar) is your pipeline: New, Contacted, Meeting, Proposal, Won, Lost. Use the list or the drag-and-drop board. Each lead keeps a stage history, a value, a source, a next step and private notes.
- **Won** turns the lead into a client (reusing an existing person with the same email) and organization. **Create quote** from a lead links the quote to it, and an accepted quote wins the lead.
- **Notes & follow-ups** appear on people, organizations, projects and leads. Add a note, call, email, meeting or to-do, optionally pin it, and set a follow-up date. **Follow-ups** in the sidebar and the dashboard list what is due.
- **Several emails and phones** per person and organization, each with a label (Work, Home, Accounts…).
- **Dropdown lists** (lead sources, lost reasons, job titles, expense categories, payment methods, tax labels, contact labels) are editable in Settings, or choose “+ Add new…” inside any dropdown.
- **Website enquiry form** (Settings, admin only, off by default): a public page at `/enquiry`, embeddable in an iframe. Entries arrive as new leads. Spam protection: hidden field, timing check, rate limits, duplicate suppression.
- **Email people and leads**: use **Email** on the notes card. Choose a template, edit, send. Every email the CRM sends (personal, invoices, quotes, reminders) is saved in full in the person's notes. Turn on **Send me a copy** in Settings to BCC yourself. Google and Microsoft sign-ins normally file sent mail in that account's Sent folder; a plain SMTP server may not, which is what the BCC covers.

## Email for each company
Each company can send from its own mailbox. Companies page → open a company → **Email for this company** (admin only). Choose Google or Microsoft 365 sign-in, or any SMTP server, and use "Send a test email". Invoices, quotes, reminders, personal emails, the "Send me a copy" BCC and owner notifications for that company all go through its own mailbox, as its own address, and land in that mailbox's own Sent folder. A company without its own mailbox uses the shared connection in Settings → Email & payments. If a company's own mailbox breaks, its mail is not re-routed through another company's account; it fails with a plain explanation. Each Google or Microsoft app needs this site's redirect address registered (shown on the card). Saved passwords and tokens are encrypted and never sent back to the browser.

## Calendar feeds
Settings → General → Calendar feeds (admin only, all off by default). Every company gets its own private link, plus an "Everything" link. Subscribe each one in Google, Apple or Outlook, to a different calendar if you like. A feed shows that company's follow-ups, lead next steps, invoice due dates and quote expiry dates as read-only all-day items, refreshed about hourly. Anyone with a link can see those items; "New link" replaces it. Your site must be on a public https address for Google and Outlook to reach it.

## Assistant (optional, uses the Claude API)
Ask questions in plain English ("Who owes me money?", "What unbilled time do I have?") and get email drafts, from the **✦ Assistant** button at the top right. It is off until you add an Anthropic API key:

    fly secrets set ANTHROPIC_API_KEY=sk-ant-… -a jturley8-crm

- **Read-only.** Its tools call the CRM's own API as the person asking, so the normal permissions apply. It never sends, changes or deletes anything; emails come back as drafts you review and send. Payment, portal and unsubscribe links are never passed to the model.
- **Costs** are billed by Anthropic per use, separately from any Claude subscription. Settings → General → Assistant sets the model, a monthly token limit (default 2,000,000) and who can use it (administrators only by default), and shows this month's usage. Every question is in the activity log.
- Tests and QA use a stand-in API (`qa/mock_claude.py`, `ANTHROPIC_BASE_URL`), so no key is needed to develop.

## Version
The version and build number are in the bottom-left of the sidebar; click them for more (Settings → General → About: version, build and date, Node version, uptime, and for admins the data folder, database size and web address, with a Copy button for support). They come from `version.json`, which is bumped with each release.

## Names
Every person (contacts, leads, staff users and the website form) is entered as a first name and a last name; the full name is built from them. Emails greet people by first name, so "Mary Ann Smith" is greeted as "Mary Ann". Older records with one name are split automatically on upgrade (the last word becomes the last name), so check any with a multi-part surname.

## Settings tabs
Settings is split into tabs: General, Business defaults, Email & payments, Website form (admins) and Data & backups. The tab you pick is kept in the address, so refreshing or bookmarking returns to it. A small amber dot on a tab means something needs attention (email not connected, or a Drive backup failed).

## Company pages
Each company has four tabs: Details (business details, logo, invoice colour), Invoicing (numbering, tax, terms, late fees), Payments (bank details, payment link) and Email (its own mailbox, templates, style, reminders and alerts). One Save button saves every tab. The tab is kept in the address, e.g. `#/company/2/email`.

## Google Drive backups
Settings → Data & backups → **Google Drive backups** (admin only). Each target connects to its own Google account and gets one backup a day, plus a **Back up now** button.
- **Everything** sends a full copy of the database (`crm-full-<date>.db`) to your own Drive.
- **Each company** can send a readable JSON export (`<company>-<date>.json`) of only its own clients, projects, time, invoices, quotes, expenses, leads and notes to that company's Drive. Notes that belong only to an organization are left out. Logos and calendar links are not included.
- Files go into a folder called "CRM Backups". The CRM uses the narrow `drive.file` permission, so it can only see files it created. The newest copies are kept (the "Snapshots to keep" setting) and older ones it made are moved to Drive's trash.
- Create a Google Cloud OAuth client (Web application), turn on the Google Drive API, and add the redirect address shown in the card. Use an Internal consent screen for a Workspace, or publish an External one so sign-in does not expire after 7 days. One Google app can be reused for several targets.
- **When a backup stops working:** the dashboard shows it to people with data access, and the CRM emails your company's address, at most once a day until it works. One missed connection to Google is retried first.
- **Deploys and emails:** a deploy waits up to 25 seconds for an email in progress. If the server is ever cut off mid-send, the invoice is flagged for you to check rather than sent twice.
- **Restore:** download the `.db` from Drive and use Settings → "Move data from an older version". Keep the `.secret` file from your data folder too, since saved passwords can't be read without it. Company JSON files are for reading and moving data; there is no one-click restore for them.
- A failed backup is retried about 6 hours later, and the last result shows on each row.

## Tests
`npm test` runs ~75 automated checks against a throw-away database and a fake SMTP server: money/rounding, timezone, validation, payments and status logic, the Stripe webhook (forged and replayed), quotes, reminders, recurring, CSV/PDF exports, backups and security headers. Run it after any change.

## Expenses & reports
Log expenses per company (category, currency) on the Expenses page. Reports show payments received, expenses and net per currency (cash basis),
revenue by client, receivables ageing and tax collected. Everything exports to CSV.

## Look & feel
Settings → Appearance: light, dark or match-system, plus accent colour (saved per browser; the sidebar button cycles themes).
Each company has its own **invoice colour** (Companies page) used on its invoice page, PDF and statements. Press `/` to search.

## Companies (multi-company)
- Companies page: add each business you invoice from. Each has its own logo, address, tax/VAT number, bank details per currency,
  tax defaults, payment terms and invoice numbering (e.g. `BTB-2001`, `TC-100`), so numbers never collide.
- Every client belongs to one company; invoices are issued from it. The logo, name, address and bank details on the client's invoice
  page and PDF come from that company. Logos are stored in the database, so backups include them.
  Any PNG, JPG, WebP or SVG works (SVGs without a size are handled). Logos are resized automatically to fit under 1.5 MB; HEIC, PDF and AI/EPS files must be exported to PNG/JPG first.
- The switcher at the top of the sidebar filters clients, projects, time, invoices, dashboard and reports to one company, or all.

## Currency & dates
- Each client has currency, date format (MM/DD/YYYY or DD/MM/YYYY), country, default hourly rate and payment terms.
- Settings holds system defaults (country, currency, date format, hourly rate) used for new clients. Rate cascade: time entry → project → client → system default.
- Invoices are issued in the client's currency. Each invoice stamps an exchange rate to your base currency (Settings) for reports only.
- Tax (VAT / sales tax) defaults by client country and is editable per invoice.

## Data
- Backups: automatic daily SQLite snapshot (newest 30 kept) in `DATA_DIR/backups`; Settings → Back up now / download.
  Copy them off the server regularly (or set BACKUP_DIR to a synced folder).
  Restore: stop the app, replace `DATA_DIR/crm.db` with a snapshot (delete crm.db-wal / crm.db-shm), start the app.
- Export: Settings → CSV for contacts, projects, time, invoices, invoice lines, payments, activities. Invoice PDFs from each invoice.

## Look and feel (build 2)
- Sidebar grouped into Work / Money / Manage, with live badges (follow-ups due or late, overdue invoices).
- Page headers carry a one-line summary; Contacts and Organizations show colour avatars; table headers stay in view while scrolling.
- Dashboard greets you and summarises what needs attention; the setup guide sits below the money cards.
- **+ New** menu in the sidebar (or press `N`) adds a contact, lead, project, time entry, invoice or expense from anywhere.

## Products & services (build 4)
Money → **Products & services** is the price list: name, type (service or product), unit, price and notes. Items appear as suggestions when you type invoice and quote lines; switch one off to keep it but stop suggesting it. The ★ on an invoice line still saves to this list. Settings → Business defaults links to it.

## Invoice search, reports and sent emails (build 5)
- **Invoices** has a search box (number, client, notes and line items) plus filters for company, currency, issue dates and total, with billed / paid / owing totals per currency. **Export CSV** follows whatever is shown and adds a line-items column.
- **Reports** has a new *Sales by product & service* table for the chosen year.
- **Sent emails** (sidebar, under Work) lists every email the CRM has sent, newest first, with search. Each is also kept in the person's or lead's notes; open any invoice and use *See every email sent to this client*. Global search now also finds quotes, expenses and products.

## Notes on each line (build 6)
Every invoice and quote line has an optional notes box under its description (what was done, dates, references). It shows in smaller grey text under the item on the client's page and in the PDF, carries over when a quote becomes an invoice or an invoice is duplicated, and is included in the invoice CSV export. Private notes stay separate and are never shown to clients.

## Build 7: import, files, credit notes, duplicates, tags and more
- **CSV import** (Settings → Data & backups) for contacts, leads and expenses: pick a file, match columns, preview with a dry run, then import. Duplicates are skipped (same email, same name and company, or same date, vendor and amount).
- **File attachments** on people, organizations, leads, projects, invoices, quotes and expenses. Up to 15 MB each and 50 per record, stored inside the database so backups include them. Tick *Email* on a file to attach it to invoice and quote emails.
- **Credit notes and refunds.** On a sent or paid invoice choose More → *Issue credit note* (one amount or per line). Credits reduce the balance and the reports. If the client has already paid, record the refund against the credit note. Numbers use their own prefix (Companies → Numbering).
- **Duplicates.** Contacts → *Find duplicates* groups people with the same email, phone or name. Pick the one to keep and merge: invoices, projects, notes, files and extra emails and phones move across, and tags and blank fields are combined. Merging cannot be undone.
- **Tags and custom fields.** Tags are free text on people and leads, with a filter on Contacts and Leads. Settings → Business defaults → *Tags and custom fields* adds your own text, number or date boxes to every person and lead form. Hiding a field does not delete what was saved.
- **Search and filters** on Projects (search, status, unbilled time) and Time (search, project, billed, dates).
- **Quote plans.** Converting a quote can make one invoice, a deposit plus balance, or equal instalments. Each is a separate draft invoice dated on its schedule, so you decide when to send it; the amounts always add up to the quote. Settings → *When a client accepts a quote* can create the draft invoice(s) automatically. Clients already accept online with their name, date and an optional comment.
- **Mileage.** Add an expense with a distance and rate; the amount is calculated. The default rate and unit (miles or km) are in Settings.
- **Rates.** The hourly rate cascades time entry, then project, then client, then the system default, so a project can override the client's rate.
- **Email sender.** Each company can set a sender name and a reply-to address (Companies → Business details).
- **Read-only API key** (Settings → Data & backups, administrators only): send `Authorization: Bearer <key>` to GET clients, projects, invoices, expenses and reports. It cannot write or see settings, users or backups. The key is shown once and only a hash is kept.
- **Log retention.** The activity log keeps 400 days by default; change it in Settings.
- **Backups** run automatically on start and then daily (keeps the number set in Settings), and can go to Google Drive.

## Phone numbers and countries (build 8)
Phone numbers are tidied as you type and saved in international format (`+1 415 555 2671`, `+44 7911 123456`, extensions as `ext. 22`), using the person's country, or your default country, to read local numbers. A number that looks incomplete is highlighted but still saved as typed. This applies to people, organizations, leads, extra phone numbers, the public enquiry form and CSV import, and numbers already saved are tidied once on upgrade. Phone numbers are tap-to-call links. Country is now a full list (United States and United Kingdom first); US and UK still set the currency, date format and tax defaults, other countries use your system defaults. Imports accept names or codes (`Germany`, `DE`, `UK`).

### Before real data goes in
Run it once on your real host first: Docker with HTTPS, your real mail account, Stripe keys and Google/Microsoft sign-in, then send yourself a test invoice and pay it.

## Views (build 9)
Every list page has a **View** switcher right after the page title, and remembers your choice per page (in the browser).

| Page | Views |
|---|---|
| Contacts (people and organizations) | List, Cards |
| Projects | List, Board (drag between columns), Cards |
| Invoices | List, Cards, Board (Draft, Sent, Overdue, Paid) |
| Quotes | List, Cards, Board (Draft, Sent, Accepted, Declined) |
| Time | List, Cards, Week (timesheet grid: type hours per project per day) |
| Expenses | List, Cards, Categories (totals and share per category, by currency and period) |
| Follow-ups | List, Calendar (month view) |
| Products & services | List, Cards |

Lists have sortable columns (click a heading; click again to reverse, a third time to restore) and a **Columns** chooser on wide tables. On a phone, Cards is the default where it exists. Boards for invoices and quotes are read-only: open an item to change its status. In the Week grid a box is read-only when that day has several entries or is already billed.
The code is `public/views.js`; it re-presents what each screen rendered, so List and Cards always show the same data.

### Account menu in the header (build 9)
Your name at the top right opens a menu: **Your account** (password, two-factor sign-in, signed-in devices), **Users & groups** (admins), **Settings**, theme (Light, Dark, Auto), **Sign out** and the version. The sidebar footer (name, theme, sign out) is gone; Companies and Settings stay in the sidebar. The old "Your account" card in Settings now just links to the new page.

## Code layout
`server.js` is a short loader. The server itself lives in `lib/` (shared building blocks) and `routes/` (one file per area), loaded in a fixed order that is also the order routes are registered, so keep that order when adding files.

- `lib/integrations.js`: secrets at rest, email transports, Stripe, the public address (`cfg` holds run-time state)
- `lib/helpers.js`: dates in the business timezone, money, validators
- `lib/auth.js`: users, groups, two-factor, sessions, API key, and `RULES` (which permission each API path needs; deny by default, first match wins)
- `lib/reportbuilder.js`, `lib/carddav.js`, `lib/invoicelayout.js`: invoice reports, phone sync, invoice layouts
- `routes/`: middleware, session (sign-in), public (client pages), invoices, records (people, organizations, projects, time), notes, leads, lists, reports, companies, admin (settings, users, integrations), billing, data (backups, restore, export), documents (PDFs, credit notes), email, quotes, tools (search, CSV import, files)

Each module is `module.exports = ctx => { … }`: it takes the names it needs from `ctx` and adds its own at the end. A name from a module that loads later is read as `ctx.name` inside a function, never while loading.

## Licence

Copyright © 2026 BoxToBox.tech. All rights reserved. See [LICENSE](LICENSE): the code may be visible, but it is not licensed for use, copying or resale.
