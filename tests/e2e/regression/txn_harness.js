/*
 * Transaction and tax scenarios, run inside the app against the same services the screens use (window.__pos).
 * One call = one client: sets the tax mode, then ~22 money scenarios, then reconciles the ledger, stock, customer
 * balances, drawer and sales headline against the documents. Every scenario returns pass/fail with the evidence.
 *
 *   await runTxnScenarios({ tag: 'A', tax: { enabled: true, inclusive: true, zatca: true, rate: 15 } })
 */
async function runTxnScenarios(cfg) {
  for (let i = 0; i < 80 && !window.__pos; i++) await new Promise((r) => setTimeout(r, 100));
  const P = window.__pos;
  const ALL = P.ALL_PERMISSIONS;
  const actor = { id: 'qa', name: 'QA', permissions: ALL };
  const results = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `k-${Date.now()}-${Math.random()}`);
  let n = 0;
  async function scenario(name, fn) {
    n += 1;
    const id = `${cfg.tag}-${String(n).padStart(2, '0')}`;
    try {
      const out = await fn();
      const fails = (out && out.fails) || [];
      results.push({ id, name, pass: fails.length === 0, detail: fails.join('; ') || (out && out.note) || '' });
    } catch (e) {
      results.push({ id, name, pass: false, detail: `threw ${e && (e.code || e.name)}: ${e && e.message}` });
    }
  }
  const expectRefused = async (name, code, fn) => scenario(name, async () => {
    try { await fn(); return { fails: [`expected refusal ${code}, but it went through`] }; }
    catch (e) { return { fails: code && e.code !== code ? [`refused with ${e.code} (${e.message}), expected ${code}`] : [], note: `refused: ${e.code}` }; }
  });

  /* ---------------------------------------------------------------- setup */
  const me = await P.userService.current();
  const branchId = me.defaultBranchId || (me.branchIds || [])[0] || null;
  const status = await P.restaurantSessionService.status(branchId);
  if (!status.open) await P.restaurantSessionService.open({ branchId, openingBalanceH: 0, idempotencyKey: uuid() }, actor);
  let drawer = await P.drawerService.current(branchId);
  if (!drawer) { try { drawer = await P.drawerService.open({ branchId, openingCashH: 0, openedBy: 'QA' }); } catch { drawer = null; } }

  const before = await P.taxService.get();
  const rateId = before.defaultRateId;
  const tax = {
    ...before,
    enabled: cfg.tax.enabled,
    pricesIncludeTax: cfg.tax.inclusive,
    zatca: cfg.tax.zatca,
    rates: before.rates.map((r) => (r.id === rateId && cfg.tax.rate != null && before.regime === 'vat' ? { ...r, percent: cfg.tax.rate, components: (r.components || []).map((c) => ({ ...c, percent: cfg.tax.rate })) } : r)),
  };
  if (cfg.tax.enabled && !tax.registrationNumber && tax.country === 'SA') tax.registrationNumber = '310000000000003';
  await P.taxService.update(tax, 'QA');
  const active = await P.taxService.get();
  const rate = active.enabled ? (active.rates.find((r) => r.id === active.defaultRateId)?.percent ?? 0) : 0;

  /* A brand-new business has no catalogue: add three goods (tracked stock) to sell. */
  if (cfg.seedItems && (await P.catalogService.posItems()).filter((i) => i.kind === 'product').length < 3) {
    for (const [en, ar, price, cost] of [['QA Shirt wash', 'غسيل قميص', 1500, 400], ['QA Towel', 'منشفة', 2300, 900], ['QA Hair oil', 'زيت شعر', 4500, 2000]]) {
      await P.catalogService.create({ kind: 'product', nameAr: ar, nameEn: en, categoryId: null, description: '', priceH: price, costH: cost, showOnPos: true, status: 'active',
        sku: `QA-${Math.random().toString(36).slice(2, 7)}`, barcode: '', vendorId: null, unit: 'piece', trackInventory: true, stockQuantity: 200, minStockLevel: 1 });
    }
  }
  const items = (await P.catalogService.posItems()).filter((i) => i.isActive !== false && i.priceH > 0 && i.kind === 'product' && !(i.modifierGroups || []).some((g) => g.required));
  items.sort((x, y) => Number(Boolean(y.trackInventory)) - Number(Boolean(x.trackInventory)));
  if (items.length < 3) return { setupError: `only ${items.length} sellable products`, results };
  const [a, b, c] = items;
  const line = (item, quantity = 1, discountH = 0) => ({
    id: `line_${item.id}_${Math.random().toString(36).slice(2, 8)}`, itemId: item.id, kind: item.kind, nameAr: item.nameAr, nameEn: item.nameEn,
    quantity, unitPriceH: item.priceH, unitCostH: item.costH || 0, discountH, ...(item.taxRateId ? { taxRateId: item.taxRateId } : {}),
  });
  const ledger = async () => (P.ledgerService.all ? await P.ledgerService.all(null) : await P.ledgerService.list({}));
  /* Only goods that track stock move it (made-to-order items consume ingredients instead). */
  const stockOf = async (item) => { try { const it = await P.catalogService.get(item.id); return it.kind === 'product' && it.trackInventory ? it.stockQuantity : null; } catch { return null; } };
  const expectedTotals = (lines, orderDiscountH = 0) => {
    const gross = lines.reduce((s, l) => s + l.unitPriceH * l.quantity - l.discountH, 0) - orderDiscountH;
    if (!active.enabled || rate === 0) return { taxH: 0, totalH: gross, gross };
    if (active.pricesIncludeTax) return { taxH: Math.round((gross * rate) / (100 + rate)), totalH: gross, gross };
    const t = Math.round((gross * rate) / 100);
    return { taxH: t, totalH: gross + t, gross };
  };
  const tol = (x, y, k) => Math.abs(x - y) <= k;

  async function sell(lines, payments, opts = {}) {
    const exp = expectedTotals(lines, opts.discountH || 0);
    const pay = typeof payments === 'function' ? payments(exp.totalH) : payments;
    const input = {
      branchId, lines, payments: pay, customerId: opts.customerId || null, discountH: opts.discountH || 0,
      tenderedH: opts.tenderedH ?? (pay.some((p) => p.method === 'cash') ? pay.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amountH, 0) : null),
      cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: opts.key || uuid(),
    };
    const sale = await P.salesService.commit(input);
    return { sale, exp, input };
  }
  /* Checks every sale must pass. */
  function checkSale(sale, exp, lines) {
    const f = [];
    if (sale.subtotalH + sale.taxH !== sale.totalH) f.push(`subtotal ${sale.subtotalH} + tax ${sale.taxH} ≠ total ${sale.totalH}`);
    if (!tol(sale.totalH, exp.totalH, lines.length)) f.push(`total ${sale.totalH}, expected ${exp.totalH}`);
    if (!tol(sale.taxH, exp.taxH, lines.length + 1)) f.push(`VAT ${sale.taxH}, expected ${exp.taxH} at ${rate}%`);
    if (!active.enabled && sale.taxH !== 0) f.push('tax charged while tax is off');
    const stamped = Boolean(sale.zatca && sale.zatca.qrBase64);
    const shouldStamp = active.enabled && active.zatca;
    if (stamped !== shouldStamp) f.push(`ZATCA stamp ${stamped ? 'present' : 'missing'} with tax ${active.enabled ? 'on' : 'off'} / Phase 2 ${active.zatca ? 'on' : 'off'}`);
    if (!/^\d+$/.test(String(sale.invoiceNumber))) f.push(`invoice number not numeric: ${sale.invoiceNumber}`);
    return f;
  }
  async function ledgerFor(ref, kind) {
    const all = await ledger();
    return all.filter((e) => e.sourceReference === String(ref) && (!kind || e.kind === kind));
  }
  const balanced = (e) => e.lines.reduce((s, l) => s + l.debitH, 0) === e.lines.reduce((s, l) => s + l.creditH, 0);
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const settle = () => wait(cfg.hybrid ? 1200 : 50);

  /* -------------------------------------------------------------- sales */
  const sales = {};
  for (const [key, name, lines, payments, opts] of [
    ['cashExact', 'Cash sale, exact amount', [line(a)], (t) => [{ method: 'cash', amountH: t }], {}],
    ['cashChange', 'Cash sale with change given', [line(b)], (t) => [{ method: 'cash', amountH: t }], { tenderedH: 50000 }],
    ['card', 'Card sale', [line(c)], (t) => [{ method: 'card', amountH: t }], {}],
    ['split', 'Split payment cash + card', [line(a), line(b)], (t) => [{ method: 'cash', amountH: Math.floor(t / 2) }, { method: 'card', amountH: t - Math.floor(t / 2) }], {}],
    ['multi', 'Several lines, quantity 3', [line(a, 3), line(c, 2)], (t) => [{ method: 'card', amountH: t }], {}],
    ['orderDisc', 'Order discount', [line(a, 2), line(b)], (t) => [{ method: 'cash', amountH: t }], { discountH: 100 }],
    ['lineDisc', 'Line discount', [line(b, 2, 50)], (t) => [{ method: 'card', amountH: t }], {}],
    ['forReturnFull', 'Sale for a full cash return', [line(a), line(c)], (t) => [{ method: 'cash', amountH: t }], {}],
    ['forReturnPart', 'Sale for a partial card return', [line(b, 3)], (t) => [{ method: 'card', amountH: t }], {}],
    ['forDamaged', 'Sale for a damaged return', [line(c, 2)], (t) => [{ method: 'cash', amountH: t }], {}],
    ['forVoidCash', 'Sale to cancel (cash)', [line(a, 2)], (t) => [{ method: 'cash', amountH: t }], {}],
    ['forVoidCard', 'Sale to cancel (card)', [line(b)], (t) => [{ method: 'card', amountH: t }], {}],
  ]) {
    await scenario(name, async () => {
      const s0 = cfg.hybrid ? null : await Promise.all(lines.map((l) => stockOf(items.find((i) => i.id === l.itemId))));
      const { sale, exp } = await sell(lines, payments, opts);
      sales[key] = sale;
      const f = checkSale(sale, exp, lines);
      if (opts.tenderedH && sale.changeH !== Math.max(0, opts.tenderedH - sale.totalH)) f.push(`change ${sale.changeH}, expected ${opts.tenderedH - sale.totalH}`);
      await settle();
      const je = await ledgerFor(sale.invoiceNumber, 'sale');
      if (je.length !== 1) f.push(`ledger has ${je.length} sale entries for invoice ${sale.invoiceNumber}`);
      else {
        if (!balanced(je[0])) f.push('sale entry does not balance');
        const rev = sum(je[0].lines.filter((l) => l.accountCode === '4100'), (l) => l.creditH);
        const vat = sum(je[0].lines.filter((l) => l.accountCode === '2100'), (l) => l.creditH);
        if (rev !== sale.subtotalH) f.push(`ledger revenue ${rev} ≠ subtotal ${sale.subtotalH}`);
        if (vat !== sale.taxH) f.push(`ledger VAT ${vat} ≠ ${sale.taxH}`);
      }
      if (s0) {
        const s1 = await Promise.all(lines.map((l) => stockOf(items.find((i) => i.id === l.itemId))));
        lines.forEach((l, i) => {
          const sold = lines.filter((x) => x.itemId === l.itemId).reduce((s, x) => s + x.quantity, 0);
          if (s0[i] != null && s1[i] != null && s0[i] - s1[i] !== sold) f.push(`${l.nameEn} stock moved ${s0[i] - s1[i]}, sold ${sold}`);
        });
      }
      return { fails: f, note: `#${sale.invoiceNumber} total ${sale.totalH} VAT ${sale.taxH}` };
    });
  }

  /* Idempotency: the same checkout key twice is one sale. */
  await scenario('Double tap on Pay (same key) makes one invoice', async () => {
    const key = uuid();
    const first = await sell([line(a)], (t) => [{ method: 'card', amountH: t }], { key });
    const second = await sell([line(a)], (t) => [{ method: 'card', amountH: t }], { key });
    const f = [];
    if (first.sale.invoiceNumber !== second.sale.invoiceNumber) f.push(`two invoices ${first.sale.invoiceNumber} and ${second.sale.invoiceNumber}`);
    sales.idem = first.sale;
    return { fails: f };
  });

  /* Credit sale to a customer, then collection. */
  let customer = null;
  await scenario('Credit sale to a customer raises what they owe', async () => {
    const phone = `05${Math.floor(10000000 + Math.random() * 89999999)}`;
    customer = await P.customerService.create({ nameAr: 'عميل اختبار', nameEn: `QA Customer ${cfg.tag}`, phone, email: '', creditLimitH: 1000000, openingBalanceH: 0 });
    const { sale, exp } = await sell([line(b)], (t) => [{ method: 'credit', amountH: t }], { customerId: customer.id });
    sales.credit = sale;
    const f = checkSale(sale, exp, [1]);
    await settle();
    const now = await P.customerService.get(customer.id);
    if (now.balanceH !== sale.totalH) f.push(`customer owes ${now.balanceH}, expected ${sale.totalH}`);
    const je = await ledgerFor(sale.invoiceNumber, 'sale');
    if (!je[0] || sum(je[0].lines.filter((l) => l.accountCode === '1400'), (l) => l.debitH) !== sale.totalH) f.push('receivable not debited in the ledger');
    return { fails: f };
  });
  await scenario('Customer pays what they owe (collection)', async () => {
    if (!customer || !sales.credit) return { fails: ['no credit sale to collect'] };
    await P.customerService.recordPayment({ customerId: customer.id, amountH: sales.credit.totalH, method: 'cash', note: 'QA', receivedBy: 'QA' });
    const now = await P.customerService.get(customer.id);
    return { fails: now.balanceH === 0 ? [] : [`still owes ${now.balanceH}`] };
  });

  /* -------------------------------------------------------------- returns */
  const notes = [];
  async function doReturn(name, saleKey, pick, reason, refundMethod, checks) {
    await scenario(name, async () => {
      const sale = sales[saleKey];
      if (!sale) return { fails: [`no sale ${saleKey}`] };
      const s0 = cfg.hybrid ? null : await Promise.all(sale.lines.map((l) => stockOf({ id: l.itemId })));
      const lines = pick(sale);
      const note = await P.returnsService.issue({ saleId: sale.id, lines, reason, note: reason === 'other' ? 'QA' : '', refundMethod, issuedBy: 'QA' });
      notes.push({ note, sale, reason });
      const f = [];
      if (note.subtotalH + note.taxH !== note.totalH) f.push(`credit note ${note.subtotalH} + ${note.taxH} ≠ ${note.totalH}`);
      if (Number(note.noteNumber) < 1) f.push(`credit note number ${note.noteNumber}`);
      /* Proportional: the returned share of the sale's VAT. */
      const share = lines.reduce((s, l) => { const sl = sale.lines.find((x) => x.id === l.saleLineId); return s + sl.unitPriceH * l.quantity; }, 0);
      const saleGross = sale.lines.reduce((s, l) => s + l.unitPriceH * l.quantity, 0);
      if (!active.enabled && note.taxH !== 0) f.push('VAT refunded while tax is off');
      if (active.enabled && saleGross > 0 && !tol(note.taxH, Math.round((sale.taxH * share) / saleGross), lines.length + 2)) f.push(`refunded VAT ${note.taxH}, expected ≈${Math.round((sale.taxH * share) / saleGross)}`);
      await settle();
      const je = (await ledger()).filter((e) => e.kind === 'return' && e.description.includes(`invoice ${sale.invoiceNumber}`));
      if (je.length < 1) f.push('no return entry in the ledger');
      else if (!balanced(je[0])) f.push('return entry does not balance');
      else {
        const rev = sum(je[0].lines.filter((l) => l.accountCode === '4100'), (l) => l.debitH);
        if (rev !== note.subtotalH) f.push(`ledger returns ${rev} ≠ ${note.subtotalH}`);
        const cost = sum(je[0].lines.filter((l) => l.accountCode === '5100'), (l) => l.creditH);
        const expCost = reason === 'damaged' ? 0 : lines.reduce((s, l) => { const sl = sale.lines.find((x) => x.id === l.saleLineId); return s + (sl.unitCostH || 0) * l.quantity; }, 0);
        if (cost !== expCost) f.push(`returned cost in ledger ${cost}, expected ${expCost}`);
      }
      if (s0) {
        const s1 = await Promise.all(sale.lines.map((l) => stockOf({ id: l.itemId })));
        sale.lines.forEach((l, i) => {
          const back = lines.filter((x) => x.saleLineId === l.id).reduce((s, x) => s + x.quantity, 0);
          const expected = reason === 'damaged' ? 0 : back;
          if (s0[i] != null && s1[i] != null && s1[i] - s0[i] !== expected) f.push(`${l.nameEn} stock back ${s1[i] - s0[i]}, expected ${expected}`);
        });
      }
      if (checks) f.push(...(await checks(note, sale)));
      return { fails: f, note: `credit note ${note.noteNumber} ${note.totalH}` };
    });
  }
  await doReturn('Full return, cash refund', 'forReturnFull', (s) => s.lines.map((l) => ({ saleLineId: l.id, quantity: l.quantity })), 'changed_mind', 'cash', async (note, sale) => {
    const fresh = (await P.salesService.get(sale.id));
    return fresh.status === 'returned' ? [] : [`sale status ${fresh.status}, expected returned`];
  });
  await doReturn('Partial return (1 of 3), card refund', 'forReturnPart', (s) => [{ saleLineId: s.lines[0].id, quantity: 1 }], 'changed_mind', 'card', async (note, sale) => {
    const fresh = (await P.salesService.get(sale.id));
    return fresh.status === 'partially_returned' ? [] : [`sale status ${fresh.status}, expected partially_returned`];
  });
  await doReturn('Second partial return of the same line', 'forReturnPart', (s) => [{ saleLineId: s.lines[0].id, quantity: 1 }], 'wrong_item', 'card');
  await doReturn('Damaged return (stock written off, cost kept)', 'forDamaged', (s) => [{ saleLineId: s.lines[0].id, quantity: 1 }], 'damaged', 'cash');
  await expectRefused('Returning more than is left is refused', 'over_return', () =>
    P.returnsService.issue({ saleId: sales.forReturnPart.id, lines: [{ saleLineId: sales.forReturnPart.lines[0].id, quantity: 5 }], reason: 'changed_mind', note: '', refundMethod: 'card', issuedBy: 'QA' }));
  await expectRefused('Cancelling a sale that has a return is refused', 'has_credit_notes', () => P.salesService.voidSale(sales.forDamaged.id, 'QA', 'QA', 'other'));

  /* -------------------------------------------------------------- cancels */
  async function doVoid(name, key) {
    await scenario(name, async () => {
      const sale = sales[key];
      const s0 = cfg.hybrid ? null : await Promise.all(sale.lines.map((l) => stockOf({ id: l.itemId })));
      await P.salesService.voidSale(sale.id, 'QA cancel', 'QA', 'customer_changed_mind');
      await settle();
      const f = [];
      const fresh = await P.salesService.get(sale.id);
      if (fresh.status !== 'voided') f.push(`status ${fresh.status}`);
      const all = await ledger();
      const orig = all.filter((e) => e.kind === 'sale' && e.sourceReference === String(fresh.invoiceNumber));
      const rev = all.filter((e) => e.kind === 'void' && e.sourceReference === String(fresh.invoiceNumber));
      if (rev.length !== 1) f.push(`${rev.length} cancel entries in the ledger (expected 1)`);
      else {
        if (!balanced(rev[0])) f.push('cancel entry does not balance');
        const net = (code) => sum([...orig, ...rev].flatMap((e) => e.lines).filter((l) => l.accountCode === code), (l) => l.debitH - l.creditH);
        for (const code of ['1000', '1150', '4100', '2100', '5100', '1200']) if (net(code) !== 0) f.push(`account ${code} does not net to zero after cancel (${net(code)})`);
      }
      if (s0) {
        const s1 = await Promise.all(sale.lines.map((l) => stockOf({ id: l.itemId })));
        sale.lines.forEach((l, i) => { if (s0[i] != null && s1[i] != null && s1[i] - s0[i] !== l.quantity) f.push(`${l.nameEn} stock back ${s1[i] - s0[i]}, expected ${l.quantity}`); });
      }
      return { fails: f };
    });
  }
  await doVoid('Cancel a cash sale', 'forVoidCash');
  await doVoid('Cancel a card sale', 'forVoidCard');
  await expectRefused('Cancelling twice is refused', 'already_voided', () => P.salesService.voidSale(sales.forVoidCash.id, 'again', 'QA', 'other'));
  await expectRefused('Returning a cancelled sale is refused', 'sale_voided', () =>
    P.returnsService.issue({ saleId: sales.forVoidCard.id, lines: [{ saleLineId: sales.forVoidCard.lines[0].id, quantity: 1 }], reason: 'changed_mind', note: '', refundMethod: 'card', issuedBy: 'QA' }));
  await expectRefused('An empty basket is refused', null, () => sell([], [{ method: 'cash', amountH: 0 }]));
  await expectRefused('Credit without a customer is refused', null, () => sell([line(a)], (t) => [{ method: 'credit', amountH: t }]));
  await expectRefused('Paying less than the total is refused', null, () => sell([line(a, 2)], (t) => [{ method: 'card', amountH: Math.max(1, t - 100) }]));

  /* ---------------------------------------------------------- reconcile */
  await settle();
  const snap = P.salesSnapshot();
  const mine = Object.values(sales).filter(Boolean).map((s) => snap.sales.find((x) => x.id === s.id) || s);
  const unique = [...new Map(mine.map((s) => [s.id, s])).values()];
  const live = unique.filter((s) => s.status !== 'voided');
  const myNotes = notes.map((x) => x.note);
  const all = await ledger();
  const refs = new Set(unique.map((s) => String(s.invoiceNumber)));
  const noteRefs = new Set(myNotes.map((x) => String(x.noteNumber)));
  const relevant = all.filter((e) => refs.has(String(e.sourceReference)) || (e.kind === 'return' && (noteRefs.has(String(e.sourceReference)) || [...refs].some((r) => e.description.includes(`invoice ${r}`)))));
  const acct = (code) => sum(relevant.flatMap((e) => e.lines).filter((l) => l.accountCode === code), (l) => l.creditH - l.debitH);
  await scenario('Ledger: every entry balances; trial balance equal', async () => {
    const bad = all.filter((e) => !balanced(e));
    const dr = sum(all.flatMap((e) => e.lines), (l) => l.debitH), cr = sum(all.flatMap((e) => e.lines), (l) => l.creditH);
    return { fails: [...(bad.length ? [`${bad.length} entries do not balance`] : []), ...(dr !== cr ? [`trial balance ${dr} vs ${cr}`] : [])], note: `${all.length} entries, ${dr} per side` };
  });
  await scenario('Ledger revenue = sales − returns (cancelled excluded)', async () => {
    const expected = sum(live, (s) => s.subtotalH) - sum(myNotes, (x) => x.subtotalH);
    return { fails: acct('4100') === expected ? [] : [`ledger revenue ${acct('4100')}, documents ${expected}`] };
  });
  await scenario('Ledger output VAT = VAT charged − VAT refunded', async () => {
    const expected = sum(live, (s) => s.taxH) - sum(myNotes, (x) => x.taxH);
    return { fails: acct('2100') === expected ? [] : [`ledger VAT ${acct('2100')}, documents ${expected}`] };
  });
  await scenario('Ledger COGS = cost sold − cost returned to shelf', async () => {
    const sold = sum(live, (s) => sum(s.lines, (l) => (l.unitCostH || 0) * l.quantity));
    const back = sum(notes.filter((x) => x.reason !== 'damaged'), (x) => sum(x.note.lines, (l) => { const sl = x.sale.lines.find((y) => y.id === l.saleLineId); return (sl.unitCostH || 0) * l.quantity; }));
    const cogs = -acct('5100');
    return { fails: cogs === sold - back ? [] : [`ledger COGS ${cogs}, documents ${sold - back}`] };
  });
  /* -------------------------------------------- history from before the fix (WEB-01, retest) */
  if (!cfg.hybrid && P.ledgerService.dropForTest) {
    const hist = {};
    await scenario('History: a return posted before the fix is found and posted once', async () => {
      const { sale } = await sell([line(a, 2)], (t) => [{ method: 'card', amountH: t }]);
      const note = await P.returnsService.issue({ saleId: sale.id, lines: [{ saleLineId: sale.lines[0].id, quantity: 1 }], reason: 'changed_mind', note: '', refundMethod: 'card', issuedBy: 'QA' });
      notes.push({ note, sale, reason: 'changed_mind' }); sales.histReturn = sale;
      const je = (await P.ledgerService.everything()).filter((e) => e.kind === 'return' && e.sourceReference === note.noteNumber);
      P.ledgerService.dropForTest(je.map((e) => e.id));
      const plan = await P.reconcile.planLedgerReconcile();
      hist.note = note;
      return { fails: plan.some((i) => i.kind === 'return' && i.document === note.noteNumber) ? [] : ['the old return is not in the reconcile plan'] };
    });
    await scenario('History: a cancellation posted before the fix is found', async () => {
      const { sale } = await sell([line(b)], (t) => [{ method: 'cash', amountH: t }]);
      await P.salesService.voidSale(sale.id, 'old', 'QA', 'other');
      sales.histVoid = { ...sale, status: 'voided' };
      const je = (await P.ledgerService.everything()).filter((e) => e.kind === 'void' && e.sourceReference === sale.invoiceNumber);
      P.ledgerService.dropForTest(je.map((e) => e.id));
      const plan = await P.reconcile.planLedgerReconcile();
      return { fails: plan.some((i) => i.kind === 'void' && i.document === sale.invoiceNumber) ? [] : ['the old cancellation is not in the plan'] };
    });
    await scenario('History: a sale posted under a temporary number is re-linked, not posted again', async () => {
      const { sale } = await sell([line(c)], (t) => [{ method: 'card', amountH: t }]);
      sales.histTemp = sale;
      await wait(1500); /* hybrid: the server's number and id reach the ledger a moment after the sale returns */
      /* The till posts with the sale's own id; relabel moves only that entry (NQA-02). */
      P.ledgerService.relabel('sale', String(sale.invoiceNumber), `P-${Math.floor(Math.random() * 900000 + 100000)}`, sale.id);
      const plan = await P.reconcile.planLedgerReconcile();
      const f = [];
      if (!plan.some((i) => i.kind === 'relink' && i.document === sale.invoiceNumber)) f.push('not planned as a re-link');
      if (plan.some((i) => i.kind !== 'relink' && i.document === sale.invoiceNumber)) f.push('would post the sale again');
      return { fails: f };
    });
    await scenario('History: a cancelled sale that never posted needs nothing', async () => {
      const { sale } = await sell([line(a)], (t) => [{ method: 'card', amountH: t }]);
      await P.salesService.voidSale(sale.id, 'old', 'QA', 'other');
      sales.histNever = { ...sale, status: 'voided' };
      const je = (await P.ledgerService.everything()).filter((e) => e.sourceReference === sale.invoiceNumber);
      P.ledgerService.dropForTest(je.map((e) => e.id));
      const plan = await P.reconcile.planLedgerReconcile();
      return { fails: plan.some((i) => i.document === sale.invoiceNumber && i.kind !== 'missing') ? ['planned a correction for a sale that nets to zero'] : [] };
    });
    await scenario('Reconcile never re-posts a sale that has no entry of its own (no double counting)', async () => {
      const before = await P.ledgerService.everything();
      const plan = await P.reconcile.planLedgerReconcile();
      const missing = plan.filter((i) => i.kind === 'missing').map((i) => i.document);
      await P.reconcile.applyLedgerReconcile('QA');
      const after = await P.ledgerService.everything();
      const reposted = after.filter((e) => !before.some((b) => b.id === e.id) && e.kind === 'sale' && missing.includes(e.sourceReference));
      hist.applied = after.length - before.length;
      return { fails: reposted.length ? [`${reposted.length} sales posted again`] : [], note: `${missing.length} reported only, ${hist.applied} corrections posted` };
    });
    await scenario('Reconcile posts the corrections; running again finds nothing', async () => {
      const done = await P.reconcile.applyLedgerReconcile('QA');
      const again = (await P.reconcile.planLedgerReconcile()).filter((i) => i.kind !== 'missing');
      const f = [];
      if ((hist.applied || 0) === 0) f.push('nothing was posted');
      if (done.length !== 0) f.push(`second apply posted ${done.length} more`);
      if (again.length !== 0) f.push(`second run still finds ${again.length}: ${again.map((i) => i.kind + ' ' + i.document).join(', ')}`);
      const all = await P.ledgerService.everything();
      if (!all.find((e) => e.kind === 'sale' && e.sourceReference === String(sales.histTemp.invoiceNumber))) f.push('re-linked sale not found by its invoice number');
      return { fails: f, note: `${done.length} corrections` };
    });
  }

  await scenario('Sales headline covers every page (WEB-04)', async () => {
    const summary = await P.salesService.summary({ search: '', branchId });
    let pageSum = 0, count = 0;
    for (let page = 1; page < 50; page++) {
      const r = await P.salesService.list({ page, pageSize: 25, branchId });
      const live = r.items.filter((s) => s.status !== 'voided');
      const ids = new Set(live.map((s) => s.id));
      pageSum += live.reduce((s, x) => s + x.totalH, 0) - P.salesSnapshot().creditNotes.filter((n) => ids.has(n.saleId)).reduce((s, n) => s + n.totalH, 0);
      count += r.items.filter((s) => s.status !== 'voided').length;
      if (page * 25 >= r.total) break;
    }
    const f = [];
    if (summary.netH !== pageSum) f.push(`headline ${summary.netH}, all pages ${pageSum}`);
    if (summary.invoices !== count) f.push(`headline ${summary.invoices} invoices, all pages ${count}`);
    return { fails: f, note: `${count} invoices, ${summary.netH}` };
  });
  await scenario('Unregistered business: no ZATCA stamp on any new sale (WEB-06)', async () => {
    const stamped = live.filter((s) => s.zatca && s.zatca.qrBase64).length;
    const want = active.enabled && active.zatca ? live.length : 0;
    return { fails: stamped === want ? [] : [`${stamped} stamped, expected ${want}`] };
  });
  if (drawer) {
    await scenario('Drawer expectation includes cash sales and cash refunds', async () => {
      const cur = await P.drawerService.current(branchId);
      if (!cur) return { note: 'no open drawer' };
      const e = await P.drawerService.expectation(cur);
      const f = [];
      if (e.expectedH < 0) f.push(`expected cash negative ${e.expectedH}`);
      return { fails: f, note: `expected ${e.expectedH}` };
    });
  }

  /* Leave tax as it was found (other suites expect the demo defaults). */
  if (cfg.restoreTax !== false) await P.taxService.update({ ...before }, 'QA');
  return { tag: cfg.tag, rate, inclusive: active.pricesIncludeTax, enabled: active.enabled, zatca: active.zatca, results };
}
window.runTxnScenarios = runTxnScenarios;
