const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dataDir = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'crm.db'));
// money rounding: half away from zero, computed identically in SQL, server code and the browser
const rnd = x => { x = Math.round(x * 1e6) / 1e6; return Math.sign(x) * Math.round(Math.abs(x)); };
const lineAmt = (qty, price) => rnd(qty * price);
db.function('line_amt', { deterministic: true }, (q, p) => lineAmt(q, p));
// a line after its own discount (percent wins over a fixed amount; never below zero, never on credit lines)
const lineNet = (qty, price, pct, amt) => {
  const a = lineAmt(qty, price); if (a <= 0) return a;
  const d = +pct ? rnd(a * pct / 100) : Math.round(+amt || 0);
  return a - Math.min(Math.max(d, 0), a);
};
db.function('line_net', { deterministic: true }, (q, p, dp, da) => lineNet(q, p, dp, da));
// tax on a credit note, rounded exactly as docTotals rounds it (SQLite's ROUND disagreed at x.4999999…, leaving a cent owing)
db.function('doc_tax', { deterministic: true }, (taxable, rate) => rnd(taxable * (+rate || 0) / 100));
// a document's totals from its line sum and the part of it that is taxed: whole-document discount, tax on what is left of the taxed lines
const docTotals = ({ subtotal, taxable = subtotal, discount_pct = 0, discount_amt = 0, tax_rate = 0 }) => {
  subtotal = Math.round(subtotal || 0); taxable = Math.round(taxable || 0);
  const discount = subtotal <= 0 ? 0 : Math.min(+discount_pct ? rnd(subtotal * discount_pct / 100) : Math.max(0, Math.round(+discount_amt || 0)), subtotal);
  const base = subtotal > 0 ? taxable - rnd(taxable * discount / subtotal) : taxable;
  const tax = rnd(base * (+tax_rate || 0) / 100), net = subtotal - discount;
  return { subtotal, discount, net, taxed: base, tax, total: net + tax };
};
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, expires INTEGER);

CREATE TABLE IF NOT EXISTS companies (          -- the businesses YOU invoice from
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  address TEXT DEFAULT '',
  email TEXT DEFAULT '',
  tax_id TEXT DEFAULT '',
  logo BLOB, logo_mime TEXT, logo_v INTEGER DEFAULT 0,
  invoice_prefix TEXT DEFAULT 'INV-',
  next_invoice_number INTEGER DEFAULT 1,
  default_terms_days INTEGER DEFAULT 30,
  us_tax_label TEXT DEFAULT 'Sales tax', us_tax_rate REAL DEFAULT 0,
  gb_tax_label TEXT DEFAULT 'VAT', gb_tax_rate REAL DEFAULT 20,
  bank_USD TEXT DEFAULT '', bank_GBP TEXT DEFAULT '', bank_EUR TEXT DEFAULT '',
  invoice_footer TEXT DEFAULT 'Thank you for your business.',
  accent TEXT DEFAULT '#3b6cf6',                 -- invoice colour
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER REFERENCES companies(id),   -- which of your companies serves this client
  name TEXT NOT NULL,
  company TEXT DEFAULT '',
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  address TEXT DEFAULT '',
  country TEXT DEFAULT 'US',          -- US | GB | other
  currency TEXT DEFAULT 'USD',
  locale TEXT DEFAULT 'en-US',        -- en-US = MM/DD/YYYY, en-GB = DD/MM/YYYY
  tax_id TEXT DEFAULT '',
  rate INTEGER DEFAULT 0,             -- client default hourly rate, minor units
  terms_days INTEGER,                 -- client payment terms override (NULL = system default)
  status TEXT DEFAULT 'client',       -- lead | client | inactive
  notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT DEFAULT 'active',       -- proposed | active | on_hold | done
  rate INTEGER DEFAULT 0,             -- hourly rate, minor units, in contact currency
  budget INTEGER DEFAULT 0,
  start_date TEXT DEFAULT '',
  due_date TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  hours REAL NOT NULL,
  description TEXT DEFAULT '',
  rate INTEGER DEFAULT 0,
  billed_invoice_id INTEGER
);

