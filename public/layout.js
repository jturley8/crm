/* Invoice layout card (Company → Invoicing): what the PDF shows, its wording and look. "Preview" draws a sample with the settings on screen. */
(() => {
  'use strict';
  const D = {
    style: 'modern', density: 'normal', paper: 'A4',
    top_bar: true, show_logo: true, show_company_details: true, show_company_tax_id: true, show_client_tax_id: true, show_status: true,
    show_qty: true, show_rate: true, show_item_details: true, show_pay_buttons: true, show_bank: true, show_notes: true, show_terms: true, show_footer: true, show_project: false,
    titles: { invoice: 'Invoice', quote: 'Quote', credit: 'Credit note' },
    labels: { billed_to: 'Billed to', issued: 'Issued', due: 'Due', project: 'Project', po: 'PO number', date: 'Date', description: 'Description', qty: 'Qty', rate: 'Rate', amount: 'Amount', subtotal: 'Subtotal', total: 'Total', balance_due: 'Balance due' },
  };
  const SHOW = [['top_bar', 'Coloured bar at the top'], ['show_logo', 'Logo'], ['show_company_details', 'Your address and email'], ['show_company_tax_id', 'Your tax ID'], ['show_client_tax_id', 'Client tax ID'], ['show_status', 'PAID / OVERDUE stamp'],
    ['show_qty', 'Quantity column'], ['show_rate', 'Rate column'], ['show_item_details', 'Line item details'], ['show_pay_buttons', 'Pay online buttons'], ['show_bank', 'Bank transfer details'], ['show_notes', 'Notes'], ['show_terms', 'Terms'], ['show_footer', 'Footer message'], ['show_project', 'Project name (also on the page your client sees)']];
  const WORDS = { titles: [['invoice', 'Invoice title'], ['quote', 'Quote title'], ['credit', 'Credit note title']], labels: [['billed_to', 'Billed to'], ['issued', 'Issued'], ['due', 'Due'], ['project', 'Project'], ['po', 'PO number'], ['date', 'Date (of a line)'], ['description', 'Description column'], ['qty', 'Quantity column'], ['rate', 'Rate column'], ['amount', 'Amount column'], ['subtotal', 'Subtotal'], ['total', 'Total'], ['balance_due', 'Balance due']] };
  const parse = c => { let o = {}; try { o = JSON.parse(c.invoice_layout || '{}'); } catch { /* standard layout */ } return o; };
  const val = (o, k, g) => g ? (o[g] && o[g][k] != null ? o[g][k] : D[g][k]) : (o[k] != null ? o[k] : D[k]);

  window.layoutCard = c => {
    const o = parse(c), sel = (k, opts) => `<div class="field"><label>${opts.label}</label><select data-ly="${k}">${opts.o.map(([v, l]) => `<option value="${v}" ${val(o, k) === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>`;
    return `<div class="card" id="lyCard"><h3>Invoice layout</h3><p class="muted">Choose what appears on this company's invoices, quotes and credit notes, and how it is worded. Preview shows a sample using what is on screen, before you save.</p>
      <div class="two">${sel('style', { label: 'Look', o: [['modern', 'Modern (accent colour, tinted bands)'], ['minimal', 'Minimal (black and white)']] })}${sel('density', { label: 'Spacing', o: [['normal', 'Normal'], ['compact', 'Compact (more lines per page)']] })}</div>
      <div class="two">${sel('paper', { label: 'Paper size', o: [['A4', 'A4'], ['LETTER', 'US Letter']] })}<div></div></div>
      <h4>Show</h4><div class="lygrid">${SHOW.map(([k, l]) => `<label class="chk"><input type="checkbox" data-ly="${k}" ${val(o, k) ? 'checked' : ''}> ${l}</label>`).join('')}</div>
      <h4>Wording</h4><div class="lygrid words">${Object.entries(WORDS).flatMap(([g, list]) => list.map(([k, l]) => `<label>${l}<input data-lyg="${g}" data-ly="${k}" maxlength="30" value="${esc(val(o, k, g))}"></label>`)).join('')}</div>
      <div class="row"><button type="button" class="btn" id="lyPreview">Preview</button><button type="button" class="btn sm" id="lyReset">Back to standard</button></div></div>`;
  };
  window.layoutRead = () => {
    const out = { titles: {}, labels: {} };
    document.querySelectorAll('#lyCard [data-ly]').forEach(el => { const k = el.dataset.ly, g = el.dataset.lyg; if (g) out[g][k] = el.value; else out[k] = el.type === 'checkbox' ? el.checked : el.value; });
    return out;
  };
  window.layoutWire = id => {
    const card = $('#lyCard'); if (!card) return;
    $('#lyPreview').onclick = () => window.open(`/api/companies/${id}/layout-preview.pdf?l=${encodeURIComponent(JSON.stringify(window.layoutRead()))}`, '_blank');
    $('#lyReset').onclick = () => { card.querySelectorAll('[data-ly]').forEach(el => { const k = el.dataset.ly, g = el.dataset.lyg, v = g ? D[g][k] : D[k]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v; }); toast('Standard layout restored. Save to keep it.'); };
  };
})();
