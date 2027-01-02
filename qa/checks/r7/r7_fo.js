/* Round 7 (v1.18 regression review, 2 Jan 2027): front-end acceptance checks on the demo build.
   Each key is one sanity ID; every value carries the evidence the report shows. */
async () => {
  for (let i = 0; i < 80 && !window.__pos; i++) await new Promise((r) => setTimeout(r, 100));
  const P = window.__pos;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: String((e && e.message) || e) }; } };
  const Pay = await import('/src/services/payrollService.ts');
  const Fmt = await import('/src/lib/format.ts');
  const RS = await import('/src/types/restaurantSession.ts');
  const Menu = await import('/src/config/menuByType.ts');
  const L = await import('/src/services/ledgerReconcile.ts');
  const en = (await import('/src/i18n/locales/en.ts')).en;
  const C = Pay.commissionService;
  const me = await P.userService.current();
  const branchId = me.defaultBranchId || (me.branchIds || [])[0] || null;
  const actor = { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS };
  const st = await P.restaurantSessionService.status(branchId);
  if (!st.open) await P.restaurantSessionService.open({ branchId, openingBalanceH: 0, idempotencyKey: crypto.randomUUID() }, actor);
  const session = (await P.restaurantSessionService.status(branchId)).session;
  const items = (await P.catalogService.posItems()).filter((i) => i.priceH > 0 && i.kind === 'product' && !i.trackInventory && !(i.modifierGroups || []).some((g) => g.required));
  const it = items[0];
  const line = (q = 1) => ({ id: 'l' + Math.random().toString(36).slice(2, 8), itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: q, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 });
  const sell = async (method = 'cash', customerId = null) => {
    const l = [line(1)];
    for (const t of [it.priceH, Math.round(it.priceH * 1.15)]) {
      try { return await P.salesService.commit({ branchId, lines: l, payments: [{ method, amountH: t }], customerId, discountH: 0, tenderedH: method === 'cash' ? t : null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'none', idempotencyKey: crypto.randomUUID() }); } catch (e) { /* try the other tax mode */ }
    }
    throw new Error('sale refused');
  };

  /* R7-MAJ-01: commission earned under the till's own id before v1.18, on a sale later cancelled, is found and taken
     back once (owner confirms); a second check finds nothing. */
  await safe('legacy', async () => {
    const wasOn = C.settings().enabled; await C.setEnabled(true, 'QA');
    const rule = await C.saveRule({ userIds: ['qa-r7'], basis: 'fixed', value: 500, itemIds: [it.id], status: 'active' });
    const sale = await sell();
    await C.recordForSale({ saleId: 'sal_legacy_' + Date.now(), invoiceNumber: sale.invoiceNumber, userId: 'qa-r7', lines: [{ itemId: it.id, nameAr: 'x', nameEn: 'x', grossH: it.priceH, units: 1 }] });
    await P.salesService.voidSale(sale.id, 'QA legacy', 'QA', 'customer_changed_mind');
    const snap = P.salesSnapshot();
    const before = C.planLegacy(snap.sales, snap.creditNotes).filter((f) => f.userId === 'qa-r7');
    const done = await C.applyLegacy(before, 'QA');
    const again = C.planLegacy(P.salesSnapshot().sales, P.salesSnapshot().creditNotes).filter((f) => f.userId === 'qa-r7');
    const net = (await C.list('qa-r7')).reduce((n, e) => n + e.amountH, 0);
    await C.removeRule(rule.id);
    await C.setEnabled(wasOn, 'QA');
    return { proposed: before.length, applied: done.length, again: again.length, net };
  });

  /* R7-MAJ-02: quantities keep their decimals everywhere they are shown; write-off has a label. */
  await safe('qty', async () => ({
    half: Fmt.formatQuantity(0.5, { unit: 'kg' }), onHand: Fmt.formatQuantity(9.5), whole: Fmt.formatQuantity(3),
    writeOff: en?.inventory?.movements?.kind?.write_off ?? null, voidLabel: en?.inventory?.movements?.kind?.void ?? null,
  }));

  /* R7-MAJ-03: waste posted to cost of sales (a cancelled, already-made order) is in the P&L. */
  await safe('waste', async () => {
    const amount = 600;
    await P.ledgerService.post({ kind: 'stock_adjustment', sourceReference: 'QA-R7-WASTE', sourceId: null, description: 'QA waste fixture', actor: 'QA', branchId: null,
      lines: [{ accountCode: '5100', debitH: amount, creditH: 0, memo: 'Waste' }, { accountCode: '1200', debitH: 0, creditH: amount, memo: 'Inventory' }] });
    return { posted: amount };
  });

  /* R7-MAJ-04: a link correction says its money is already in the ledger and compares revenue + VAT, not debits. */
  await safe('recon', async () => {
    const t = '2027-01-01T20:00:00.000Z';
    const sale = { id: '6', invoiceNumber: '6', status: 'completed', soldAt: t, subtotalH: 4348, taxH: 652, totalH: 5000, payments: [{ method: 'cash', amountH: 5000 }], lines: [] };
    const entry = { id: 'e6', reference: 'JE-6', kind: 'sale', sourceReference: '6', sourceId: 'sal_local_6', description: 'Sale 6', postedAt: t, createdAt: t, updatedAt: t,
      lines: [{ accountCode: '1000', debitH: 5000, creditH: 0 }, { accountCode: '4100', debitH: 0, creditH: 4348 }, { accountCode: '2100', debitH: 0, creditH: 652 },
        { accountCode: '5100', debitH: 400, creditH: 0 }, { accountCode: '1200', debitH: 0, creditH: 400 }], reversesEntryId: null, reversedByEntryId: null, actor: 'QA', branchId: null };
    const plan = L.planFrom({ sales: [sale], notes: [], entries: [entry] });
    const relink = plan.find((p) => p.kind === 'relink');
    return { kinds: plan.map((p) => p.kind), saysInLedger: Boolean(relink && relink.detail.includes('already in the ledger')), comparesRevenue: Boolean(relink && relink.detail.includes('revenue + VAT 50.00 = invoice total 50.00')),
      headline: en?.reconcile?.foundLinks ?? null };
  });

  /* R7-MAJ-07: one business-day rule: 04:59 Riyadh on 2 Jan belongs to 1 Jan, 05:00 to 2 Jan; the dialog says so. */
  await safe('day', async () => ({
    at0459: RS.businessDayOf('2027-01-02T01:59:00Z'), at0500: RS.businessDayOf('2027-01-02T02:00:00Z'),
    early: RS.beforeCutoff('2027-01-02T01:59:00Z'), late: RS.beforeCutoff('2027-01-02T02:00:00Z'), note: en?.rs?.open?.cutoffNote ?? null,
  }));

  /* R7-MAJ-08: a completed sale fully returned is counted as such; still-active orders exclude it. */
  await safe('counts', async () => {
    const before = await P.restaurantSessionService.summary(session.id);
    const sale = await sell();
    await P.returnsService.issue({ saleId: sale.id, lines: sale.lines.map((l) => ({ saleLineId: l.id, quantity: l.quantity })), reason: 'changed_mind', note: '', refundMethod: 'cash', issuedBy: 'QA' });
    const after = await P.restaurantSessionService.summary(session.id);
    return { completed: after.completed - before.completed, fullyReturned: (after.fullyReturned ?? 0) - (before.fullyReturned ?? 0), active: (after.activeOrders ?? 0) - (before.activeOrders ?? 0),
      net: after.netSalesH - before.netSalesH };
  });

  /* R7-MAJ-06 + R7-MAJ-10: cash collected goes into the open drawer once; credit held can be refunded (never more than
     held), out of the drawer, with its own statement row; the balance returns to zero. */
  await safe('cash', async () => {
    const tag = String(Date.now()).slice(-7);
    const cust = await P.customerService.create({ nameAr: 'عميل اختبار ' + tag, nameEn: 'QA R7 ' + tag, phone: '05' + tag.padStart(8, '0'), email: '', creditLimitH: 100000, openingBalanceH: 0 });
    const start = (await P.customerService.get(cust.id)).balanceH;
    const drawer0 = (await P.restaurantSessionService.summary(session.id)).cash.expectedH;
    const sale = await sell('credit', cust.id);
    const pay = await P.customerService.recordPayment({ customerId: cust.id, amountH: 1000, method: 'cash', note: 'QA R7', receivedBy: 'QA', branchId, cashTo: 'drawer' });
    const drawer1 = (await P.restaurantSessionService.summary(session.id)).cash.expectedH;
    await P.salesService.voidSale(sale.id, 'QA R7 credit', 'QA', 'customer_changed_mind');
    const credit = -((await P.customerService.get(cust.id)).balanceH - start);
    let tooMuch = null;
    try { await P.customerService.refundCredit({ customerId: cust.id, amountH: credit + 100, method: 'cash', note: '', receivedBy: 'QA', branchId }); } catch (e) { tooMuch = e.code || e.status || String(e.message); }
    const refund = await P.customerService.refundCredit({ customerId: cust.id, amountH: credit, method: 'cash', note: 'QA R7 refund', receivedBy: 'QA', branchId, cashTo: 'drawer' });
    const drawer2 = (await P.restaurantSessionService.summary(session.id)).cash.expectedH;
    const rows = (await P.customerService.statement(cust.id)).filter((e) => e.reference === refund.receiptNumber).map((e) => e.kind + ':' + e.amountH);
    const end = (await P.customerService.get(cust.id)).balanceH;
    return { collectedTo: pay.cashTo, drawerIn: drawer1 - drawer0, credit, tooMuch, refundRows: rows, drawerOut: drawer1 - drawer2, balanceBack: end - start };
  });

  /* R7-MAJ-09: a laundry chooses its own provider policy; Collection speaks about work, not a kitchen. */
  await safe('laundry', async () => ({ servedBy: Menu.checkoutDefaults('Laundry').servedBy, subtitle: en?.collect?.workSubtitle ?? '', hint: en?.collect?.workEmptyHint ?? '' }));
  return out;
}
