// Stripe webhook (raw body), security headers, JSON body parsing
// Part of server.js, split out unchanged; see server.js for the load order. Shared names come in through ctx.
module.exports = ctx => {
const {
  app, cfg, express, logEvent, today
} = ctx;
// Stripe webhook needs the raw body, so mount before express.json
app.post('/stripe/webhook', express.raw({ type: 'application/json' }), (req, res) => {
  if (!cfg.stripe || !cfg.WEBHOOK_SECRET) return res.status(400).end();
  let event;
  try { event = cfg.stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'], cfg.WEBHOOK_SECRET); }
  catch (e) { return res.status(400).send('bad signature'); }
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const s = event.data.object;
    if (s.payment_status === 'paid' && s.metadata?.invoice_id) {
      try {
        const inv = ctx.getInvoiceBy('id', +s.metadata.invoice_id);
        if (inv && String(s.currency).toUpperCase() !== inv.currency) logEvent(inv.id, 'warning', `Stripe payment of ${(s.amount_total / 100).toFixed(2)} ${String(s.currency).toUpperCase()} NOT recorded: invoice is in ${inv.currency} — check Stripe`);
        else ctx.db.transaction(() => ctx.recordPayment(+s.metadata.invoice_id, { amount: s.amount_total, date: today(), method: 'stripe', reference: s.payment_intent || s.id }, true))();   // all of it is saved or none, so a retry starts clean
      } catch (e) {
        console.error('webhook payment', e.message);
        if (!e.status) return res.status(500).json({ error: 'The payment could not be saved. Please send this event again.' });   // Stripe keeps retrying for days; answering 200 here lost the payment
        // the CRM refused it (a void or deleted invoice): sending it again can't help, so leave a warning on the invoice
        try { logEvent(+s.metadata.invoice_id, 'warning', `Stripe payment of ${(s.amount_total / 100).toFixed(2)} ${String(s.currency).toUpperCase()} NOT recorded: ${e.message} — check Stripe`); } catch { }
      }
    }
  }
  res.json({ received: true });
});

app.use((req, res, next) => {            // security headers on everything
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  const embed = /^\/enquiry\/?$/.test(req.path);       // the enquiry form is meant to be shown inside your own website
  const own = /^\/(pay|quote)\/[^/]+$|^\/api\/(invoices|quotes)\/\d+\/pdf$/.test(req.path);   // shown inside the app's own Preview window (never inside anyone else's site)
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': `default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-src 'self' blob:; frame-ancestors ${embed ? '*' : own ? "'self'" : "'none'"}; base-uri 'self'; form-action 'self'` });
  if (!embed) res.set('X-Frame-Options', own ? 'SAMEORIGIN' : 'DENY');
  if (/^\/(pay|quote|portal)\//.test(req.path)) res.set('X-Robots-Tag', 'noindex, nofollow');   // client links stay out of search engines
  next();
});
// a body key named toString / valueOf would make String(x) throw (500) in the many validators that call it; no real field uses those names
app.use(express.json({ limit: '5mb', reviver: (k, v) => (k === 'toString' || k === 'valueOf' ? undefined : v) }));

};
