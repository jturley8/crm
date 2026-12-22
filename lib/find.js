// Find: build a search from conditions ("Balance is more than 500", "Last invoice in the last 90 days"),
// combined with Match all / Match any and nested groups. The routes load the records (already decorated and
// limited to what this person may see); this file checks the search from the browser and applies it.
//
// A search:  { match: 'all'|'any', rules: [ {field, op, value, value2} | {match, rules: [...]} ] }
// Field types: text, num, money (minor units, compared in the record's own currency), date (YYYY-MM-DD), enum, bool.

const OPS = {
  text: ['contains', 'not_contains', 'is', 'is_not', 'starts', 'ends', 'empty', 'not_empty'],
  num: ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'between', 'empty', 'not_empty'],
  date: ['on', 'before', 'after', 'between', 'last_days', 'next_days', 'more_than_days_ago', 'this_month', 'last_month', 'this_year', 'last_year', 'empty', 'not_empty'],
  enum: ['in', 'not_in', 'empty', 'not_empty'],
  bool: ['yes', 'no'],
};
OPS.money = OPS.num;
const NO_VALUE = new Set(['empty', 'not_empty', 'this_month', 'last_month', 'this_year', 'last_year', 'yes', 'no']);
const MAX_RULES = 40, MAX_DEPTH = 3;

// check a search from the browser against this record type's fields; anything unknown is refused with a plain message
function clean(def, fields, bad) {
  let count = 0;
  const one = (r, depth) => {
    if (!r || typeof r !== 'object') throw bad('A condition could not be read');
    if (Array.isArray(r.rules)) {
      if (depth >= MAX_DEPTH) throw bad('Groups can only go ' + MAX_DEPTH + ' levels deep');
      return { match: r.match === 'any' ? 'any' : 'all', rules: r.rules.map(x => one(x, depth + 1)).filter(Boolean) };
    }
    if (++count > MAX_RULES) throw bad('A search can have at most ' + MAX_RULES + ' conditions');
    const f = fields[r.field]; if (!f) throw bad('Unknown field: ' + String(r.field).slice(0, 40));
    if (!OPS[f.type].includes(r.op)) throw bad(`"${f.label}" can't be searched that way`);
    const out = { field: r.field, op: r.op };
    if (NO_VALUE.has(r.op)) return out;
    const v = r.value, v2 = r.value2;
    if (f.type === 'enum') {
      const list = (Array.isArray(v) ? v : [v]).map(x => String(x ?? '').slice(0, 80)).filter(x => x !== '');
      if (!list.length) return null;                     // nothing ticked yet: the condition is left out, not an error
      out.value = list.slice(0, 50); return out;
    }
    const isNum = f.type === 'num' || f.type === 'money' || ['last_days', 'next_days', 'more_than_days_ago'].includes(r.op);
    const conv = x => {
      const s = String(x ?? '').trim().replace(/[,£$€\s]/g, '');
      if (s === '') return null;
      if (isNum) { if (!Number.isFinite(+s)) throw bad(`"${f.label}" needs a number`); if (['last_days', 'next_days', 'more_than_days_ago'].includes(r.op) && Math.abs(+s) > 36500) throw bad(`"${f.label}": at most 36500 days`); return +s; }
      return s;
    };
    if (f.type === 'date' && !isNum) {
      const d = String(v ?? '').trim(); if (!d) return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw bad(`"${f.label}" needs a date`);
      out.value = d;
      if (r.op === 'between') { const e = String(v2 ?? '').trim(); if (!/^\d{4}-\d{2}-\d{2}$/.test(e)) throw bad(`"${f.label}" needs an end date`); out.value2 = e < d ? d : e; if (e < d) out.value = e; }
      return out;
    }
    if (f.type === 'text') { const s = String(v ?? '').trim().slice(0, 200); if (!s) return null; out.value = s; return out; }
    const a = conv(v); if (a === null) return null;
    out.value = a;
    if (r.op === 'between') { const b = conv(v2); if (b === null) throw bad(`"${f.label}" needs a second number`); out.value = Math.min(a, b); out.value2 = Math.max(a, b); }
    return out;
  };
  const d = def && typeof def === 'object' ? def : {};
  return { match: d.match === 'any' ? 'any' : 'all', rules: (Array.isArray(d.rules) ? d.rules : []).map(x => one(x, 1)).filter(Boolean) };
}

