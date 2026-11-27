const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('./helpers');
let T, api;
before(async () => { T = await boot({ smtp: false }); api = T.api; await T.login(); });
after(() => T.close());
const orgs = async () => (await api.get('/organizations')).data;

test('typing a company name on a person creates one organization and reuses it (any capitalisation)', async () => {
  const a = (await api.post('/contacts', { name: 'Ann', company: 'Acme Ltd' })).data.id;
  const b = (await api.post('/contacts', { name: 'Bob', company: 'ACME LTD' })).data.id;
  const list = (await orgs()).filter(o => o.name.toLowerCase() === 'acme ltd');
  assert.equal(list.length, 1); assert.equal(list[0].people, 2);
  const ca = (await api.get('/contacts/' + a)).data, cb = (await api.get('/contacts/' + b)).data;
  assert.equal(ca.organization_id, cb.organization_id); assert.equal(cb.company, 'Acme Ltd');
});

test('organization page lists people, projects and invoices of everyone in it', async () => {
  const o = (await orgs()).find(x => x.name === 'Acme Ltd');
  const [ann] = (await api.get('/organizations/' + o.id)).data.people;
  const p = (await api.post('/projects', { contact_id: ann.id, name: 'Site' })).data.id;
  const inv = await api.post('/invoices', { contact_id: ann.id, items: [{ description: 'Work', qty: 1, unit_price: 5000 }] });
  assert.ok(inv.data.id);
  const d = (await api.get('/organizations/' + o.id)).data;
  assert.equal(d.people.length, 2); assert.equal(d.projects.length, 1); assert.equal(d.invoices.length, 1); assert.ok(p);
});

test('renaming an organization renames it on every person', async () => {
  const o = (await orgs()).find(x => x.name === 'Acme Ltd');
  assert.equal((await api.put('/organizations/' + o.id, { name: 'Acme Group' })).status, 200);
  const c = (await api.get('/contacts?company=0')).data.filter(x => x.organization_id === o.id);
  assert.equal(c.length, 2); assert.ok(c.every(x => x.company === 'Acme Group'));
  assert.equal((await api.post('/organizations', { name: 'acme group' })).status, 400);       // duplicate name
});

test('moving a person to another organization or clearing it', async () => {
  const g = (await api.post('/organizations', { name: 'Globex' })).data.id;
  const [ann, bob] = (await api.get('/organizations/' + (await orgs()).find(x => x.name === 'Acme Group').id)).data.people;
  await api.put('/contacts/' + ann.id, { organization_id: g });
  assert.equal((await api.get('/contacts/' + ann.id)).data.company, 'Globex');
  await api.put('/contacts/' + bob.id, { organization_id: null });
  const b = (await api.get('/contacts/' + bob.id)).data; assert.equal(b.organization_id, null); assert.equal(b.company, '');
  assert.equal((await api.put('/contacts/' + bob.id, { organization_id: 99999 })).status, 400);
});

test('an organization with people cannot be deleted; an empty one can', async () => {
  const o = (await orgs()).find(x => x.name === 'Globex');
  assert.equal((await api.del('/organizations/' + o.id)).status, 400);
  const e = (await api.post('/organizations', { name: 'Empty Co' })).data.id;
  assert.equal((await api.del('/organizations/' + e)).status, 200);
});

test('existing company names are grouped on upgrade', async () => {
  const { db, groupOrganizations } = require('../db');
  db.prepare("INSERT INTO contacts (name,company) VALUES ('Legacy','Initech'),('Legacy2',' initech ')").run();
  groupOrganizations();
  const rows = db.prepare("SELECT organization_id FROM contacts WHERE name LIKE 'Legacy%'").all();
  assert.ok(rows[0].organization_id && rows[0].organization_id === rows[1].organization_id);
});