CREATE TABLE IF NOT EXISTS activities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  type TEXT DEFAULT 'note',           -- note | call | email | meeting | task
  text TEXT NOT NULL,
  date TEXT NOT NULL,
  due_date TEXT DEFAULT '',
  done INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  contact_id INTEGER NOT NULL REFERENCES contacts(id),
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  currency TEXT NOT NULL,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  status TEXT DEFAULT 'draft',        -- draft | sent | paid | void
  tax_rate REAL DEFAULT 0,
  tax_label TEXT DEFAULT 'Tax',
  fx_rate REAL DEFAULT 1,             -- 1 unit of invoice currency = fx_rate units of base currency
  notes TEXT DEFAULT '',
  token TEXT UNIQUE NOT NULL,
  recurring_id INTEGER,
  created_at TEXT DEFAULT (datetime('now')),
  UNIQUE(company_id, number)
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL,
  qty REAL NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  sort INTEGER DEFAULT 0
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  method TEXT DEFAULT 'bank',         -- stripe | bank | check | cash | other
  reference TEXT DEFAULT '',
  UNIQUE(method, reference)
);

CREATE TABLE IF NOT EXISTS recurring (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  project_id INTEGER,
  description TEXT NOT NULL,
  amount INTEGER NOT NULL,
  interval TEXT DEFAULT 'monthly',    -- monthly | quarterly | yearly
  next_date TEXT NOT NULL,
  terms_days INTEGER DEFAULT 30,
  auto_send INTEGER DEFAULT 0,
  active INTEGER DEFAULT 1
);

CREATE TABLE IF NOT EXISTS invoice_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  at TEXT DEFAULT (datetime('now')),
  type TEXT NOT NULL,                 -- created | sent | emailed | viewed | payment | void
  detail TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  date TEXT NOT NULL,
  vendor TEXT DEFAULT '',
  category TEXT DEFAULT 'Other',
  amount INTEGER NOT NULL,
  currency TEXT DEFAULT 'USD',
  notes TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_evt_inv ON invoice_events(invoice_id);