const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function test(rule, f, rec, today) {
  const raw = f.get(rec), op = rule.op;
  const empty = raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && !raw.length);
  if (op === 'empty') return empty;
  if (op === 'not_empty') return !empty;
  switch (f.type) {
    case 'bool': return op === 'yes' ? !!raw : !raw;
    case 'enum': { const vals = (Array.isArray(raw) ? raw : [raw]).map(x => String(x ?? '').toLowerCase()), want = rule.value.map(x => x.toLowerCase()), hit = vals.some(x => want.includes(x)); return op === 'in' ? hit : !hit; }
    case 'text': {
      const s = String(raw ?? '').toLowerCase(), v = rule.value.toLowerCase();
      if (op === 'contains') return s.includes(v);
      if (op === 'not_contains') return !s.includes(v);
      const parts = s.split(/\s*\n\s*/);                 // several values (extra emails, every line on an invoice): "is" matches any one of them
      if (op === 'is') return parts.includes(v);
      if (op === 'is_not') return !parts.includes(v);
      if (op === 'starts') return parts.some(p => p.startsWith(v));
      if (op === 'ends') return parts.some(p => p.endsWith(v));
      return false;
    }
    case 'num': case 'money': {
      if (empty) return op === 'ne';
      const n = f.type === 'money' ? raw / 100 : +raw, v = rule.value, eps = 1e-9;
      return { eq: Math.abs(n - v) < eps, ne: Math.abs(n - v) >= eps, gt: n > v, gte: n >= v - eps, lt: n < v, lte: n <= v + eps, between: n >= v - eps && n <= rule.value2 + eps }[op];
    }
    case 'date': {
      if (empty) return false;
      const d = String(raw).slice(0, 10), t = today;
      switch (op) {
        case 'on': return d === rule.value;
        case 'before': return d < rule.value;
        case 'after': return d > rule.value;
        case 'between': return d >= rule.value && d <= rule.value2;
        case 'last_days': return d <= t && d >= addDays(t, -rule.value);
        case 'next_days': return d >= t && d <= addDays(t, rule.value);
        case 'more_than_days_ago': return d < addDays(t, -rule.value);
        case 'this_month': return d.slice(0, 7) === t.slice(0, 7);
        case 'last_month': { const m = addDays(t.slice(0, 8) + '01', -1).slice(0, 7); return d.slice(0, 7) === m; }
        case 'this_year': return d.slice(0, 4) === t.slice(0, 4);
        case 'last_year': return d.slice(0, 4) === String(+t.slice(0, 4) - 1);
      }
    }
  }
  return false;
}

function matches(group, fields, rec, today) {
  if (!group.rules.length) return true;
  const ok = r => (r.rules ? matches(r, fields, rec, today) : test(r, fields[r.field], rec, today));
  return group.match === 'any' ? group.rules.some(ok) : group.rules.every(ok);
}

// every field a search used, so the results can show those columns
const usedFields = g => g.rules.flatMap(r => (r.rules ? usedFields(r) : [r.field]));

function run({ def, rows, fields, today, columns, sort, limit = 2000 }) {
  const found = rows.filter(r => matches(def, fields, r, today));
  const keys = [...new Set((columns || []).filter(k => fields[k]))];
  if (sort && fields[sort.by]) {
    const f = fields[sort.by], dir = sort.dir === 'desc' ? -1 : 1;
    const val = r => { const v = f.get(r); return v === null || v === undefined || v === '' ? null : v; };
    found.sort((a, b) => { const x = val(a), y = val(b); if (x === null && y === null) return 0; if (x === null) return 1; if (y === null) return -1; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: 'base' })) * dir; });
  }
  const totals = {};                                         // money columns added up per currency, never across currencies
  for (const r of found) for (const k of keys) if (fields[k].type === 'money') { const t = totals[r._cur || ''] ??= {}; t[k] = (t[k] || 0) + (+fields[k].get(r) || 0); }
  return {
    count: found.length, truncated: found.length > limit, totals,
    rows: found.slice(0, limit).map(r => ({ id: r.id, link: r._link, cur: r._cur || '', values: Object.fromEntries(keys.map(k => { const v = fields[k].get(r); return [k, Array.isArray(v) ? v.join(', ') : typeof v === 'string' ? v.replace(/\s*\n\s*/g, ', ') : v ?? '']; })) })),
  };
}

module.exports = { OPS, NO_VALUE, clean, matches, run, usedFields, addDays };
