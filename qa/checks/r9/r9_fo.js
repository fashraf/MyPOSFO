/* Round 9 (v1.20.0 handoff, 2 Jan 2027): fixtures + service checks on the demo build (isolated browser data). */
async () => {
  for (let i = 0; i < 80 && !window.__pos; i++) await new Promise((r) => setTimeout(r, 100));
  const P = window.__pos;
  const out = {};
  const safe = async (k, fn) => { try { out[k] = await fn(); } catch (e) { out[k] = { error: String((e && e.message) || e) }; } };
  const S = await import('/src/services/salesService.ts');
  const tag = String(Date.now()).slice(-6);
  const me = await P.userService.current();
  const branchId = me.defaultBranchId || (me.branchIds || [])[0] || null;
  const actor = { id: 'qa', name: 'QA', permissions: P.ALL_PERMISSIONS };
  if (!(await P.restaurantSessionService.status(branchId)).open) await P.restaurantSessionService.open({ branchId, openingBalanceH: 0, idempotencyKey: crypto.randomUUID() }, actor);
  const session = (await P.restaurantSessionService.status(branchId)).session;
  const it = (await P.catalogService.posItems()).filter((i) => i.priceH > 0 && i.kind === 'product' && !i.trackInventory && !(i.modifierGroups || []).some((g) => g.required))[0];
  const sell = async (method, customerId) => {
    const l = [{ id: 'l' + Math.random().toString(36).slice(2, 8), itemId: it.id, kind: it.kind, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 1, unitPriceH: it.priceH, unitCostH: it.costH || 0, discountH: 0 }];
    for (const t of [it.priceH, Math.round(it.priceH * 1.15)]) {
      try { return await P.salesService.commit({ branchId, lines: l, payments: [{ method, amountH: t }], customerId, discountH: 0, tenderedH: method === 'cash' ? t : null, cashierName: 'QA', orderType: 'takeaway', kitchenRoute: 'collection', idempotencyKey: crypto.randomUUID() }); } catch (e) { /* other tax mode */ }
    }
    throw new Error('sale refused');
  };
  const pay = (customerId, amountH) => P.customerService.recordPayment({ customerId, amountH, method: 'cash', note: 'QA R9', receivedBy: 'QA', branchId, cashTo: 'cash_box' });

  /* R9-MAJ-01: what is due on a credit invoice follows collections: full → 0, partial 10 → total − 10, cancelled → 0. */
  await safe('due', async () => {
    const mk = async (n) => P.customerService.create({ nameAr: 'عميل ' + tag + n, nameEn: `QA R9 ${n} ${tag}`, phone: '05' + (tag + n).slice(-8).padStart(8, '0'), email: '', creditLimitH: 100000, openingBalanceH: 0 });
    const a = await mk('1'); const sa = await sell('credit', a.id);
    const start = S.invoiceDueH(sa.invoiceNumber);
    await pay(a.id, 1000); const partial = S.invoiceDueH(sa.invoiceNumber);
    await pay(a.id, sa.totalH - 1000); const full = S.invoiceDueH(sa.invoiceNumber);
    const b = await mk('2'); const sb = await sell('credit', b.id);
    await P.salesService.voidSale(sb.id, 'QA R9', 'QA', 'customer_changed_mind'); const cancelled = S.invoiceDueH(sb.invoiceNumber);
    /* A ticket for the fully paid one, ready for pickup: the Collection card must not ask for money. */
    const K = P.kitchenService;
    await K.createFromSale({ orderNumber: sa.invoiceNumber, customerName: 'QA', totalH: sa.totalH, orderType: 'takeaway', ticketNo: sa.orderNo, startAs: 'open', items: [{ productId: it.id, nameAr: it.nameAr, nameEn: it.nameEn, quantity: 1, note: '' }] });
    const tk = (await K.list()).find((t) => String(t.orderNumber) === String(sa.invoiceNumber)); if (tk) await K.setStatus(tk.id, 'ready');
    return { total: sa.totalH, start, partial, full, cancelled, paidInvoice: sa.invoiceNumber };
  });

  /* R9-MAJ-02: one order fully returned + one cancelled → 0 still active + 1 returned + 1 cancelled, never overlapping. */
  await safe('states', async () => {
    const before = await P.restaurantSessionService.summary(session.id);
    const x = await sell('cash', null);
    await P.returnsService.issue({ saleId: x.id, lines: x.lines.map((l) => ({ saleLineId: l.id, quantity: l.quantity })), reason: 'changed_mind', note: '', refundMethod: 'cash', issuedBy: 'QA' });
    const y = await sell('cash', null);
    await P.salesService.voidSale(y.id, 'QA R9', 'QA', 'customer_changed_mind');
    const after = await P.restaurantSessionService.summary(session.id);
    return { orders: after.orders - before.orders, active: (after.activeOrders ?? 0) - (before.activeOrders ?? 0),
      returned: (after.fullyReturned ?? 0) - (before.fullyReturned ?? 0), cancelled: after.cancelled - before.cancelled,
      totals: [after.orders, (after.activeOrders ?? 0) + (after.fullyReturned ?? 0) + after.cancelled] };
  });
  return out;
}