CREATE INDEX IF NOT EXISTS idx_exp_company ON expenses(company_id);
CREATE INDEX IF NOT EXISTS idx_inv_company ON invoices(company_id);
CREATE INDEX IF NOT EXISTS idx_inv_contact ON invoices(contact_id);
CREATE INDEX IF NOT EXISTS idx_proj_contact ON projects(contact_id);
CREATE INDEX IF NOT EXISTS idx_time_proj ON time_entries(project_id);
CREATE INDEX IF NOT EXISTS idx_act_contact ON activities(contact_id);
`);

const DEFAULT_SETTINGS = {
  base_currency: 'USD',
  fx: JSON.stringify({ USD: 1, GBP: 1.27, EUR: 1.08 }),
  default_country: 'US', default_currency: 'USD', default_locale: 'en-US', default_rate: '0',
  backup_keep: '30', enquiry_on: '0', cal_on: '0', enquiry_title: 'Get in touch', enquiry_intro: '', enquiry_thanks: '',
  timezone: process.env.TZ || 'UTC',          // business timezone: decides what "today" is for dates and overdue checks
};
const ins = db.prepare('INSERT OR IGNORE INTO settings (key,value) VALUES (?,?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) ins.run(k, v);

if (!db.prepare("SELECT 1 FROM pragma_table_info('companies') WHERE name='accent'").get())
  db.exec("ALTER TABLE companies ADD COLUMN accent TEXT DEFAULT '#3b6cf6'");
const addCol = (t, c, def) => { if (!db.prepare(`SELECT 1 FROM pragma_table_info('${t}') WHERE name=?`).get(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
for (const c of ['email_subject', 'email_body', 'reminder_subject', 'reminder_body']) addCol('companies', c, "TEXT DEFAULT ''");
addCol('companies', 'cal_token', "TEXT DEFAULT ''");
addCol('companies', 'reminders_on', 'INTEGER DEFAULT 0');
addCol('companies', 'reminder_days', "TEXT DEFAULT '3,10,20'");
addCol('companies', 'quote_prefix', "TEXT DEFAULT 'Q-'");
addCol('companies', 'next_quote_number', 'INTEGER DEFAULT 1');
addCol('companies', 'payment_url', "TEXT DEFAULT ''");
addCol('companies', 'payment_label', "TEXT DEFAULT ''");
addCol('contacts', 'portal_token', 'TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_contact_portal ON contacts(portal_token)');
db.exec(`CREATE TABLE IF NOT EXISTS organizations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  website TEXT DEFAULT '', phone TEXT DEFAULT '', address TEXT DEFAULT '',
  country TEXT DEFAULT '', tax_id TEXT DEFAULT '', notes TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_org_name ON organizations(name COLLATE NOCASE);`);
addCol('contacts', 'organization_id', 'INTEGER REFERENCES organizations(id)');
addCol('contacts', 'job_title', "TEXT DEFAULT ''");
db.exec('CREATE INDEX IF NOT EXISTS idx_contact_org ON contacts(organization_id)');
// people who have a company name but no organization yet get one (same name, any capitalisation = same organization)
function groupOrganizations() {
  db.transaction(() => {
    const rows = db.prepare("SELECT id,company,phone,address,country,tax_id FROM contacts WHERE organization_id IS NULL AND TRIM(company)<>'' ORDER BY id").all();
    const byName = new Map(db.prepare('SELECT id,name FROM organizations').all().map(o => [o.name.trim().toLowerCase(), o.id]));
    for (const c of rows) {
      const k = c.company.trim().toLowerCase();
      let id = byName.get(k);
      if (!id) { id = db.prepare('INSERT INTO organizations (name,phone,address,country,tax_id) VALUES (?,?,?,?,?)').run(c.company.trim(), c.phone || '', c.address || '', c.country || '', c.tax_id || '').lastInsertRowid; byName.set(k, id); }
      db.prepare('UPDATE contacts SET organization_id=?, company=(SELECT name FROM organizations WHERE id=?) WHERE id=?').run(id, id, c.id);
    }
  })();
}
groupOrganizations();
for (const t of ['contacts', 'organizations']) for (const c of ['street', 'address2', 'city', 'region', 'postcode']) addCol(t, c, "TEXT DEFAULT ''");
addCol('contacts', 'first_name', "TEXT DEFAULT ''");
addCol('contacts', 'last_name', "TEXT DEFAULT ''");

// "5 Main St\nBoston, MA 02101" -> street / city / state / ZIP (US and UK postcodes recognised); anything unrecognised stays readable
function parseAddress(text) {
  const lines = String(text || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean), out = { street: '', address2: '', city: '', region: '', postcode: '' };
  if (!lines.length) return out;
  if (lines.length === 1) { out.street = lines[0]; return out; }
  const last = lines.pop(); let m;
  if ((m = last.match(/^(.*?),?\s+([A-Za-z]{2})\s+(\d{5}(?:-\d{4})?)$/))) { out.city = m[1].trim(); out.region = m[2].toUpperCase(); out.postcode = m[3]; }
  else if ((m = last.match(/^(.*?),?\s*([A-Za-z]{1,2}\d[A-Za-z\d]?\s*\d[A-Za-z]{2})$/))) { out.city = m[1].trim(); out.postcode = m[2].toUpperCase(); }
  else out.city = last;
  out.street = lines.shift(); out.address2 = lines.join(', ');
  return out;
}
// older records: split the single name (last word = last name) and treat the old address text as the street line
function upgradeParts() {
  db.transaction(() => {
    for (const c of db.prepare("SELECT id,name FROM contacts WHERE COALESCE(first_name,'')='' AND COALESCE(last_name,'')='' AND TRIM(name)<>''").all()) {
      const n = c.name.trim().replace(/\s+/g, ' '), i = n.lastIndexOf(' ');
      db.prepare('UPDATE contacts SET first_name=?, last_name=? WHERE id=?').run(i < 0 ? n : n.slice(0, i), i < 0 ? '' : n.slice(i + 1), c.id);
    }
    for (const t of ['contacts', 'organizations']) for (const r of db.prepare(`SELECT id,address FROM ${t} WHERE COALESCE(street,'')='' AND COALESCE(city,'')='' AND COALESCE(region,'')='' AND COALESCE(postcode,'')='' AND COALESCE(address2,'')='' AND COALESCE(address,'')<>''`).all()) {
      const a = parseAddress(r.address);
      db.prepare(`UPDATE ${t} SET street=?, address2=?, city=?, region=?, postcode=? WHERE id=?`).run(a.street, a.address2, a.city, a.region, a.postcode, r.id);
    }
  })();
}
upgradeParts();
addCol('invoices', 'deposit', 'INTEGER DEFAULT 0');
addCol('invoices', 'late_fee_applied', 'INTEGER DEFAULT 0');
addCol('invoices', 'late_fee_off', 'INTEGER DEFAULT 0');
addCol('invoice_items', 'expense_id', 'INTEGER');
// a line's own date, and lines that are only a heading: kind 'head', or 'section' for a heading whose lines get a subtotal
addCol('invoice_items', 'line_date', "TEXT DEFAULT ''"); addCol('invoice_items', 'kind', "TEXT DEFAULT ''");
addCol('invoices', 'po_number', "TEXT DEFAULT ''");
addCol('companies', 'remind_before', 'INTEGER DEFAULT 0');      // days before the due date; 0 is off
addCol('companies', 'upcoming_subject', "TEXT DEFAULT ''"); addCol('companies', 'upcoming_body', "TEXT DEFAULT ''");
addCol('companies', 'late_fee_on', 'INTEGER DEFAULT 0');
addCol('companies', 'email_html', 'INTEGER DEFAULT 1');
addCol('companies', 'late_fee_days', 'INTEGER DEFAULT 14');
addCol('companies', 'late_fee_percent', 'REAL DEFAULT 0');
addCol('companies', 'late_fee_label', "TEXT DEFAULT 'Late fee'");
addCol('companies', 'terms_text', "TEXT DEFAULT ''");
addCol('companies', 'require_terms', 'INTEGER DEFAULT 0');
addCol('companies', 'notify_paid', 'INTEGER DEFAULT 1');
addCol('companies', 'notify_viewed', 'INTEGER DEFAULT 0');
addCol('expenses', 'miles', 'REAL DEFAULT 0'); addCol('expenses', 'mile_rate', 'INTEGER DEFAULT 0');
addCol('expenses', 'contact_id', 'INTEGER REFERENCES contacts(id) ON DELETE SET NULL');
addCol('expenses', 'billable', 'INTEGER DEFAULT 0');
addCol('expenses', 'invoice_id', 'INTEGER REFERENCES invoices(id) ON DELETE SET NULL');
addCol('invoices', 'reminders_paused', 'INTEGER DEFAULT 0');
addCol('recurring', 'start_date', "TEXT DEFAULT ''");
db.exec("UPDATE recurring SET start_date=next_date WHERE start_date=''");
addCol('recurring', 'items', "TEXT DEFAULT ''");       // its lines, as JSON; an older one has none and bills its description and amount
addCol('recurring', 'notes', "TEXT DEFAULT ''"); addCol('recurring', 'po_number', "TEXT DEFAULT ''");
// Recently deleted (routes/trash.js): what was deleted, and every row that went with it, for 30 days
db.exec(`CREATE TABLE IF NOT EXISTS trash (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT DEFAULT '', ref_id INTEGER, by TEXT DEFAULT '', on_date TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS trash_rows (id INTEGER PRIMARY KEY AUTOINCREMENT, trash_id INTEGER NOT NULL REFERENCES trash(id) ON DELETE CASCADE, op TEXT NOT NULL, tbl TEXT NOT NULL, rid INTEGER, data TEXT NOT NULL, bin BLOB);
CREATE INDEX IF NOT EXISTS trash_rows_trash ON trash_rows(trash_id);`);
if (!db.prepare('SELECT 1 FROM companies LIMIT 1').get())
  db.prepare("INSERT INTO companies (name, bank_USD, bank_GBP) VALUES (?,?,?)").run('My Company',
    'Bank:\nAccount name:\nACH routing:\nAccount number:', 'Bank:\nAccount name:\nSort code:\nAccount number:\nIBAN / SWIFT:');

db.exec(`
CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY,
  company_id INTEGER NOT NULL REFERENCES companies(id),
  number TEXT NOT NULL,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  currency TEXT NOT NULL,
  issue_date TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | sent | accepted | declined
  tax_rate REAL NOT NULL DEFAULT 0,
  tax_label TEXT NOT NULL DEFAULT 'Tax',
  notes TEXT DEFAULT '',
  token TEXT UNIQUE NOT NULL,
  sent_at TEXT, viewed_at TEXT, responded_at TEXT,
  response_name TEXT DEFAULT '', response_note TEXT DEFAULT '',
  converted_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(company_id, number)
);
CREATE TABLE IF NOT EXISTS quote_items (
  id INTEGER PRIMARY KEY,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  description TEXT NOT NULL DEFAULT '',
  qty REAL NOT NULL DEFAULT 1,
  unit_price INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_quote_items_q ON quote_items(quote_id);
`);
db.exec(`CREATE TABLE IF NOT EXISTS catalog_items (
  id INTEGER PRIMARY KEY, description TEXT NOT NULL UNIQUE COLLATE NOCASE, unit_price INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
db.exec(`CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT, owner_type TEXT NOT NULL, owner_id INTEGER NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '',
  size INTEGER NOT NULL DEFAULT 0, attach_to_email INTEGER NOT NULL DEFAULT 0, by TEXT NOT NULL DEFAULT '', created_at TEXT DEFAULT (datetime('now')), data BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS idx_files_owner ON files(owner_type, owner_id);`);
db.exec(`CREATE TABLE IF NOT EXISTS credit_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company_id INTEGER NOT NULL REFERENCES companies(id), number TEXT NOT NULL,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE, contact_id INTEGER NOT NULL REFERENCES contacts(id),
  date TEXT NOT NULL, currency TEXT NOT NULL, tax_rate REAL DEFAULT 0, tax_label TEXT DEFAULT 'Tax', reason TEXT DEFAULT '', notes TEXT DEFAULT '',
  token TEXT UNIQUE NOT NULL, created_at TEXT DEFAULT (datetime('now')), UNIQUE(company_id, number));
CREATE TABLE IF NOT EXISTS credit_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT, credit_id INTEGER NOT NULL REFERENCES credit_notes(id) ON DELETE CASCADE,
  description TEXT NOT NULL, details TEXT NOT NULL DEFAULT '', qty REAL NOT NULL DEFAULT 1, unit_price INTEGER NOT NULL DEFAULT 0, sort INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS idx_credit_inv ON credit_notes(invoice_id);`);
addCol('companies', 'credit_prefix', "TEXT DEFAULT 'CN-'"); addCol('companies', 'next_credit_number', 'INTEGER DEFAULT 1');
addCol('invoice_items', 'details', "TEXT NOT NULL DEFAULT ''"); addCol('quote_items', 'details', "TEXT NOT NULL DEFAULT ''");
addCol('quote_items', 'line_date', "TEXT DEFAULT ''"); addCol('quote_items', 'kind', "TEXT DEFAULT ''");
addCol('catalog_items', 'kind', "TEXT NOT NULL DEFAULT 'service'"); addCol('catalog_items', 'details', "TEXT NOT NULL DEFAULT ''");
addCol('catalog_items', 'unit', "TEXT NOT NULL DEFAULT ''"); addCol('catalog_items', 'active', 'INTEGER NOT NULL DEFAULT 1');
addCol('catalog_items', 'rates', "TEXT NOT NULL DEFAULT '[]'");          // JSON [{label, currency ('' = any), unit_price}]: one item, several prices
addCol('catalog_items', 'show_rate', 'INTEGER NOT NULL DEFAULT 1');      // put the chosen rate's name in the line's notes
db.exec(`
CREATE TABLE IF NOT EXISTS user_groups (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, perms TEXT NOT NULL DEFAULT '{}', is_admin INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, email TEXT NOT NULL UNIQUE COLLATE NOCASE, name TEXT NOT NULL DEFAULT '', password_hash TEXT NOT NULL,
  group_id INTEGER NOT NULL REFERENCES user_groups(id), active INTEGER NOT NULL DEFAULT 1, last_login TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
addCol('sessions', 'user_id', 'INTEGER');
addCol('sessions', 'created', 'TEXT');
addCol('sessions', 'ip', 'TEXT');
addCol('sessions', 'ua', 'TEXT');
addCol('sessions', 'seen', 'INTEGER');      // when this sign-in was last used, for signing out idle ones
db.prepare('UPDATE sessions SET seen=? WHERE seen IS NULL').run(Date.now());   // sign-ins from before this existed start counting now
addCol('users', 'totp_secret', 'TEXT');
addCol('users', 'saved_views', "TEXT DEFAULT '{}'");           // each person's saved list views (filters, columns, sort), so they follow them to every device
addCol('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'totp_last', 'INTEGER NOT NULL DEFAULT 0');
addCol('users', 'recovery_codes', "TEXT NOT NULL DEFAULT '[]'");
db.exec(`CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER, user_name TEXT DEFAULT '', action TEXT NOT NULL, detail TEXT DEFAULT '', status INTEGER, ip TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS idx_audit_at ON audit_log(id DESC);`);
addCol('invoice_events', 'by', "TEXT DEFAULT ''");

// ---- notes timeline: activities can hang off a person, organization, project or deal ----
(() => {
  const ci = db.prepare("SELECT \"notnull\" nn FROM pragma_table_info('activities') WHERE name='contact_id'").get();
  if (ci && ci.nn) {                                   // old shape: contact_id was required. Rebuild once, keeping every row.
    db.pragma('foreign_keys = OFF');
    db.transaction(() => {
      db.exec(`CREATE TABLE activities_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
        organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
        project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
        deal_id INTEGER,
        type TEXT DEFAULT 'note', text TEXT NOT NULL, date TEXT NOT NULL, due_date TEXT DEFAULT '', done INTEGER DEFAULT 0,
        pinned INTEGER DEFAULT 0, by TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP, done_at TEXT DEFAULT '');
        INSERT INTO activities_new (id,contact_id,type,text,date,due_date,done) SELECT id,contact_id,type,text,date,due_date,done FROM activities;
        DROP TABLE activities; ALTER TABLE activities_new RENAME TO activities;`);
    })();
    db.pragma('foreign_keys = ON');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_act_contact ON activities(contact_id)');
  for (const [c, def] of [['organization_id', 'INTEGER REFERENCES organizations(id) ON DELETE CASCADE'], ['project_id', 'INTEGER REFERENCES projects(id) ON DELETE CASCADE'], ['deal_id', 'INTEGER'], ['pinned', 'INTEGER DEFAULT 0'], ['by', "TEXT DEFAULT ''"], ['created_at', 'TEXT DEFAULT CURRENT_TIMESTAMP'], ['done_at', "TEXT DEFAULT ''"]]) addCol('activities', c, def);
})();
db.exec(`
CREATE TABLE IF NOT EXISTS deals (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  stage TEXT NOT NULL DEFAULT 'new',          -- new | contacted | meeting | proposal | won | lost
  contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE SET NULL,
  lead_name TEXT DEFAULT '', lead_email TEXT DEFAULT '', lead_phone TEXT DEFAULT '', lead_company TEXT DEFAULT '',
  value INTEGER NOT NULL DEFAULT 0, currency TEXT NOT NULL DEFAULT 'USD',
  source TEXT DEFAULT '', expected_close TEXT DEFAULT '',
  next_step TEXT DEFAULT '', next_step_date TEXT DEFAULT '',
  lost_reason TEXT DEFAULT '', notes TEXT DEFAULT '',
  quote_id INTEGER REFERENCES quotes(id) ON DELETE SET NULL,
  project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  pos REAL NOT NULL DEFAULT 0,
  stage_at TEXT DEFAULT CURRENT_TIMESTAMP,
  seen INTEGER NOT NULL DEFAULT 1,            -- 0 = arrived from the public form and nobody has opened it yet
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP, closed_at TEXT DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage);
CREATE TABLE IF NOT EXISTS saved_reports (        -- invoice reports someone built and named (columns, filters, grouping)
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, def TEXT NOT NULL, created_by TEXT DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS report_schedules (      -- a saved invoice report emailed on a schedule
  id INTEGER PRIMARY KEY, report_id INTEGER NOT NULL REFERENCES saved_reports(id) ON DELETE CASCADE,
  frequency TEXT NOT NULL DEFAULT 'weekly',           -- daily | weekly | monthly
  weekday INTEGER NOT NULL DEFAULT 1, day INTEGER NOT NULL DEFAULT 1, hour INTEGER NOT NULL DEFAULT 8,
  recipients TEXT NOT NULL, company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,   -- company whose mailbox sends it (and, if set, whose invoices it covers)
  active INTEGER NOT NULL DEFAULT 1, last_sent TEXT DEFAULT '', last_error TEXT DEFAULT '', created_by TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS contact_points (       -- extra emails and phone numbers; the main ones stay on the person / organization
  id INTEGER PRIMARY KEY,
  contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
  organization_id INTEGER REFERENCES organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'email',             -- email | phone
  label TEXT DEFAULT '', value TEXT NOT NULL, sort INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_cp_contact ON contact_points(contact_id);
CREATE INDEX IF NOT EXISTS idx_cp_org ON contact_points(organization_id);
CREATE INDEX IF NOT EXISTS idx_act_org ON activities(organization_id);
CREATE INDEX IF NOT EXISTS idx_act_project ON activities(project_id);
CREATE INDEX IF NOT EXISTS idx_act_deal ON activities(deal_id);
`);
addCol('companies', 'number_digits', 'INTEGER DEFAULT 6');        // invoice, quote and credit note numbers are padded with zeros to at least this many digits
addCol('companies', 'invoice_layout', "TEXT DEFAULT ''");                 // JSON: what the invoice PDF shows and how it is worded
addCol('contact_points', 'deal_id', 'INTEGER REFERENCES deals(id) ON DELETE CASCADE');                // a lead that is not a person yet can hold extra emails and phones too
db.exec('CREATE INDEX IF NOT EXISTS idx_cp_deal ON contact_points(deal_id)');
addCol('companies', 'from_name', "TEXT DEFAULT ''"); addCol('companies', 'reply_to', "TEXT DEFAULT ''");
addCol('invoices', 'plan_quote_id', 'INTEGER'); addCol('invoices', 'plan_part', 'INTEGER DEFAULT 0'); addCol('invoices', 'plan_parts', 'INTEGER DEFAULT 0');
for (const t of ['contacts', 'deals']) { addCol(t, 'tags', "TEXT DEFAULT ''"); addCol(t, 'custom', "TEXT DEFAULT '{}'"); }
addCol('deals', 'lead_first_name', "TEXT DEFAULT ''");
addCol('deals', 'lead_last_name', "TEXT DEFAULT ''");
addCol('users', 'first_name', "TEXT DEFAULT ''");
addCol('users', 'last_name', "TEXT DEFAULT ''");
addCol('users', 'phone', "TEXT DEFAULT ''");
addCol('users', 'job_title', "TEXT DEFAULT ''");
// client credit: money a client has paid that isn't on an invoice yet (overpayments), per currency. + adds, − uses up (applied to an invoice, refunded)
db.exec(`CREATE TABLE IF NOT EXISTS client_credit (id INTEGER PRIMARY KEY AUTOINCREMENT, contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE, currency TEXT NOT NULL,
  date TEXT NOT NULL, amount INTEGER NOT NULL, kind TEXT NOT NULL, invoice_id INTEGER, payment_id INTEGER, method TEXT DEFAULT '', reference TEXT DEFAULT '', note TEXT DEFAULT '', created TEXT DEFAULT (datetime('now')))`);
db.exec('CREATE INDEX IF NOT EXISTS idx_credit_contact ON client_credit(contact_id, currency)');
db.exec(`CREATE TABLE IF NOT EXISTS invoice_revisions (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE, at TEXT DEFAULT (datetime('now')), by TEXT DEFAULT '', total_before INTEGER, total_after INTEGER, snapshot TEXT NOT NULL)`);   // what a sent invoice looked like before each change
addCol('companies', 'receipts_on', 'INTEGER NOT NULL DEFAULT 1');      // email the client a receipt when a payment arrives
addCol('contacts', 'archived', 'INTEGER NOT NULL DEFAULT 0');          // hidden from lists; invoices and history are kept
addCol('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');      // 1 once the person has opened a link sent to their sign-in email
db.exec(`CREATE TABLE IF NOT EXISTS user_tokens (hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL, email TEXT NOT NULL, expires INTEGER NOT NULL, created TEXT DEFAULT (datetime('now')))`);   // password reset / invitation / email check links: only a hash is kept
// project management: tasks inside projects, budgets in hours, fixed-fee billing, and reusable project templates
db.exec(`CREATE TABLE IF NOT EXISTS project_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  done INTEGER DEFAULT 0,
  done_at TEXT DEFAULT '',
  due_date TEXT DEFAULT '',
  estimate_hours REAL DEFAULT 0,
  notes TEXT DEFAULT '',
  position INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS project_tasks_project ON project_tasks(project_id, position);
CREATE TABLE IF NOT EXISTS project_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  billing TEXT DEFAULT 'hourly',
  budget_hours REAL DEFAULT 0,
  tasks TEXT DEFAULT '[]',
  created_at TEXT DEFAULT (datetime('now'))
);`);
addCol('time_entries', 'task_id', 'INTEGER REFERENCES project_tasks(id) ON DELETE SET NULL');
addCol('projects', 'billing', "TEXT DEFAULT 'hourly'");      // hourly | fixed
addCol('projects', 'fixed_fee', 'INTEGER DEFAULT 0');        // minor units, client currency
addCol('projects', 'budget_hours', 'REAL DEFAULT 0');
// leads and staff users: older rows have one full name; split it (last word = last name) so every person is first + last everywhere
function upgradeNames() {
  db.transaction(() => {
    for (const [t, col, f, l] of [['deals', 'lead_name', 'lead_first_name', 'lead_last_name'], ['users', 'name', 'first_name', 'last_name']])
      for (const r of db.prepare(`SELECT id,${col} AS n FROM ${t} WHERE COALESCE(${f},'')='' AND COALESCE(${l},'')='' AND TRIM(${col})<>''`).all()) {
        const n = r.n.trim().replace(/\s+/g, ' '), i = n.lastIndexOf(' ');
        db.prepare(`UPDATE ${t} SET ${f}=?, ${l}=? WHERE id=?`).run(i < 0 ? n : n.slice(0, i), i < 0 ? '' : n.slice(i + 1), r.id);
      }
  })();
}
upgradeNames();
// prospects: researched companies and people who are not leads yet; promoted to a lead when they reply or agree to talk
db.exec(`
CREATE TABLE IF NOT EXISTS prospects (
  id INTEGER PRIMARY KEY,
  company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
  org_name TEXT NOT NULL DEFAULT '', first_name TEXT DEFAULT '', last_name TEXT DEFAULT '', role TEXT DEFAULT '',
  email TEXT DEFAULT '', phone TEXT DEFAULT '', website TEXT DEFAULT '', city TEXT DEFAULT '', country TEXT DEFAULT '', sector TEXT DEFAULT '', size_note TEXT DEFAULT '',
  fit_reason TEXT DEFAULT '', source_url TEXT DEFAULT '', notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',        -- new | contacted | replied | meeting | not_interested | do_not_contact
  last_contacted TEXT DEFAULT '', next_follow_up TEXT DEFAULT '', emails_sent INTEGER DEFAULT 0,
  deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
  unsub_token TEXT NOT NULL DEFAULT '',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP, updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_prospects_status ON prospects(status);
CREATE INDEX IF NOT EXISTS idx_prospects_email ON prospects(email);
CREATE TABLE IF NOT EXISTS do_not_contact (email TEXT PRIMARY KEY COLLATE NOCASE, reason TEXT DEFAULT '', created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`);
addCol('activities', 'prospect_id', 'INTEGER');
addCol('invoices', 'internal_notes', "TEXT DEFAULT ''");
addCol('quotes', 'internal_notes', "TEXT DEFAULT ''");
for (const t of ['invoice_items', 'quote_items']) { addCol(t, 'disc_pct', 'REAL DEFAULT 0'); addCol(t, 'disc_amt', 'INTEGER DEFAULT 0'); }
for (const t of ['invoice_items', 'quote_items', 'credit_items']) addCol(t, 'notax', 'INTEGER DEFAULT 0');
for (const t of ['invoices', 'quotes']) { addCol(t, 'discount_pct', 'REAL DEFAULT 0'); addCol(t, 'discount_amt', 'INTEGER DEFAULT 0'); }
for (const [t, cols] of [['contacts', ['email_label', 'phone_label']], ['organizations', ['phone_label']], ['deals', ['email_label', 'phone_label']]]) for (const c of cols) addCol(t, c, "TEXT DEFAULT ''");   // labels for the main email / phone (Work, Mobile…)
addCol('invoices', 'send_on', "TEXT DEFAULT ''"); addCol('invoices', 'send_mail', "TEXT DEFAULT ''");   // scheduled sending: the date, and the message as composed (JSON)
const getCompany = id => db.prepare('SELECT * FROM companies WHERE id=?').get(id) || db.prepare('SELECT * FROM companies ORDER BY id LIMIT 1').get();
const getSettings = () => Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]));
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));

// delete a record → delete its attached files (after every table exists)
for (const [ot, tb] of Object.entries({ contact: 'contacts', organization: 'organizations', deal: 'deals', project: 'projects', expense: 'expenses', invoice: 'invoices', quote: 'quotes' }))
  db.exec(`CREATE TRIGGER IF NOT EXISTS files_gc_${ot} AFTER DELETE ON ${tb} BEGIN DELETE FROM files WHERE owner_type='${ot}' AND owner_id=OLD.id; END;`);
module.exports = { parseAddress, upgradeParts, upgradeNames, groupOrganizations, db, getSettings, setSetting, getCompany, DEFAULT_SETTINGS, rnd, lineAmt, lineNet, docTotals };
