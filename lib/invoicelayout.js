// Invoice / quote / credit note PDF layout: which parts are shown, the wording, the look. Stored per company as JSON.
const DEFAULTS = {
  style: 'modern',                  // modern: accent colour and tinted bands · minimal: black and white, thin lines
  density: 'normal',                // normal | compact (tighter rows, more lines per page)
  paper: 'A4',                      // A4 | LETTER
  top_bar: true, show_logo: true, show_company_details: true, show_company_tax_id: true,
  show_client_tax_id: true, show_status: true,                 // PAID / OVERDUE stamp
  show_qty: true, show_rate: true, show_item_details: true,
  show_pay_buttons: true, show_bank: true, show_notes: true, show_terms: true, show_footer: true,
  show_project: false,              // the project's name under the dates: off, as names can be private
  titles: { invoice: 'Invoice', quote: 'Quote', credit: 'Credit note' },
  labels: { billed_to: 'Billed to', issued: 'Issued', due: 'Due', project: 'Project', po: 'PO number', date: 'Date', description: 'Description', qty: 'Qty', rate: 'Rate', amount: 'Amount', subtotal: 'Subtotal', total: 'Total', balance_due: 'Balance due' },
};
const BOOLS = Object.keys(DEFAULTS).filter(k => typeof DEFAULTS[k] === 'boolean');
const text = (v, d, n = 30) => { const s = String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, n); return s || d; };

function layoutClean(o) {
  o = o && typeof o === 'object' ? o : {};
  const out = { style: ['modern', 'minimal'].includes(o.style) ? o.style : DEFAULTS.style, density: ['normal', 'compact'].includes(o.density) ? o.density : 'normal', paper: ['A4', 'LETTER'].includes(o.paper) ? o.paper : 'A4', titles: {}, labels: {} };
  for (const k of BOOLS) out[k] = typeof o[k] === 'boolean' ? o[k] : DEFAULTS[k];
  for (const k of Object.keys(DEFAULTS.titles)) out.titles[k] = text(o.titles?.[k], DEFAULTS.titles[k]);
  for (const k of Object.keys(DEFAULTS.labels)) out.labels[k] = text(o.labels?.[k], DEFAULTS.labels[k]);
  return out;
}
function layoutOf(co, override) {
  if (override) return layoutClean(override);
  let o = {}; try { o = JSON.parse(co.invoice_layout || '{}'); } catch { /* a damaged value falls back to the standard layout */ }
  return layoutClean(o);
}
module.exports = { DEFAULTS, layoutClean, layoutOf };