test('first/last name and address parts are stored and combined for invoices', async () => {
  const id = (await api.post('/contacts', { first_name: 'Mary', last_name: 'Ann Smith', street: '1 High St', address2: 'Suite 4', city: 'London', region: 'Greater London', postcode: 'N1 9GU', country: 'GB' })).data.id;
  const c = (await api.get('/contacts/' + id)).data;
  assert.equal(c.name, 'Mary Ann Smith'); assert.equal(c.first_name, 'Mary'); assert.equal(c.last_name, 'Ann Smith');
  assert.equal(c.address, '1 High St\nSuite 4\nLondon, Greater London N1 9GU');
  await api.put('/contacts/' + id, { city: 'Leeds', postcode: 'LS1 1AA', region: '' });             // changing one part keeps the others
  assert.equal((await api.get('/contacts/' + id)).data.address, '1 High St\nSuite 4\nLeeds LS1 1AA');
  await api.put('/contacts/' + id, { last_name: 'Jones' });
  assert.equal((await api.get('/contacts/' + id)).data.name, 'Mary Jones');
});

test('callers that send only a name or one address text still work and are split', async () => {
  const id = (await api.post('/contacts', { name: 'Jean Luc Picard', address: '5 Main St\nBoston' })).data.id;
  const c = (await api.get('/contacts/' + id)).data;
  assert.equal(c.first_name, 'Jean Luc'); assert.equal(c.last_name, 'Picard'); assert.equal(c.street, '5 Main St'); assert.equal(c.city, 'Boston'); assert.equal(c.address, '5 Main St\nBoston');
  const single = (await api.post('/contacts', { name: 'Cher' })).data.id;
  assert.equal((await api.get('/contacts/' + single)).data.first_name, 'Cher');
});

test('organization address parts are combined too, and old records are split on upgrade', async () => {
  const o = (await api.post('/organizations', { name: 'Parts Ltd', street: '9 Road', city: 'Bath', postcode: 'BA1 1AA' })).data.id;
  assert.equal((await api.get('/organizations/' + o)).data.address, '9 Road\nBath BA1 1AA');
  const { db, upgradeParts } = require('../db');
  db.prepare("INSERT INTO contacts (name,address) VALUES ('Old Timer','7 Elm St')").run(); upgradeParts();
  const r = db.prepare("SELECT first_name,last_name,street FROM contacts WHERE name='Old Timer'").get();
  assert.deepEqual({ ...r }, { first_name: 'Old', last_name: 'Timer', street: '7 Elm St' });
});

test('old multi-line addresses are parsed into parts and compose back to the same text', async () => {
  const { parseAddress } = require('../db');
  assert.deepEqual(parseAddress('12 Oak Rd\nSuite 3\nAustin, TX 78701'), { street: '12 Oak Rd', address2: 'Suite 3', city: 'Austin', region: 'TX', postcode: '78701' });
  assert.deepEqual(parseAddress('1 High St\nLondon N1 9GU'), { street: '1 High St', address2: '', city: 'London', region: '', postcode: 'N1 9GU' });
  assert.deepEqual(parseAddress('Somewhere odd'), { street: 'Somewhere odd', address2: '', city: '', region: '', postcode: '' });
  assert.equal(parseAddress('').street, '');
  const id = (await api.post('/contacts', { name: 'Texan Tex', address: '12 Oak Rd\nAustin, TX 78701' })).data.id;
  const c = (await api.get('/contacts/' + id)).data; assert.equal(c.city, 'Austin'); assert.equal(c.region, 'TX'); assert.equal(c.address, '12 Oak Rd\nAustin, TX 78701');
});

test('documents use the organization address when the person has none', async () => {
  const o = (await api.post('/organizations', { name: 'Addr Org', street: '77 Org Way', city: 'Reno', region: 'NV', postcode: '89501' })).data.id;
  const c = (await api.post('/contacts', { name: 'No Addr', organization_id: o })).data.id;
  const inv = (await api.post('/invoices', { contact_id: c, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  const tok = (await api.get('/invoices/' + inv)).data.token;
  assert.match(await fetch(T.base + '/pay/' + tok).then(r => r.text()), /77 Org Way/);
  const own = (await api.post('/contacts', { name: 'Has Addr', organization_id: o, street: '1 Own St' })).data.id;
  const inv2 = (await api.post('/invoices', { contact_id: own, status: 'sent', items: [{ description: 'x', qty: 1, unit_price: 100 }] })).data.id;
  const html = await fetch(T.base + '/pay/' + (await api.get('/invoices/' + inv2)).data.token).then(r => r.text());
  assert.match(html, /1 Own St/); assert.doesNotMatch(html, /77 Org Way/);
});
